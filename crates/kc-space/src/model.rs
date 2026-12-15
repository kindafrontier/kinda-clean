use chrono::{DateTime, Utc};
use kc_core::VolumeStatus;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CloudStatus {
    NotCloud,
    CloudEvicted,
    CloudLocal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaceNode {
    pub path: String,
    pub name: String,
    pub physical_bytes: u64,
    pub logical_bytes: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub is_dir: bool,
    pub is_protected: bool,
    pub cloud_status: CloudStatus,
    pub offload_candidate: bool,
    #[serde(default)]
    pub children: Vec<SpaceNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackedBubble {
    pub id: String,
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub share: f64,
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    pub is_dir: bool,
    pub is_protected: bool,
    pub cloud_status: CloudStatus,
    pub offload_candidate: bool,
    pub is_aggregate: bool,
    pub child_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaceScanReport {
    pub root_path: String,
    pub scanned_at: DateTime<Utc>,
    pub duration_ms: u64,
    pub scanner_engine: String,
    pub volume: VolumeStatus,
    pub total_entries: u64,
    pub dataless_files: u64,
    pub deduplicated_hardlink_bytes: u64,
    pub skipped_permission_errors: u64,
    pub root: SpaceNode,
    pub bubbles: Vec<PackedBubble>,
}

#[derive(Debug, Clone)]
pub struct ScanOptions {
    pub max_depth: usize,
    pub max_children_per_dir: usize,
    pub offload_threshold_bytes: u64,
    pub stay_on_filesystem: bool,
    pub exclude_paths: Vec<String>,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            max_depth: 5,
            max_children_per_dir: 40,
            offload_threshold_bytes: 500 * 1_000_000,
            stay_on_filesystem: true,
            exclude_paths: vec![
                "/dev".into(),
                "/proc".into(),
                "/sys".into(),
                "/private/var/vm".into(),
                "/System/Volumes/VM".into(),
            ],
        }
    }
}
