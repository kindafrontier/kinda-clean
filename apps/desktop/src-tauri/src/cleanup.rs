use kc_core::{
    AppConfig, AuditEntry, CleanupPlan, ExecutionReceipt, PlanItem, PlanManager,
    ProtectedFolderSet, Recovery,
};
use kc_smartcare::{SmartCareReport, scanner::check_plan_apps};
use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

#[derive(Default)]
pub struct RecentCleanup {
    // Keep the latest undo record in the native process, never in frontend storage.
    last: Mutex<Option<(String, Vec<Recovery>)>>,
}

#[derive(Serialize)]
pub struct Receipt {
    #[serde(flatten)]
    result: ExecutionReceipt,
    undo_count: usize,
}

#[derive(Serialize)]
pub struct Restored {
    restored: usize,
    errors: Vec<String>,
    audit_error: Option<String>,
}

impl RecentCleanup {
    pub fn run(
        &self,
        version: &str,
        dry_run: bool,
        recent_version: Option<&str>,
        channel: &Channel<[usize; 2]>,
    ) -> Result<Receipt, String> {
        let mut last = self
            .last
            .try_lock()
            .map_err(|_| "Cleanup already in progress.")?;
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let manager = PlanManager::default_store();
        let plan = manager.load_plan(version).map_err(|e| e.to_string())?;
        if let Some(original) = recent_version {
            // The confirmation may have been open for a while. Re-validate
            // the complete set before the first irreversible operation.
            let (_, moves) = last
                .as_ref()
                .filter(|(id, _)| id == original)
                .ok_or("This cleanup is no longer current.")?;
            let trash = dirs::home_dir()
                .ok_or("Home folder unavailable.")?
                .join(".Trash");
            let protected = ProtectedFolderSet::default_with_config(&config);
            if plan.items.len() != moves.len()
                || Recovery::verified_batch(moves, &trash, plan.items.iter().cloned(), &protected)
                    .is_none()
            {
                return Err("These files changed. Nothing was deleted.".into());
            }
        }
        check_plan_apps(&plan).map_err(|e| e.to_string())?;
        let mut sent = Instant::now();
        let (result, undo) = manager
            .apply_with_progress(version, &config, dry_run, |n, total| {
                if n == 1 || n == total || sent.elapsed() >= Duration::from_millis(33) {
                    let _ = channel.send([n, total]);
                    sent = Instant::now();
                }
            })
            .map_err(|e| e.to_string())?;
        let undo_count = undo.len();
        if !dry_run && result.succeeded_count > 0 {
            kc_space::invalidate_cached_scan();
            *last = (undo_count > 0).then(|| (version.to_owned(), undo));
        }
        Ok(Receipt { result, undo_count })
    }

    /// Reuse the regular permanent-item review. Never enumerate arbitrary
    /// Trash contents for deletion. Every original move must have a match in
    /// the subsequent scan, including renamed collisions in ~/.Trash.
    pub fn review_recent(
        &self,
        version: &str,
        scan: &SmartCareReport,
    ) -> Result<CleanupPlan, String> {
        let last = self
            .last
            .try_lock()
            .map_err(|_| "Cleanup already in progress.")?;
        let (_, undo) = last
            .as_ref()
            .filter(|(id, _)| id == version)
            .ok_or("This cleanup is no longer current.")?;
        let trash = dirs::home_dir()
            .ok_or("Home folder unavailable.")?
            .join(".Trash");
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let protected = ProtectedFolderSet::default_with_config(&config);
        let entries = scan
            .items
            .iter()
            .filter(|i| i.rule_id == "macos.user_trash" && i.blocked_by_app.is_none())
            .map(|i| PlanItem {
                id: i.id.clone(),
                rule_id: i.rule_id.clone(),
                label: i.label.clone(),
                category: i.category.as_str().to_string(),
                path: i.path.clone(),
                bytes: i.bytes,
                mode: i.delete_mode,
                fingerprint: i.fingerprint.clone(),
            });
        let items = Recovery::verified_batch(undo, &trash, entries, &protected)
            .ok_or("Couldn’t verify all the files in Trash. Nothing was deleted.")?;
        PlanManager::default_store()
            .create_plan(items)
            .map_err(|e| e.to_string())
    }

    pub fn undo(&self, version: &str) -> Result<Restored, String> {
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let protected = ProtectedFolderSet::default_with_config(&config);
        let mut last = self
            .last
            .try_lock()
            .map_err(|_| "Cleanup already in progress.")?;
        let (_, items) = last
            .as_ref()
            .filter(|(id, _)| id == version)
            .ok_or("This cleanup can no longer be undone here. Check Trash in Finder.")?;
        let mut errors = Vec::new();
        for item in items {
            if let Err(e) = item.restore(&protected) {
                errors.push(e.to_string());
            }
        }
        let restored = items.len() - errors.len();
        if restored > 0 {
            kc_space::invalidate_cached_scan();
        }
        *last = None;
        let audit_error = PlanManager::default_store()
            .append_audit(AuditEntry {
                timestamp: chrono::Utc::now(),
                action: "cleanup_undone".into(),
                selection_version: Some(version.to_owned()),
                bytes: 0,
                item_count: restored,
                detail: format!("{restored} restored, {} skipped", errors.len()),
            })
            .err()
            .map(|e| e.to_string());
        Ok(Restored {
            restored,
            errors,
            audit_error,
        })
    }
}
