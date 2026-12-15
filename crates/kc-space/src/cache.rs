use crate::model::SpaceScanReport;
use anyhow::Result;
use kc_core::AppConfig;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

// Serialise only cache writes and invalidations, never the directory walk.
static GENERATION: Mutex<u64> = Mutex::new(0);

/// Capture before dispatching a desktop scan. A newer request, cleanup or
/// restore may supersede this one while the filesystem walk is in flight.
pub struct PendingScan(u64);

impl PendingScan {
    pub fn begin() -> Self {
        let mut latest = GENERATION.lock().unwrap();
        *latest = latest.wrapping_add(1);
        Self(*latest)
    }

    pub fn save(self, report: &SpaceScanReport) -> Result<()> {
        self.publish(&cache_path(), &serde_json::to_vec(report)?)
    }

    fn publish(self, path: &Path, data: &[u8]) -> Result<()> {
        let latest = GENERATION.lock().unwrap();
        if *latest == self.0 {
            write_index(path, data)?;
        }
        Ok(())
    }
}

fn cache_path() -> PathBuf {
    AppConfig::config_dir()
        .join("cache")
        .join("space-index.json")
}

pub fn save_cached_scan(report: &SpaceScanReport) -> Result<PathBuf> {
    let path = cache_path();
    write_index(&path, &serde_json::to_vec(report)?)?;
    Ok(path)
}

fn write_index(path: &Path, data: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, data)?;
    Ok(())
}

/// A completed file operation invalidates estimates across app restarts too.
pub fn invalidate_cached_scan() {
    invalidate(&cache_path());
}

fn invalidate(path: &Path) {
    let mut latest = GENERATION.lock().unwrap();
    *latest = latest.wrapping_add(1);
    let _ = std::fs::remove_file(path);
}

pub fn load_cached_scan() -> Option<SpaceScanReport> {
    let path = cache_path();
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_scan_cannot_repopulate_cache_after_cleanup_or_replace_a_new_scan() {
        let root = std::env::temp_dir().join(format!("kc-index-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("index.json");
        PendingScan::begin().publish(&path, b"first").unwrap();
        let active = PendingScan::begin();
        invalidate(&path);
        active.publish(&path, b"stale").unwrap();
        assert!(!path.exists());
        let slow = PendingScan::begin();
        PendingScan::begin().publish(&path, b"latest").unwrap();
        slow.publish(&path, b"late").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"latest");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
