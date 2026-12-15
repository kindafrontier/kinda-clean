//! Desktop cleanup can undo just the moves in its current receipt. Neither
//! destination nor source is accepted from the webview during recovery.
use crate::safety::{
    PathFingerprint, ProtectedFolderSet, SafetyError, ensure_no_symlink_in_ancestors,
    fingerprint_path, validate_removable_path,
};
use crate::{PlanItem, RemovalMode};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Recovery {
    original: PathBuf,
    moved: PathBuf,
    identity: PathFingerprint,
    parent: (u64, u64),
}

impl Recovery {
    pub fn original(&self) -> &Path {
        &self.original
    }

    /// A name or a scan ID is not evidence of ownership. Intersect the
    /// scan with exact native move receipts. Require a one-to-one match and
    /// re-check the live files before presenting any permanent action.
    pub fn verified_batch(
        moves: &[Recovery],
        trash: &Path,
        proposed: impl IntoIterator<Item = PlanItem>,
        protected: &ProtectedFolderSet,
    ) -> Option<Vec<PlanItem>> {
        use std::collections::{HashMap, HashSet};
        let mut remaining: HashMap<_, _> = moves
            .iter()
            .map(|r| (r.moved.as_path(), &r.identity))
            .collect();
        if remaining.is_empty() || remaining.len() != moves.len() {
            return None;
        }
        let mut ids = HashSet::new();
        let mut matched = Vec::with_capacity(moves.len());
        for item in proposed {
            let path = Path::new(&item.path);
            let Some(identity) = remaining.remove(path) else {
                continue;
            };
            if path.parent() != Some(trash)
                || item.mode != RemovalMode::Permanent
                || item.rule_id != "macos.user_trash"
                || identity != &item.fingerprint
                || validate_removable_path(path, protected).ok().as_ref() != Some(identity)
                || !ids.insert(item.id.clone())
            {
                return None;
            }
            matched.push(item);
        }
        remaining.is_empty().then_some(matched)
    }

    pub fn restore(&self, protected: &ProtectedFolderSet) -> Result<(), SafetyError> {
        let changed = || SafetyError::ItemChanged(self.original.display().to_string());
        let dir = self.original.parent().ok_or_else(changed)?;
        if protected.is_protected(&self.original) {
            return Err(SafetyError::ProtectedPath(
                self.original.display().to_string(),
            ));
        }
        ensure_no_symlink_in_ancestors(dir)?;
        let parent = fingerprint_path(dir)?;
        if (parent.dev, parent.ino) != self.parent || !parent.is_dir {
            return Err(changed());
        }
        let current = validate_removable_path(&self.moved, protected)?;
        if current != self.identity {
            return Err(changed());
        }
        // Apps often recreate caches while we're on the receipt screen. Never
        // replace a new file, even if it appears after the checks above.
        rename_exclusive(&self.moved, &self.original).map_err(|e| SafetyError::RemovalFailed {
            path: self.original.display().to_string(),
            reason: if e.kind() == std::io::ErrorKind::AlreadyExists {
                "An item already exists here. The original is still in Trash.".to_owned()
            } else {
                e.to_string()
            },
        })
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both paths are valid, NUL-terminated strings for the call.
    #[cfg(target_os = "macos")]
    let rc = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    #[cfg(target_os = "linux")]
    let rc = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn rename_exclusive(_: &Path, _: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

#[cfg(target_os = "macos")]
pub(crate) fn recycle(
    target: &Path,
    identity: PathFingerprint,
) -> Result<Option<Recovery>, SafetyError> {
    use objc2_foundation::{NSFileManager, NSURL};
    let invalid = || SafetyError::InvalidPath(target.display().to_string());
    let parent = fingerprint_path(target.parent().ok_or_else(invalid)?)?;
    // Finder automation launches an osascript process and plays an effect
    // for every target. Foundation performs the move without asking Finder.
    objc2::rc::autoreleasepool(|_| {
        let url = if identity.is_dir {
            NSURL::from_directory_path(target)
        } else {
            NSURL::from_file_path(target)
        }
        .ok_or_else(invalid)?;
        if url.to_file_path().as_deref() != Some(target) {
            return Err(invalid());
        }
        let mut moved = None;
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, Some(&mut moved))
            .map_err(|err| SafetyError::RemovalFailed {
                path: target.display().to_string(),
                reason: err.to_string(),
            })?;
        // A volume may decline to supply a URL. A completed move must
        // never be retried, and we never guess the new name in Trash.
        Ok(moved
            .and_then(|url| url.to_file_path())
            .filter(|p| p.is_absolute() && p != target)
            .map(|moved| Recovery {
                original: target.to_owned(),
                moved,
                identity,
                parent: (parent.dev, parent.ino),
            }))
    })
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn recycle(target: &Path, _: PathFingerprint) -> Result<Option<Recovery>, SafetyError> {
    trash::delete(target).map_err(|err| SafetyError::RemovalFailed {
        path: target.display().to_string(),
        reason: err.to_string(),
    })?;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AppConfig;
    use std::fs;

    #[test]
    fn free_space_is_exactly_the_verified_moves_and_never_the_entire_trash() {
        let root = std::env::temp_dir().join(format!("kc-scoped-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let rules = ProtectedFolderSet::default_with_config(&AppConfig::default());
        let mut items = vec![];
        let mut moves = vec![];
        for name in ["cache", "cache 2", "unrelated"] {
            let moved = root.join(name);
            fs::write(&moved, name.as_bytes()).unwrap();
            let identity = fingerprint_path(&moved).unwrap();
            items.push(PlanItem {
                id: name.into(),
                rule_id: "macos.user_trash".into(),
                label: name.into(),
                category: "trash_bins".into(),
                path: moved.display().to_string(),
                bytes: identity.size,
                mode: RemovalMode::Permanent,
                fingerprint: identity.clone(),
            });
            if name != "unrelated" {
                moves.push(Recovery {
                    original: root.join("from").join(name),
                    moved,
                    identity,
                    parent: (1, 1),
                });
            }
        }
        let matched = Recovery::verified_batch(&moves, &root, items.clone(), &rules).unwrap();
        assert_eq!(
            matched.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            vec!["cache", "cache 2"]
        );
        assert!(Recovery::verified_batch(&[], &root, items.clone(), &rules).is_none());
        assert!(
            Recovery::verified_batch(&moves, &root.join("wrong"), items.clone(), &rules).is_none()
        );
        assert!(Recovery::verified_batch(&moves, &root, items[1..].to_vec(), &rules).is_none());
        let mut duplicate = items.clone();
        duplicate[1].id = duplicate[0].id.clone();
        assert!(Recovery::verified_batch(&moves, &root, duplicate, &rules).is_none());
        let mut changed = items.clone();
        changed[1].mode = RemovalMode::Trash;
        assert!(Recovery::verified_batch(&moves, &root, changed, &rules).is_none());
        fs::write(&items[0].path, b"changed while reviewing").unwrap();
        assert!(Recovery::verified_batch(&moves, &root, items.clone(), &rules).is_none());
        assert_eq!(fs::read(&items[2].path).unwrap(), b"unrelated");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn undo_never_overwrites_new_caches_or_follows_replacements() {
        let root = std::env::temp_dir().join(format!("kc-undo-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let parent = root.join("original");
        fs::create_dir(&parent).unwrap();
        let original = parent.join("cache");
        let moved = root.join("disambiguated");
        fs::write(&moved, b"original").unwrap();
        let fp = fingerprint_path(&parent).unwrap();
        let undo = Recovery {
            original: original.clone(),
            moved: moved.clone(),
            identity: fingerprint_path(&moved).unwrap(),
            parent: (fp.dev, fp.ino),
        };
        let rules = ProtectedFolderSet::default_with_config(&AppConfig::default());
        fs::write(&original, b"new").unwrap();
        assert!(undo.restore(&rules).is_err());
        assert_eq!(fs::read(&original).unwrap(), b"new");
        fs::remove_file(&original).unwrap();
        fs::rename(&parent, root.join("old")).unwrap();
        fs::create_dir(&parent).unwrap();
        assert!(undo.restore(&rules).is_err());
        fs::remove_dir(&parent).unwrap();
        fs::rename(root.join("old"), &parent).unwrap();
        fs::rename(&moved, root.join("other")).unwrap();
        fs::write(&moved, b"imposter").unwrap();
        assert!(undo.restore(&rules).is_err());
        fs::rename(root.join("other"), &moved).unwrap();
        undo.restore(&rules).unwrap();
        assert_eq!(fs::read(&original).unwrap(), b"original");
        assert!(!moved.exists());
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(all(test, target_os = "macos"))]
mod mac_tests {
    use super::*;
    use crate::{AppConfig, CleanupPlan, PlanItem, PlanManager, RemovalMode};

    // Explicit opt-in only: the fixture performs actual moves of files created
    // by this test. It never enumerates or empties the user's Trash.
    #[test]
    #[ignore = "native file-operation test, run explicitly on a Mac"]
    fn forty_quiet_moves_and_exclusive_restore() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("kc-fixtures-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let manager = PlanManager::new(root.join("plans"));
        let mut items = vec![];
        for n in 0..40 {
            let name = format!("kc-{}-{n}", std::process::id());
            let path = root.join(&name);
            if n % 2 == 0 {
                fs::create_dir(&path).unwrap();
                fs::write(path.join("data"), name.as_bytes()).unwrap();
            } else {
                fs::write(&path, name.as_bytes()).unwrap();
            }
            items.push(PlanItem {
                id: name.clone(),
                rule_id: "test".into(),
                label: name,
                category: "test".into(),
                path: path.display().to_string(),
                bytes: 4096,
                mode: RemovalMode::Trash,
                fingerprint: fingerprint_path(&path).unwrap(),
            });
        }
        let plan: CleanupPlan = manager.create_plan(items).unwrap();
        let cfg = AppConfig::default();
        let mut ticks = 0;
        let (receipt, moves) = manager
            .apply_with_progress(&plan.selection_version, &cfg, false, |n, total| {
                assert_eq!(total, 40);
                ticks = n;
            })
            .unwrap();
        let rules = ProtectedFolderSet::default_with_config(&cfg);
        let errors: Vec<_> = moves
            .iter()
            .filter_map(|rec| rec.restore(&rules).err())
            .collect();
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(receipt.failed_count, 0, "{:?}", receipt.results);
        assert_eq!(ticks, 40);
        assert_eq!(moves.len(), 40);
        for item in plan.items {
            let path = Path::new(&item.path);
            let file = if item.fingerprint.is_dir {
                path.join("data")
            } else {
                path.to_owned()
            };
            assert_eq!(fs::read_to_string(file).unwrap(), item.id);
        }
        fs::remove_dir_all(&root).unwrap();
    }
}
