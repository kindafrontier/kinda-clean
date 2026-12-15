use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeStatus {
    pub mount_point: String,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub free_bytes: u64,
    pub available_bytes: u64,
    pub purgeable_bytes: Option<u64>,
    pub used_percent: f64,
    pub filesystem: String,
}

pub fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 6] = ["B", "KB", "MB", "GB", "TB", "PB"];
    if bytes < 1000 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64;
    let mut unit = 0usize;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    if value >= 100.0 {
        format!("{value:.0} {}", UNITS[unit])
    } else if value >= 10.0 {
        format!("{value:.1} {}", UNITS[unit])
    } else {
        format!("{value:.2} {}", UNITS[unit])
    }
}

pub fn volume_status(path: &Path) -> Result<VolumeStatus> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .context("path contains interior NUL byte")?;

    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return Err(std::io::Error::last_os_error()).context("statvfs failed");
    }

    let block_size = if stat.f_frsize > 0 {
        stat.f_frsize as u64
    } else {
        stat.f_bsize as u64
    };
    let total_bytes = (stat.f_blocks as u64).saturating_mul(block_size);
    let free_bytes = (stat.f_bfree as u64).saturating_mul(block_size);
    let available_bytes = (stat.f_bavail as u64).saturating_mul(block_size);
    let used_bytes = total_bytes.saturating_sub(free_bytes);
    let used_percent = if total_bytes > 0 {
        (used_bytes as f64 / total_bytes as f64) * 100.0
    } else {
        0.0
    };

    let (mount_point, filesystem, purgeable_bytes) = probe_platform_volume_details(path);

    Ok(VolumeStatus {
        mount_point,
        total_bytes,
        used_bytes,
        free_bytes,
        available_bytes,
        purgeable_bytes,
        used_percent: (used_percent * 10.0).round() / 10.0,
        filesystem,
    })
}

#[cfg(target_os = "macos")]
fn probe_platform_volume_details(path: &Path) -> (String, String, Option<u64>) {
    use std::process::Command;

    let mut mount = path.display().to_string();
    let mut fs_name = "APFS".to_string();

    if let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) {
        let mut sfs: libc::statfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statfs(c_path.as_ptr(), &mut sfs) } == 0 {
            let mnt = unsafe { std::ffi::CStr::from_ptr(sfs.f_mntonname.as_ptr()) };
            if let Ok(s) = mnt.to_str() {
                mount = s.to_string();
            }
            let fst = unsafe { std::ffi::CStr::from_ptr(sfs.f_fstypename.as_ptr()) };
            if let Ok(s) = fst.to_str() {
                fs_name = s.to_uppercase();
            }
        }
    }

    // Best-effort purgeable bytes from `diskutil info -plist` without mutating anything.
    let purgeable = Command::new("/usr/sbin/diskutil")
        .args(["info", &mount])
        .output()
        .ok()
        .and_then(|out| {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if line.contains("Purgeable") {
                    if let Some(start) = line.find('(') {
                        if let Some(end) = line[start + 1..].find(" Bytes") {
                            if let Ok(n) = line[start + 1..start + 1 + end].trim().parse::<u64>() {
                                return Some(n);
                            }
                        }
                    }
                }
            }
            None
        });

    (mount, fs_name, purgeable)
}

#[cfg(not(target_os = "macos"))]
fn probe_platform_volume_details(path: &Path) -> (String, String, Option<u64>) {
    let mount = path
        .ancestors()
        .last()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "/".to_string());
    (mount, "POSIX".to_string(), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_human_readable_bytes() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(1_500), "1.50 KB");
        assert_eq!(format_bytes(15_400_000_000), "15.4 GB");
        assert_eq!(format_bytes(228_000_000_000), "228 GB");
    }

    #[test]
    fn reads_current_volume_status() {
        let status = volume_status(Path::new("/")).expect("statvfs / should work");
        assert!(status.total_bytes > 0);
        assert!(status.used_percent >= 0.0 && status.used_percent <= 100.0);
    }
}
