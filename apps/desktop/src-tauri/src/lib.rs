mod activity;
mod cleanup;
use kc_core::{
    AppConfig, AuditEntry, CleanupPlan, PlanManager, ProtectedFolderSet, VolumeStatus,
    safe_remove_path, validate_removable_path, volume_status,
};
use kc_offload::{
    EnvironmentIntegrations, OffloadReceipt, OffloadRequest, detect_environment_integrations,
    offload_path,
};
use kc_smartcare::{
    RulePack, SmartCareReport, build_plan_for_selection, load_rule_pack, scan_smart_care,
};
use kc_space::{
    PackedBubble, PendingScan, ScanOptions, SpaceNode, SpaceScanReport, load_cached_scan,
    pack_bubbles, scan_space,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{Manager, State};

struct AppState {
    last_smartcare: Mutex<Option<SmartCareReport>>,
    candidates: Mutex<Vec<activity::Candidate>>,
    visible_apps: Mutex<Vec<activity::Candidate>>,
}

#[derive(Serialize)]
struct DashboardBootstrap {
    volume: VolumeStatus,
    integrations: EnvironmentIntegrations,
    protected_paths: Vec<String>,
    cached_space: Option<SpaceScanReport>,
    audit: Vec<AuditEntry>,
    config: AppConfig,
}

// Keep disk access and external commands off both the UI and async IPC workers.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn bootstrap_state() -> Result<DashboardBootstrap, String> {
    blocking(move || {
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
        let volume = volume_status(&home).map_err(|e| e.to_string())?;
        let integrations = detect_environment_integrations(&config);
        let protected_paths = ProtectedFolderSet::default_with_config(&config)
            .paths()
            .iter()
            .map(|p| p.display().to_string())
            .collect();
        let cached_space = load_cached_scan();
        let audit = PlanManager::default_store()
            .recent_audit(25)
            .unwrap_or_default();

        Ok(DashboardBootstrap {
            volume,
            integrations,
            protected_paths,
            cached_space,
            audit,
            config,
        })
    })
    .await
}

#[tauri::command]
async fn run_smartcare_scan(state: State<'_, AppState>) -> Result<SmartCareReport, String> {
    let report = blocking(move || {
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        scan_smart_care(&config).map_err(|e| e.to_string())
    })
    .await?;
    *state.last_smartcare.lock().unwrap() = Some(report.clone());
    Ok(report)
}

#[tauri::command]
async fn run_space_scan(
    path: Option<String>,
    max_depth: Option<usize>,
) -> Result<SpaceScanReport, String> {
    let cache = PendingScan::begin();
    blocking(move || {
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let target = path
            .map(|p| AppConfig::expand_tilde(&p))
            .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")));
        let opts = ScanOptions {
            max_depth: max_depth.unwrap_or(4).clamp(1, 6),
            offload_threshold_bytes: config.offload_threshold_bytes,
            ..Default::default()
        };
        let report = scan_space(&target, &config, &opts).map_err(|e| e.to_string())?;
        let _ = cache.save(&report);
        Ok(report)
    })
    .await
}

#[tauri::command(async)]
fn pack_space_children(children: Vec<SpaceNode>) -> Vec<PackedBubble> {
    pack_bubbles(&children, 20)
}

#[tauri::command]
async fn create_cleanup_plan(
    item_ids: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<CleanupPlan, String> {
    let cached = state.last_smartcare.lock().unwrap().clone();
    blocking(move || {
        let report = match cached {
            Some(r) => r,
            None => {
                let config = AppConfig::load().map_err(|e| e.to_string())?;
                scan_smart_care(&config).map_err(|e| e.to_string())?
            }
        };
        let manager = PlanManager::default_store();
        build_plan_for_selection(&report, item_ids.as_deref(), &manager).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn apply_cleanup_plan(
    selection_version: String,
    dry_run: bool,
    recent_version: Option<String>,
    on_progress: tauri::ipc::Channel<[usize; 2]>,
    state: State<'_, std::sync::Arc<cleanup::RecentCleanup>>,
) -> Result<cleanup::Receipt, String> {
    let recent = state.inner().clone();
    blocking(move || {
        recent.run(
            &selection_version,
            dry_run,
            recent_version.as_deref(),
            &on_progress,
        )
    })
    .await
}

#[tauri::command]
async fn review_recent_cleanup(
    selection_version: String,
    state: State<'_, AppState>,
    recent: State<'_, std::sync::Arc<cleanup::RecentCleanup>>,
) -> Result<CleanupPlan, String> {
    let scan = state
        .last_smartcare
        .lock()
        .unwrap()
        .clone()
        .ok_or("Scan unavailable.")?;
    let recent = recent.inner().clone();
    blocking(move || recent.review_recent(&selection_version, &scan)).await
}

#[tauri::command]
async fn undo_cleanup(
    selection_version: String,
    state: State<'_, std::sync::Arc<cleanup::RecentCleanup>>,
) -> Result<cleanup::Restored, String> {
    let recent = state.inner().clone();
    blocking(move || recent.undo(&selection_version)).await
}

#[tauri::command]
async fn trash_space_path(path: String) -> Result<String, String> {
    blocking(move || {
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let protected = ProtectedFolderSet::default_with_config(&config);
        let target = Path::new(&path);
        let fp = validate_removable_path(target, &protected).map_err(|e| e.to_string())?;
        let directory = target.is_dir();
        safe_remove_path(target, &protected, Some(&fp), true).map_err(|e| e.to_string())?;
        kc_space::invalidate_cached_scan();
        let logged = PlanManager::default_store().append_audit(AuditEntry {
            timestamp: chrono::Utc::now(),
            action: "space_trash".into(),
            selection_version: None,
            bytes: if directory { 0 } else { fp.size },
            item_count: 1,
            detail: path.clone(),
        });
        if logged.is_err() {
            return Ok("Moved to Trash. Couldn’t save this to activity history.".into());
        }
        Ok("Moved to Trash.".into())
    })
    .await
}

#[tauri::command]
async fn run_offload(request: OffloadRequest) -> Result<OffloadReceipt, String> {
    blocking(move || {
        let config = AppConfig::load().map_err(|e| e.to_string())?;
        let manager = PlanManager::default_store();
        let receipt = offload_path(&request, &config, &manager).map_err(|e| e.to_string())?;
        if receipt.local_reclaimed {
            kc_space::invalidate_cached_scan();
        }
        Ok(receipt)
    })
    .await
}

#[tauri::command]
async fn get_rule_pack() -> Result<RulePack, String> {
    blocking(move || load_rule_pack().map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn get_audit_log() -> Result<Vec<AuditEntry>, String> {
    blocking(move || {
        PlanManager::default_store()
            .recent_audit(30)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn reveal_in_finder(path: String) -> Result<(), String> {
    blocking(move || {
        #[cfg(target_os = "macos")]
        {
            Command::new("/usr/bin/open")
                .args(["-R", &path])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn quicklook_path(path: String) -> Result<(), String> {
    blocking(move || {
        #[cfg(target_os = "macos")]
        {
            Command::new("/usr/bin/qlmanage")
                .args(["-p", &path])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn save_preferences(theme: String, paper_companion: bool) -> Result<(), String> {
    blocking(move || {
        let mut config = AppConfig::load().map_err(|e| e.to_string())?;
        config.theme = theme;
        config.paper_companion = paper_companion;
        config.save().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn available_assistants() -> Result<Vec<&'static str>, String> {
    blocking(|| Ok(kc_smartcare::advice::available_assistants())).await
}

#[tauri::command]
async fn ask_assistant(client: String, project: String, prompt: String) -> Result<String, String> {
    blocking(move || {
        kc_smartcare::advice::ask_assistant(&client, &project, &prompt).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn health_snapshot(state: State<'_, AppState>) -> Result<activity::Activity, String> {
    let snapshot = blocking(activity::snapshot).await?;
    *state.visible_apps.lock().unwrap() = snapshot.visible_apps();
    Ok(snapshot)
}

#[tauri::command]
fn show_application(pid: u32, launched: String, state: State<'_, AppState>) -> Result<(), String> {
    let item = state
        .visible_apps
        .lock()
        .unwrap()
        .iter()
        .find(|a| a.matches(pid, &launched))
        .cloned()
        .ok_or("Check again to refresh the list of open apps.")?;
    item.show()
}

#[tauri::command]
async fn scan_activity(state: State<'_, AppState>) -> Result<activity::Activity, String> {
    let snapshot = health_snapshot(state.clone()).await?;
    *state.candidates.lock().unwrap() = snapshot.candidates.clone();
    Ok(snapshot)
}

#[tauri::command]
fn request_quit(pid: u32, launched: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut items = state.candidates.lock().unwrap();
    let index = items
        .iter()
        .position(|a| a.matches(pid, &launched))
        .ok_or("Scan again before quitting this app.")?;
    let candidate = items.swap_remove(index);
    drop(items);
    candidate.request_quit()
}

#[tauri::command]
async fn protection_status() -> Result<kc_smartcare::protection::Protection, String> {
    blocking(|| Ok(kc_smartcare::protection::protection())).await
}

#[tauri::command]
async fn inspect_library(scope: String) -> Result<kc_smartcare::library::Inventory, String> {
    blocking(move || match scope.as_str() {
        "downloads" => kc_smartcare::library::downloads().map_err(|e| e.to_string()),
        "apps" => kc_smartcare::library::applications().map_err(|e| e.to_string()),
        _ => Err("Unknown library".into()),
    })
    .await
}

// AppKit owns the file chooser. Only its path comes back, and selecting
// a file never starts a transfer. Synchronous Tauri commands run on the UI thread.
#[tauri::command]
fn choose_backup_source() -> Result<Option<String>, String> {
    pick_path(true)
}

#[tauri::command]
fn choose_project_folder() -> Result<Option<String>, String> {
    pick_path(false)
}

fn pick_path(allow_files: bool) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
        let mtm = MainThreadMarker::new().ok_or("File chooser unavailable.")?;
        let panel = NSOpenPanel::openPanel(mtm);
        panel.setCanChooseDirectories(true);
        panel.setCanChooseFiles(allow_files);
        panel.setCanCreateDirectories(false);
        panel.setAllowsMultipleSelection(false);
        panel.setResolvesAliases(false);
        if panel.runModal() != NSModalResponseOK {
            return Ok(None);
        }
        let path = panel
            .URL()
            .and_then(|url| url.to_file_path())
            .and_then(|p| p.into_os_string().into_string().ok())
            .ok_or("Couldn’t read this path.")?;
        Ok(Some(path))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = allow_files;
        Err("Enter a path to continue.".into())
    }
}

#[tauri::command]
async fn open_mac_tool(tool: String) -> Result<(), String> {
    blocking(move || {
        let args = match tool.as_str() {
            "activity" => vec!["-b", "com.apple.ActivityMonitor"],
            "login" => vec!["x-apple.systempreferences:com.apple.LoginItems-Settings.extension"],
            "updates" => {
                vec!["x-apple.systempreferences:com.apple.Software-Update-Settings.extension"]
            }
            "privacy" => {
                vec!["x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension"]
            }
            "store" => vec!["macappstore://showUpdatesPage"],
            "storage" => vec!["x-apple.systempreferences:com.apple.settings.Storage"],
            _ => return Err("Unknown Mac tool".into()),
        };
        let status = Command::new("/usr/bin/open")
            .args(args)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("Couldn’t open that tool. Try System Settings.".into());
        }
        Ok(())
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // All preview and release bundles use the same application identifier.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(std::sync::Arc::new(cleanup::RecentCleanup::default()))
        .manage(AppState {
            last_smartcare: Mutex::new(None),
            candidates: Mutex::new(Vec::new()),
            visible_apps: Mutex::new(Vec::new()),
        })
        .invoke_handler(tauri::generate_handler![
            show_application,
            scan_activity,
            request_quit,
            protection_status,
            health_snapshot,
            inspect_library,
            open_mac_tool,
            choose_backup_source,
            choose_project_folder,
            available_assistants,
            ask_assistant,
            bootstrap_state,
            run_smartcare_scan,
            run_space_scan,
            pack_space_children,
            create_cleanup_plan,
            apply_cleanup_plan,
            undo_cleanup,
            review_recent_cleanup,
            trash_space_path,
            run_offload,
            get_rule_pack,
            get_audit_log,
            reveal_in_finder,
            quicklook_path,
            save_preferences,
        ])
        .run(tauri::generate_context!())
        .expect("error while running kinda clean.");
}
