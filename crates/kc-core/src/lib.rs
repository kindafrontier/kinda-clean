pub mod bytes;
pub mod config;
pub mod plan;
mod recovery;
pub mod safety;
pub use recovery::Recovery;

pub use bytes::{VolumeStatus, format_bytes, volume_status};
pub use config::{AppConfig, OffloadProfile, OffloadTransport};
pub use plan::{
    AuditEntry, CleanupPlan, ExecutionReceipt, PlanItem, PlanManager, ReclaimedItemResult,
    RemovalMode,
};
pub use safety::{
    PathFingerprint, ProtectedFolderSet, SafetyError, fingerprint_path, is_protected_path,
    list_running_processes, safe_remove_path, validate_removable_path,
};
