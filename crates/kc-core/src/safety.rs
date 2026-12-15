use crate::config::AppConfig;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SafetyError {
    #[error("path is empty or relative: {0}")]
    InvalidPath(String),
    #[error("path is protected: {0}")]
    ProtectedPath(String),
    #[error("refusing to follow symlink at or above target: {0}")]
    SymlinkDetected(String),
    #[error("path disappeared before removal: {0}")]
    NotFound(String),
    #[error("item changed since plan was created (TOCTOU guard): {0}")]
    ItemChanged(String),
    #[error("owning application is currently running: {0}")]
    AppRunning(String),
    #[error("removal failed for {path}: {reason}")]
    RemovalFailed { path: String, reason: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PathFingerprint {
    pub dev: u64,
    pub ino: u64,
    pub size: u64,
    pub mtime_secs: i64,
    #[serde(default)]
    pub mtime_nanos: i64,
    pub is_dir: bool,
}

#[derive(Debug, Clone)]
pub struct ProtectedFolderSet {
    roots: Vec<PathBuf>,
    ancestors: HashSet<PathBuf>,
    strict: HashSet<PathBuf>,
}

impl ProtectedFolderSet {
    pub fn default_with_config(config: &AppConfig) -> Self {
        let mut roots = vec![
            PathBuf::from("/"),
            PathBuf::from("/System"),
            PathBuf::from("/System/Volumes/Data"),
            PathBuf::from("/usr"),
            PathBuf::from("/bin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/etc"),
            PathBuf::from("/var/db"),
            PathBuf::from("/Library/PrivilegedHelperTools"),
            PathBuf::from("/Library/LaunchDaemons"),
            PathBuf::from("/Library/LaunchAgents"),
            PathBuf::from("/Library/Keychains"),
            PathBuf::from("/Applications"),
        ];

        if let Some(home) = dirs::home_dir() {
            roots.push(home.clone());
            for rel in [
                "Desktop",
                "Documents",
                "Pictures",
                "Music",
                "Music/Logic",
                "Movies",
                "second-brain",
                ".ssh",
                ".gnupg",
                ".claude/secrets",
                ".config",
                "Library/Caches/kinda-clean-preview",
                "Library/Keychains",
                "Library/Mail",
                "Library/Messages",
                "Library/Accounts",
                "Library/Preferences",
                "Library/LaunchAgents",
                "Library/Autosave Information",
                "Library/Mobile Documents",
                "Library/CloudStorage",
                "Library/Group Containers",
            ] {
                roots.push(home.join(rel));
            }
        }

        for extra in &config.extra_protected_paths {
            roots.push(AppConfig::expand_tilde(extra));
        }

        // Subtrees that are unconditionally protected at every depth.
        let strict_subtrees: Vec<PathBuf> = [
            "/System",
            "/usr",
            "/bin",
            "/sbin",
            "/Library/PrivilegedHelperTools",
            "/Library/Keychains",
        ]
        .into_iter()
        .map(PathBuf::from)
        .chain(dirs::home_dir().into_iter().flat_map(|home| {
            [
                "Pictures",
                "Music/Logic",
                "second-brain",
                ".ssh",
                ".gnupg",
                ".claude/secrets",
                ".config",
                "Library/Caches/kinda-clean-preview",
                "Library/Keychains",
                "Library/Mail",
                "Library/Messages",
                "Library/Accounts",
                "Library/Mobile Documents",
                "Library/CloudStorage",
                "Library/Group Containers",
                "Library/Preferences",
                "Library/LaunchAgents",
                "Library/Autosave Information",
            ]
            .into_iter()
            .map(move |rel| home.join(rel))
        }))
        .collect();

        // Index protected roots once. Only the target's own path components
        // need to be examined during the walk, regardless of rule count.
        let ancestors = roots
            .iter()
            .flat_map(|root| {
                let normalized = normalize_lexical(root);
                normalized
                    .ancestors()
                    .map(Path::to_owned)
                    .collect::<Vec<_>>()
            })
            .collect();
        let strict = strict_subtrees
            .into_iter()
            .chain(
                config
                    .extra_protected_paths
                    .iter()
                    .map(|p| AppConfig::expand_tilde(p)),
            )
            .map(|p| normalize_lexical(&p))
            .collect();
        Self {
            roots,
            ancestors,
            strict,
        }
    }

    pub fn paths(&self) -> &[PathBuf] {
        &self.roots
    }

    pub fn is_protected(&self, target: &Path) -> bool {
        let normalized = normalize_lexical(target);
        self.ancestors.contains(&normalized)
            || normalized.ancestors().any(|p| self.strict.contains(p))
    }
}

pub fn is_protected_path(target: &Path, config: &AppConfig) -> bool {
    ProtectedFolderSet::default_with_config(config).is_protected(target)
}

pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(seg) => out.push(seg),
        }
    }
    out
}

/// Ensures neither `target` nor any of its parent directories (skipping standard macOS
/// `/var` -> `/private/var` and `/tmp` -> `/private/tmp` system firmlinks) is a symlink.
pub fn ensure_no_symlink_in_ancestors(target: &Path) -> Result<(), SafetyError> {
    if !target.is_absolute() {
        return Err(SafetyError::InvalidPath(target.display().to_string()));
    }

    let mut cursor = PathBuf::new();
    for comp in target.components() {
        cursor.push(comp);
        if cursor == Path::new("/") {
            continue;
        }
        // Standard macOS top-level compatibility symlinks.
        #[cfg(target_os = "macos")]
        if cursor == Path::new("/tmp") || cursor == Path::new("/var") || cursor == Path::new("/etc")
        {
            continue;
        }
        match std::fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(SafetyError::SymlinkDetected(cursor.display().to_string()));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Err(SafetyError::NotFound(cursor.display().to_string()));
            }
            Err(err) => {
                return Err(SafetyError::RemovalFailed {
                    path: cursor.display().to_string(),
                    reason: err.to_string(),
                });
            }
        }
    }

    Ok(())
}

pub fn fingerprint_path(target: &Path) -> Result<PathFingerprint, SafetyError> {
    let meta = std::fs::symlink_metadata(target).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            SafetyError::NotFound(target.display().to_string())
        } else {
            SafetyError::RemovalFailed {
                path: target.display().to_string(),
                reason: err.to_string(),
            }
        }
    })?;
    if meta.file_type().is_symlink() {
        return Err(SafetyError::SymlinkDetected(target.display().to_string()));
    }
    Ok(PathFingerprint {
        dev: meta.dev(),
        ino: meta.ino(),
        size: meta.len(),
        mtime_secs: meta.mtime(),
        mtime_nanos: meta.mtime_nsec(),
        is_dir: meta.is_dir(),
    })
}

pub fn validate_removable_path(
    target: &Path,
    protected: &ProtectedFolderSet,
) -> Result<PathFingerprint, SafetyError> {
    if !target.is_absolute() {
        return Err(SafetyError::InvalidPath(target.display().to_string()));
    }
    if protected.is_protected(target) {
        return Err(SafetyError::ProtectedPath(target.display().to_string()));
    }
    ensure_no_symlink_in_ancestors(target)?;
    fingerprint_path(target)
}

pub fn list_running_processes() -> HashSet<String> {
    let mut set = HashSet::new();
    let Ok(out) = Command::new("/bin/ps").args(["-axo", "comm="]).output() else {
        return set;
    };
    if !out.status.success() {
        return set;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        set.insert(trimmed.to_lowercase());
        if let Some(base) = Path::new(trimmed).file_name().and_then(|s| s.to_str()) {
            set.insert(base.to_lowercase());
        }
    }
    set
}

pub fn any_app_running(required_closed: &[String], running: &HashSet<String>) -> Option<String> {
    for app in required_closed {
        let needle = app.to_lowercase();
        if running
            .iter()
            .any(|proc_name| proc_name == &needle || proc_name.contains(&needle))
        {
            return Some(app.clone());
        }
    }
    None
}

/// Removes a path safely without ever following symlinks. Uses OS Trash when `move_to_trash`
/// is true; otherwise unlinks files/directories directly after verifying symlink guards.
pub fn safe_remove_path(
    target: &Path,
    protected: &ProtectedFolderSet,
    expected_fingerprint: Option<&PathFingerprint>,
    move_to_trash: bool,
) -> Result<(), SafetyError> {
    remove_with_recovery(target, protected, expected_fingerprint, move_to_trash).map(|_| ())
}

pub(crate) fn remove_with_recovery(
    target: &Path,
    protected: &ProtectedFolderSet,
    expected_fingerprint: Option<&PathFingerprint>,
    move_to_trash: bool,
) -> Result<Option<crate::Recovery>, SafetyError> {
    let current = validate_removable_path(target, protected)?;
    if expected_fingerprint.is_some_and(|expected| expected != &current) {
        return Err(SafetyError::ItemChanged(target.display().to_string()));
    }
    if move_to_trash {
        return crate::recovery::recycle(target, current);
    }
    remove_without_following_symlinks(target)?;
    Ok(None)
}

fn remove_without_following_symlinks(target: &Path) -> Result<(), SafetyError> {
    let meta = std::fs::symlink_metadata(target).map_err(|err| SafetyError::RemovalFailed {
        path: target.display().to_string(),
        reason: err.to_string(),
    })?;
    if meta.file_type().is_symlink() {
        // Unlink symlink itself without descending into its target.
        std::fs::remove_file(target).map_err(|err| SafetyError::RemovalFailed {
            path: target.display().to_string(),
            reason: err.to_string(),
        })?;
        return Ok(());
    }
    if meta.is_dir() {
        let entries = std::fs::read_dir(target).map_err(|err| SafetyError::RemovalFailed {
            path: target.display().to_string(),
            reason: err.to_string(),
        })?;
        for entry in entries {
            let entry = entry.map_err(|err| SafetyError::RemovalFailed {
                path: target.display().to_string(),
                reason: err.to_string(),
            })?;
            remove_without_following_symlinks(&entry.path())?;
        }
        std::fs::remove_dir(target).map_err(|err| SafetyError::RemovalFailed {
            path: target.display().to_string(),
            reason: err.to_string(),
        })?;
    } else {
        std::fs::remove_file(target).map_err(|err| SafetyError::RemovalFailed {
            path: target.display().to_string(),
            reason: err.to_string(),
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn protects_critical_paths_and_ancestors() {
        let protected = ProtectedFolderSet::default_with_config(&AppConfig::default());
        assert!(protected.is_protected(Path::new("/")));
        assert!(protected.is_protected(Path::new("/System/Library")));
        if let Some(home) = dirs::home_dir() {
            assert!(protected.is_protected(&home));
            assert!(protected.is_protected(&home.join("Library")));
            assert!(protected.is_protected(&home.join("Pictures/Photos Library.photoslibrary")));
            assert!(protected.is_protected(&home.join("Music/Logic/Song.logicx")));
            assert!(protected.is_protected(&home.join("second-brain/index.md")));
            assert!(protected.is_protected(&home.join(".config/tools/credentials")));
            assert!(protected.is_protected(&home.join("Library/Keychains/login.keychain-db")));
            for folder in ["Group Containers", "Preferences", "LaunchAgents"] {
                assert!(protected.is_protected(&home.join("Library").join(folder).join("example")));
            }
            assert!(!protected.is_protected(&home.join("Library/Caches/com.example.app")));
        }
    }

    #[test]
    fn custom_protection_includes_ancestors_and_contents() {
        let config = AppConfig {
            extra_protected_paths: vec!["/work/archive".into()],
            ..AppConfig::default()
        };
        let rules = ProtectedFolderSet::default_with_config(&config);
        for p in [
            "/work",
            "/work/archive",
            "/work/files/../archive/master.wav",
        ] {
            assert!(rules.is_protected(Path::new(p)));
        }
        assert!(!rules.is_protected(Path::new("/work/archives")));
    }

    #[test]
    fn refuses_symlink_ancestors_and_targets() {
        let tmp = std::env::temp_dir().join(format!("kc-safety-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let real_dir = tmp.join("real");
        std::fs::create_dir_all(&real_dir).unwrap();
        let file = real_dir.join("cache.bin");
        std::fs::write(&file, b"hello").unwrap();
        let link = tmp.join("linked_dir");
        symlink(&real_dir, &link).unwrap();

        let protected = ProtectedFolderSet::default_with_config(&AppConfig::default());
        assert!(matches!(
            validate_removable_path(&link.join("cache.bin"), &protected),
            Err(SafetyError::SymlinkDetected(_))
        ));
        assert!(validate_removable_path(&file, &protected).is_ok());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn permanent_removal_cleans_nested_tree_without_following_symlinks() {
        let tmp = std::env::temp_dir().join(format!("kc-rm-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let victim = tmp.join("victim");
        let outside = tmp.join("outside_secret");
        std::fs::create_dir_all(&victim).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep.txt"), b"must stay").unwrap();
        symlink(&outside, victim.join("escape_link")).unwrap();
        std::fs::write(victim.join("junk.tmp"), b"bye").unwrap();

        let protected = ProtectedFolderSet::default_with_config(&AppConfig::default());
        safe_remove_path(&victim, &protected, None, false).unwrap();

        assert!(!victim.exists());
        assert!(outside.join("keep.txt").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
