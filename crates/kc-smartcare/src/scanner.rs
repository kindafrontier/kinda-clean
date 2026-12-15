use crate::maintenance::{MaintenanceStatus, collect_maintenance_status};
use crate::rules::{RuleCategory, RuleDefinition, SafetyTier, glob_matches, load_rule_pack};
use anyhow::Result;
use chrono::{DateTime, Utc};
use kc_core::safety::any_app_running;
use kc_core::{
    AppConfig, CleanupPlan, PathFingerprint, PlanItem, PlanManager, ProtectedFolderSet,
    RemovalMode, VolumeStatus, list_running_processes, validate_removable_path, volume_status,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
#[cfg(target_os = "macos")]
use std::os::macos::fs::MetadataExt as _;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::Instant;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartCareItem {
    pub id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub label: String,
    pub category: RuleCategory,
    pub path: String,
    pub bytes: u64,
    pub file_count: u64,
    pub safety: SafetyTier,
    pub auto_select: bool,
    pub delete_mode: RemovalMode,
    pub blocked_by_app: Option<String>,
    pub description: String,
    pub fingerprint: PathFingerprint,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategorySummary {
    pub category: RuleCategory,
    pub display_name: String,
    pub total_bytes: u64,
    pub recommended_bytes: u64,
    pub item_count: usize,
    pub blocked_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartCareReport {
    pub scanned_at: DateTime<Utc>,
    pub duration_ms: u64,
    pub volume: VolumeStatus,
    pub total_reclaimable_bytes: u64,
    pub recommended_bytes: u64,
    pub item_count: usize,
    pub categories: Vec<CategorySummary>,
    pub items: Vec<SmartCareItem>,
    pub maintenance: MaintenanceStatus,
    pub rule_count: usize,
}

pub fn scan_smart_care(config: &AppConfig) -> Result<SmartCareReport> {
    let start = Instant::now();
    let pack = load_rule_pack()?;
    let protected = ProtectedFolderSet::default_with_config(config);
    let running = list_running_processes();

    let mut items: Vec<SmartCareItem> = pack
        .rules
        .par_iter()
        .flat_map(|rule| scan_single_rule(rule, &protected, &running))
        .collect();

    // When the same path matches a broad and an app-specific rule, honor
    // the stricter lock or review requirement before grouping it.
    items.sort_by_key(|item| {
        (
            item.blocked_by_app.is_none(),
            item.auto_select,
            matches!(
                item.rule_id.as_str(),
                "macos.user_caches" | "macos.user_logs"
            ),
        )
    });
    retain_distinct_targets(&mut items);
    items.sort_by(|a, b| b.bytes.cmp(&a.bytes));

    let mut by_cat: BTreeMap<String, CategorySummary> = BTreeMap::new();
    for cat in [
        RuleCategory::SystemJunk,
        RuleCategory::DevJunk,
        RuleCategory::AgentHygiene,
        RuleCategory::LocalModels,
        RuleCategory::TrashBins,
    ] {
        by_cat.insert(
            cat.as_str().to_string(),
            CategorySummary {
                category: cat,
                display_name: cat.display_name().to_string(),
                total_bytes: 0,
                recommended_bytes: 0,
                item_count: 0,
                blocked_count: 0,
            },
        );
    }

    let mut total_reclaimable_bytes = 0u64;
    let mut recommended_bytes = 0u64;

    for item in &items {
        total_reclaimable_bytes = total_reclaimable_bytes.saturating_add(item.bytes);
        let is_rec = item.auto_select && item.blocked_by_app.is_none();
        if is_rec {
            recommended_bytes = recommended_bytes.saturating_add(item.bytes);
        }
        if let Some(summary) = by_cat.get_mut(item.category.as_str()) {
            summary.total_bytes = summary.total_bytes.saturating_add(item.bytes);
            if is_rec {
                summary.recommended_bytes = summary.recommended_bytes.saturating_add(item.bytes);
            }
            summary.item_count += 1;
            if item.blocked_by_app.is_some() {
                summary.blocked_count += 1;
            }
        }
    }

    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let volume = volume_status(&home)?;
    let maintenance = collect_maintenance_status();

    Ok(SmartCareReport {
        scanned_at: Utc::now(),
        duration_ms: start.elapsed().as_millis() as u64,
        volume,
        total_reclaimable_bytes,
        recommended_bytes,
        item_count: items.len(),
        categories: by_cat.into_values().collect(),
        items,
        maintenance,
        rule_count: pack.rules.len(),
    })
}

// Prefer the narrow match. A broad rule can otherwise count an updater or a
// package cache twice and offer to move its entire parent as well.
fn retain_distinct_targets(items: &mut Vec<SmartCareItem>) {
    let mut parents = HashSet::new();
    for item in items.iter() {
        for ancestor in Path::new(&item.path).ancestors().skip(1) {
            parents.insert(ancestor.to_owned());
        }
    }
    let mut seen = HashSet::new();
    items.retain(|item| !parents.contains(Path::new(&item.path)) && seen.insert(item.path.clone()));
}

/// Recheck the rules at approval time on every client.
pub fn check_plan_apps(plan: &CleanupPlan) -> Result<()> {
    let pack = load_rule_pack()?;
    let running = list_running_processes();
    for item in &plan.items {
        let rule = pack
            .rules
            .iter()
            .find(|rule| rule.id == item.rule_id)
            .ok_or_else(|| anyhow::anyhow!("Cleanup rules changed. Scan again."))?;
        anyhow::ensure!(
            rule.require_app_closed.is_empty() || !running.is_empty(),
            "Couldn’t check open apps. Scan again."
        );
        if let Some(name) = any_app_running(&rule.require_app_closed, &running) {
            anyhow::bail!("{name} is open. Quit it and scan again.");
        }
    }
    Ok(())
}

pub fn build_plan_for_selection(
    report: &SmartCareReport,
    selected_ids: Option<&[String]>,
    manager: &PlanManager,
) -> Result<CleanupPlan> {
    let selected_set: Option<HashSet<&str>> =
        selected_ids.map(|ids| ids.iter().map(|s| s.as_str()).collect());

    let plan_items: Vec<PlanItem> = report
        .items
        .iter()
        .filter(|item| {
            if item.blocked_by_app.is_some() {
                return false;
            }
            match &selected_set {
                Some(set) => set.contains(item.id.as_str()),
                None => item.auto_select,
            }
        })
        .map(|item| PlanItem {
            id: item.id.clone(),
            rule_id: item.rule_id.clone(),
            label: item.label.clone(),
            category: item.category.as_str().to_string(),
            path: item.path.clone(),
            bytes: item.bytes,
            mode: item.delete_mode,
            fingerprint: item.fingerprint.clone(),
        })
        .collect();

    manager.create_plan(plan_items)
}

fn scan_single_rule(
    rule: &RuleDefinition,
    protected: &ProtectedFolderSet,
    running: &HashSet<String>,
) -> Vec<SmartCareItem> {
    let blocked_by_app = any_app_running(&rule.require_app_closed, running);
    let mut results = Vec::new();

    for raw_pattern in &rule.paths {
        let expanded = expand_simple_glob(&AppConfig::expand_tilde(raw_pattern));
        for path in expanded {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            // A lossy path might later point to a different file.
            let Some(path_str) = path.to_str().map(str::to_owned) else {
                continue;
            };

            if rule
                .exclude_globs
                .iter()
                .any(|g| glob_matches(g, &name) || (g.contains('/') && glob_matches(g, &path_str)))
            {
                continue;
            }

            let Ok(fingerprint) = validate_removable_path(&path, protected) else {
                continue;
            };

            let (bytes, file_count) = measure_path_physical(&path);
            if bytes < 64 * 1024 {
                // Skip tiny (<64 KB) entries to keep Smart Care signal high.
                continue;
            }

            // Different profiles and package managers often share a leaf name.
            let digest = Sha256::digest(path.as_os_str().as_encoded_bytes());
            let id = format!("{}:{digest:x}", rule.id);

            results.push(SmartCareItem {
                id,
                rule_id: rule.id.clone(),
                rule_name: rule.name.clone(),
                label: if name.is_empty() {
                    rule.name.clone()
                } else {
                    name
                },
                category: rule.category,
                path: path_str,
                bytes,
                file_count,
                safety: rule.safety,
                auto_select: rule.auto_select && blocked_by_app.is_none(),
                delete_mode: rule.delete_mode,
                blocked_by_app: blocked_by_app.clone(),
                description: rule.description.clone(),
                fingerprint,
            });
        }
    }

    results
}

fn expand_simple_glob(pattern: &Path) -> Vec<PathBuf> {
    let raw = pattern.to_string_lossy();
    if !raw.contains('*') && !raw.contains('?') {
        return if pattern.exists() {
            vec![pattern.to_path_buf()]
        } else {
            Vec::new()
        };
    }

    let components: Vec<String> = pattern
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();

    let mut current = vec![PathBuf::new()];
    for comp in components {
        if comp == "/" {
            current = vec![PathBuf::from("/")];
            continue;
        }
        let mut next = Vec::new();
        if comp.contains('*') || comp.contains('?') {
            for base in &current {
                let Ok(entries) = std::fs::read_dir(base) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    if glob_matches(&comp, &fname) {
                        next.push(entry.path());
                    }
                }
            }
        } else {
            for base in &current {
                let candidate = base.join(&comp);
                if std::fs::symlink_metadata(&candidate).is_ok() {
                    next.push(candidate);
                }
            }
        }
        current = next;
        if current.is_empty() {
            break;
        }
    }

    current
}

fn measure_path_physical(path: &Path) -> (u64, u64) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() {
        return (0, 0);
    }
    if !meta.is_dir() {
        #[cfg(target_os = "macos")]
        if (meta.st_flags() & 0x4000_0000) != 0 {
            return (0, 1);
        }
        return (meta.blocks().saturating_mul(512), 1);
    }

    let mut total_bytes = 0u64;
    let mut files = 0u64;
    for entry in WalkDir::new(path).follow_links(false).into_iter().flatten() {
        if entry.file_type().is_file() {
            if let Ok(m) = entry.metadata() {
                #[cfg(target_os = "macos")]
                if (m.st_flags() & 0x4000_0000) != 0 {
                    files += 1;
                    continue;
                }
                total_bytes = total_bytes.saturating_add(m.blocks().saturating_mul(512));
                files += 1;
            }
        }
    }
    (total_bytes, files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn same_named_caches_have_distinct_stable_selections() {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "kc-cache-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&root).unwrap();
        let mut paths = vec![];
        for parent in ["bun", "cargo"] {
            let dir = root.join(parent).join("cache");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("data"), vec![42u8; 128 * 1024]).unwrap();
            paths.push(dir.to_str().unwrap().to_owned());
        }
        let mut rule = RuleDefinition {
            id: "test".into(),
            name: "Caches".into(),
            category: RuleCategory::DevJunk,
            safety: SafetyTier::Safe,
            auto_select: true,
            description: String::new(),
            paths,
            exclude_globs: vec![],
            require_app_closed: vec![],
            delete_mode: RemovalMode::Trash,
        };
        let protected = ProtectedFolderSet::default_with_config(&AppConfig::default());
        let scan = |rule: &RuleDefinition| scan_single_rule(rule, &protected, &HashSet::new());
        let first = scan(&rule);
        rule.exclude_globs = vec!["*bun*".into()];
        assert_eq!(scan(&rule).len(), 2);
        rule.exclude_globs = vec!["*/bun/*".into()];
        assert_eq!(scan(&rule).len(), 1);
        rule.exclude_globs.clear();
        rule.paths.reverse();
        let second = scan(&rule);
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(first.len(), 2);
        let mut parent = first[0].clone();
        parent.path = Path::new(&parent.path)
            .parent()
            .unwrap()
            .display()
            .to_string();
        let mut overlapping = vec![parent, first[0].clone(), first[0].clone(), first[1].clone()];
        retain_distinct_targets(&mut overlapping);
        assert_eq!(overlapping.len(), 2);
        assert_eq!(overlapping[0].path, first[0].path);
        assert_eq!(overlapping[1].path, first[1].path);
        assert_ne!(first[0].id, first[1].id);
        assert_eq!(first[0].id, second[1].id);
        assert_eq!(first[1].id, second[0].id);
    }
}
