use crate::Recovery;
use crate::config::AppConfig;
use crate::safety::{PathFingerprint, ProtectedFolderSet, remove_with_recovery};
use anyhow::{Context, Result, anyhow};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RemovalMode {
    Trash,
    Permanent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanItem {
    pub id: String,
    pub rule_id: String,
    pub label: String,
    pub category: String,
    pub path: String,
    pub bytes: u64,
    pub mode: RemovalMode,
    pub fingerprint: PathFingerprint,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupPlan {
    pub selection_version: String,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub total_bytes: u64,
    pub item_count: usize,
    pub items: Vec<PlanItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReclaimedItemResult {
    pub id: String,
    pub path: String,
    pub bytes: u64,
    pub mode: RemovalMode,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionReceipt {
    pub selection_version: String,
    pub executed_at: DateTime<Utc>,
    pub dry_run: bool,
    pub reclaimed_bytes: u64,
    pub succeeded_count: usize,
    pub failed_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit_error: Option<String>,
    pub results: Vec<ReclaimedItemResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub timestamp: DateTime<Utc>,
    pub action: String,
    pub selection_version: Option<String>,
    pub bytes: u64,
    pub item_count: usize,
    pub detail: String,
}

pub struct PlanManager {
    base_dir: PathBuf,
}

impl PlanManager {
    pub fn default_store() -> Self {
        Self {
            base_dir: AppConfig::config_dir(),
        }
    }

    pub fn new(base_dir: PathBuf) -> Self {
        Self { base_dir }
    }

    fn plans_dir(&self) -> PathBuf {
        self.base_dir.join("plans")
    }

    fn audit_path(&self) -> PathBuf {
        self.base_dir.join("audit.jsonl")
    }

    pub fn compute_selection_version(items: &[PlanItem]) -> String {
        let mut sorted: Vec<&PlanItem> = items.iter().collect();
        sorted.sort_by(|a, b| a.path.cmp(&b.path));
        let mut hasher = Sha256::new();
        for item in sorted {
            hasher.update(item.id.as_bytes());
            hasher.update([0]);
            hasher.update(item.rule_id.as_bytes());
            hasher.update([0]);
            hasher.update([item.mode as u8, item.fingerprint.is_dir as u8]);
            hasher.update(item.fingerprint.size.to_le_bytes());
            hasher.update(item.path.as_bytes());
            hasher.update(b":");
            hasher.update(item.bytes.to_le_bytes());
            hasher.update(item.fingerprint.dev.to_le_bytes());
            hasher.update(item.fingerprint.ino.to_le_bytes());
            hasher.update(item.fingerprint.mtime_secs.to_le_bytes());
            hasher.update(item.fingerprint.mtime_nanos.to_le_bytes());
        }
        let digest = hasher.finalize();
        format!("kc_{}", hex_prefix(&digest, 12))
    }

    pub fn create_plan(&self, items: Vec<PlanItem>) -> Result<CleanupPlan> {
        let now = Utc::now();
        let total_bytes: u64 = items.iter().map(|i| i.bytes).sum();
        let selection_version = Self::compute_selection_version(&items);
        let plan = CleanupPlan {
            selection_version: selection_version.clone(),
            created_at: now,
            expires_at: now + Duration::minutes(30),
            total_bytes,
            item_count: items.len(),
            items,
        };

        std::fs::create_dir_all(self.plans_dir())?;
        let plan_path = self.plans_dir().join(format!("{selection_version}.json"));
        std::fs::write(&plan_path, serde_json::to_string_pretty(&plan)?)?;

        self.append_audit(AuditEntry {
            timestamp: now,
            action: "plan_created".to_string(),
            selection_version: Some(selection_version),
            bytes: total_bytes,
            item_count: plan.item_count,
            detail: format!("Created verified plan ({} items)", plan.item_count),
        })?;

        Ok(plan)
    }

    pub fn load_plan(&self, selection_version: &str) -> Result<CleanupPlan> {
        if !selection_version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            return Err(anyhow!("invalid selection_version format"));
        }
        let plan_path = self.plans_dir().join(format!("{selection_version}.json"));
        let raw = std::fs::read_to_string(&plan_path)
            .with_context(|| format!("plan {selection_version} not found"))?;
        let plan: CleanupPlan = serde_json::from_str(&raw)?;
        if plan.selection_version != selection_version
            || Self::compute_selection_version(&plan.items) != selection_version
            || plan.items.len() != plan.item_count
            || plan
                .items
                .iter()
                .try_fold(0u64, |n, i| n.checked_add(i.bytes))
                != Some(plan.total_bytes)
        {
            return Err(anyhow!("Cleanup choices changed. Please scan again."));
        }
        if Utc::now() > plan.expires_at {
            return Err(anyhow!(
                "plan {selection_version} expired; run a fresh scan first"
            ));
        }
        Ok(plan)
    }

    pub fn apply_plan(
        &self,
        selection_version: &str,
        config: &AppConfig,
        dry_run: bool,
    ) -> Result<ExecutionReceipt> {
        self.apply_with_progress(selection_version, config, dry_run, |_, _| {})
            .map(|(receipt, _)| receipt)
    }

    pub fn apply_with_progress(
        &self,
        selection_version: &str,
        config: &AppConfig,
        dry_run: bool,
        mut progress: impl FnMut(usize, usize),
    ) -> Result<(ExecutionReceipt, Vec<Recovery>)> {
        let plan = self.load_plan(selection_version)?;
        let mut undo = Vec::new();
        let protected = ProtectedFolderSet::default_with_config(config);

        let mut results = Vec::with_capacity(plan.items.len());
        let mut reclaimed_bytes = 0u64;
        let mut succeeded_count = 0usize;
        let mut failed_count = 0usize;

        for item in &plan.items {
            let target = Path::new(&item.path);
            if dry_run {
                results.push(ReclaimedItemResult {
                    id: item.id.clone(),
                    path: item.path.clone(),
                    bytes: item.bytes,
                    mode: item.mode,
                    ok: true,
                    error: None,
                });
                reclaimed_bytes = reclaimed_bytes.saturating_add(item.bytes);
                succeeded_count += 1;
                continue;
            }

            let move_to_trash = item.mode == RemovalMode::Trash;
            match remove_with_recovery(target, &protected, Some(&item.fingerprint), move_to_trash) {
                Ok(recovery) => {
                    undo.extend(recovery);
                    reclaimed_bytes = reclaimed_bytes.saturating_add(item.bytes);
                    succeeded_count += 1;
                    results.push(ReclaimedItemResult {
                        id: item.id.clone(),
                        path: item.path.clone(),
                        bytes: item.bytes,
                        mode: item.mode,
                        ok: true,
                        error: None,
                    });
                }
                Err(err) => {
                    failed_count += 1;
                    results.push(ReclaimedItemResult {
                        id: item.id.clone(),
                        path: item.path.clone(),
                        bytes: 0,
                        mode: item.mode,
                        ok: false,
                        error: Some(err.to_string()),
                    });
                }
            }
            progress(results.len(), plan.items.len());
        }

        let mut receipt = ExecutionReceipt {
            selection_version: plan.selection_version.clone(),
            executed_at: Utc::now(),
            dry_run,
            reclaimed_bytes,
            succeeded_count,
            failed_count,
            audit_error: None,
            results,
        };

        if !dry_run {
            let plan_path = self
                .plans_dir()
                .join(format!("{}.json", plan.selection_version));
            let _ = std::fs::remove_file(plan_path);

            // The files have moved. A history write error must not turn that
            // into a retry prompt or discard the only undo information.
            receipt.audit_error = self
                .append_audit(AuditEntry {
                    timestamp: receipt.executed_at,
                    action: "plan_applied".to_string(),
                    selection_version: Some(plan.selection_version),
                    bytes: reclaimed_bytes,
                    item_count: succeeded_count,
                    detail: format!("{succeeded_count} cleaned, {failed_count} failed"),
                })
                .err()
                .map(|e| e.to_string());
        }

        Ok((receipt, undo))
    }

    pub fn append_audit(&self, entry: AuditEntry) -> Result<()> {
        std::fs::create_dir_all(&self.base_dir)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.audit_path())?;
        writeln!(file, "{}", serde_json::to_string(&entry)?)?;
        Ok(())
    }

    pub fn recent_audit(&self, limit: usize) -> Result<Vec<AuditEntry>> {
        let path = self.audit_path();
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = std::fs::read_to_string(path)?;
        let mut entries: Vec<AuditEntry> = raw
            .lines()
            .filter_map(|line| serde_json::from_str::<AuditEntry>(line).ok())
            .collect();
        entries.reverse();
        entries.truncate(limit);
        Ok(entries)
    }
}

fn hex_prefix(bytes: &[u8], hex_chars: usize) -> String {
    let mut out = String::with_capacity(hex_chars);
    for byte in bytes {
        if out.len() >= hex_chars {
            break;
        }
        out.push_str(&format!("{byte:02x}"));
    }
    out.truncate(hex_chars);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::safety::fingerprint_path;

    #[test]
    fn forty_items_report_real_outcomes_and_reject_a_changed_plan() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("kc-progress-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let manager = PlanManager::new(root.join("state"));
        let items = (0..40)
            .map(|n| {
                let path = root.join(format!("item-{n}"));
                fs::write(&path, b"sample").unwrap();
                PlanItem {
                    id: format!("cache-{n}"),
                    rule_id: "test".into(),
                    label: "cache".into(),
                    category: "test".into(),
                    path: path.display().to_string(),
                    bytes: 6,
                    mode: RemovalMode::Permanent,
                    fingerprint: fingerprint_path(&path).unwrap(),
                }
            })
            .collect();
        let plan = manager.create_plan(items).unwrap();
        let config = AppConfig::default();
        let version = &plan.selection_version;
        let path = manager.plans_dir().join(format!("{version}.json"));
        let mut edited = plan.clone();
        edited.items[1].mode = RemovalMode::Trash;
        fs::write(&path, serde_json::to_vec(&edited).unwrap()).unwrap();
        assert!(manager.load_plan(version).is_err());
        fs::write(&path, serde_json::to_vec(&plan).unwrap()).unwrap();
        let dry = manager.apply_plan(version, &config, true).unwrap();
        assert_eq!(dry.succeeded_count, 40);
        assert!(plan.items.iter().all(|i| Path::new(&i.path).exists()));
        let changed = &plan.items[12].path;
        fs::write(changed, b"keep this").unwrap();
        let mut progress = vec![];
        // Lose write access to Activity after review. The receipt must still arrive.
        fs::rename(manager.audit_path(), root.join("log")).unwrap();
        fs::create_dir(manager.audit_path()).unwrap();
        let (run, undo) = manager
            .apply_with_progress(version, &config, false, |n, total| {
                progress.push((n, total))
            })
            .unwrap();
        assert!(run.audit_error.is_some());
        assert_eq!(progress, (1..=40).map(|n| (n, 40)).collect::<Vec<_>>());
        assert_eq!(
            (run.succeeded_count, run.failed_count, run.reclaimed_bytes),
            (39, 1, 234)
        );
        assert!(!run.results[12].ok);
        assert_eq!(fs::read(changed).unwrap(), b"keep this");
        assert!(undo.is_empty());
        assert!(manager.load_plan(version).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn creates_and_applies_verified_plan() {
        let tmp = std::env::temp_dir().join(format!("kc-plan-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let target = tmp.join("junk.log");
        std::fs::write(&target, vec![b'x'; 2048]).unwrap();
        let fp = fingerprint_path(&target).unwrap();

        let manager = PlanManager::new(tmp.join("state"));
        let plan = manager
            .create_plan(vec![PlanItem {
                id: "item-1".into(),
                rule_id: "test.rule".into(),
                label: "junk.log".into(),
                category: "system_junk".into(),
                path: target.display().to_string(),
                bytes: 2048,
                mode: RemovalMode::Permanent,
                fingerprint: fp,
            }])
            .unwrap();

        assert!(plan.selection_version.starts_with("kc_"));
        let dry = manager
            .apply_plan(&plan.selection_version, &AppConfig::default(), true)
            .unwrap();
        assert_eq!(dry.reclaimed_bytes, 2048);
        assert!(target.exists());

        let applied = manager
            .apply_plan(&plan.selection_version, &AppConfig::default(), false)
            .unwrap();
        assert_eq!(applied.succeeded_count, 1);
        assert!(!target.exists());
        assert_eq!(manager.recent_audit(10).unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
