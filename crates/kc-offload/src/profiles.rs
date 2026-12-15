use kc_core::{AppConfig, OffloadProfile, OffloadTransport};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvironmentIntegrations {
    pub frontier_installed: bool,
    pub frontier_cli_path: Option<String>,
    pub frontier_tunnel_active: bool,
    pub rclone_path: Option<String>,
    pub rclone_remotes: Vec<String>,
    pub obsidian_vault_path: Option<String>,
    pub profiles: Vec<OffloadProfile>,
}

pub fn detect_environment_integrations(config: &AppConfig) -> EnvironmentIntegrations {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));

    let frontier_cli_candidates = [
        home.join(".local/bin/frontier"),
        home.join(".frontier/bin/frontier"),
        PathBuf::from("/usr/local/bin/frontier"),
    ];
    let frontier_cli_path = frontier_cli_candidates
        .iter()
        .find(|p| p.exists())
        .map(|p| p.display().to_string());
    let frontier_installed =
        PathBuf::from("/Applications/Frontier.app").exists() || frontier_cli_path.is_some();

    let frontier_tunnel_active = home
        .join("Library/LaunchAgents/com.kindafrontier.tunnel.plist")
        .exists()
        || home.join(".config/frontier-tunnel/run-tunnel.sh").exists();

    let rclone_path = find_binary(&[
        "/opt/homebrew/bin/rclone",
        "/usr/local/bin/rclone",
        "rclone",
    ]);
    let rclone_remotes = rclone_path
        .as_deref()
        .map(list_rclone_remotes)
        .unwrap_or_default();

    let obsidian_vault_path = [home.join("second-brain"), home.join("vaults/Obsidian")]
        .into_iter()
        .find(|p| p.exists())
        .map(|p| p.display().to_string());

    let mut profiles = config.offload_profiles.clone();

    // Auto-detect configured rclone remotes
    for remote in &rclone_remotes {
        let id = format!("rclone-{}", remote.trim_end_matches(':'));
        if !profiles.iter().any(|p| p.id == id) {
            profiles.push(OffloadProfile {
                id,
                name: format!("rclone ({})", remote.trim_end_matches(':')),
                transport: OffloadTransport::Rclone,
                destination: format!("{remote}kinda-clean-archive"),
                binary_override: rclone_path.clone(),
                extra_args: vec!["--checksum".into()],
                detected: true,
            });
        }
    }

    // Default local staging archive option (e.g., external USB/SSD under /Volumes)
    #[cfg(target_os = "macos")]
    if let Ok(vols) = std::fs::read_dir("/Volumes") {
        for vol in vols.flatten() {
            let name = vol.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || !writable_mount(&vol.path()) {
                continue;
            }
            let dest = vol.path().join("kinda-clean-archive");
            let id = format!("volume-{}", name.to_lowercase().replace(' ', "-"));
            if !profiles.iter().any(|p| p.id == id) {
                profiles.push(OffloadProfile {
                    id,
                    name: format!("External Volume ({name})"),
                    transport: OffloadTransport::LocalArchive,
                    destination: dest.display().to_string(),
                    binary_override: None,
                    extra_args: Vec::new(),
                    detected: true,
                });
            }
        }
    }

    EnvironmentIntegrations {
        frontier_installed,
        frontier_cli_path,
        frontier_tunnel_active,
        rclone_path,
        rclone_remotes,
        obsidian_vault_path,
        profiles,
    }
}

#[cfg(target_os = "macos")]
fn writable_mount(path: &std::path::Path) -> bool {
    use std::{ffi::CString, os::unix::fs::MetadataExt};
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    if !meta.is_dir()
        || ["/", "/Volumes"]
            .iter()
            .any(|base| std::fs::metadata(base).is_ok_and(|m| m.dev() == meta.dev()))
    {
        return false;
    }
    let Ok(path) = CString::new(path.as_os_str().as_encoded_bytes()) else {
        return false;
    };
    // access(2) also fails for a read-only mount. No write probe needed.
    unsafe { libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
}

fn find_binary(candidates: &[&str]) -> Option<String> {
    for cand in candidates {
        if cand.contains('/') {
            if PathBuf::from(cand).exists() {
                return Some((*cand).to_string());
            }
        } else if let Ok(out) = Command::new("which").arg(cand).output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
    }
    None
}

fn list_rclone_remotes(bin: &str) -> Vec<String> {
    let Ok(out) = Command::new(bin).arg("listremotes").output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}
