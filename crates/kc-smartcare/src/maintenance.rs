use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaintenanceTask {
    pub id: String,
    pub name: String,
    pub status: String,
    pub detail: String,
    pub requires_privilege: bool,
    pub safe_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaintenanceStatus {
    pub local_snapshots_count: usize,
    pub swap_summary: Option<String>,
    pub tasks: Vec<MaintenanceTask>,
}

pub fn collect_maintenance_status() -> MaintenanceStatus {
    let snapshots = list_local_snapshots();
    let swap_summary = read_swap_usage();

    let tasks = vec![
        MaintenanceTask {
            id: "thin_snapshots".to_string(),
            name: "Thin APFS Local Snapshots".to_string(),
            status: if snapshots.is_empty() {
                "clear".to_string()
            } else {
                "available".to_string()
            },
            detail: if snapshots.is_empty() {
                "0 local snapshots on /".to_string()
            } else {
                format!("{} local snapshots available to thin", snapshots.len())
            },
            requires_privilege: false,
            safe_command: "tmutil thinlocalsnapshots / 10000000000 4".to_string(),
        },
        MaintenanceTask {
            id: "flush_dns".to_string(),
            name: "Flush DNS Cache".to_string(),
            status: "ready".to_string(),
            detail: "Clears mDNSResponder cache".to_string(),
            requires_privilege: true,
            safe_command: "dscacheutil -flushcache && killall -HUP mDNSResponder".to_string(),
        },
        MaintenanceTask {
            id: "homebrew_cleanup".to_string(),
            name: "Prune Homebrew Downloads".to_string(),
            status: "ready".to_string(),
            detail: "Removes stale formula tarballs and old versions".to_string(),
            requires_privilege: false,
            safe_command: "brew cleanup --prune=all".to_string(),
        },
    ];

    MaintenanceStatus {
        local_snapshots_count: snapshots.len(),
        swap_summary,
        tasks,
    }
}

fn list_local_snapshots() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        let Ok(out) = Command::new("/usr/bin/tmutil")
            .args(["listlocalsnapshots", "/"])
            .output()
        else {
            return Vec::new();
        };
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter(|l| l.contains("com.apple.TimeMachine"))
            .map(|s| s.trim().to_string())
            .collect()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = Command::new("true");
        Vec::new()
    }
}

fn read_swap_usage() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("/usr/sbin/sysctl")
            .args(["-n", "vm.swapusage"])
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}
