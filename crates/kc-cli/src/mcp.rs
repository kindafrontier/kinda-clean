use anyhow::Result;
use kc_core::{AppConfig, PlanManager, ProtectedFolderSet, volume_status};
use kc_offload::{OffloadRequest, detect_environment_integrations, offload_path};
use kc_smartcare::{build_plan_for_selection, scan_smart_care};
use kc_space::{ScanOptions, scan_space};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

pub fn run_stdio_server(default_root: PathBuf) -> Result<()> {
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": format!("Parse error: {err}") }
                });
                writeln!(stdout, "{}", err_resp)?;
                stdout.flush()?;
                continue;
            }
        };

        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        // Notifications carry no id and expect no response.
        if id.is_none() {
            continue;
        }

        let response = match method {
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": "kinda-clean",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }),
            "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            "tools/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tool_catalog() }
            }),
            "tools/call" => {
                let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let args = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                match dispatch_tool(name, &args, &default_root) {
                    Ok(payload) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{
                                "type": "text",
                                "text": serde_json::to_string_pretty(&payload)?
                            }],
                            "structuredContent": payload
                        }
                    }),
                    Err(err) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "isError": true,
                            "content": [{
                                "type": "text",
                                "text": format!("kinda-clean error: {err}")
                            }]
                        }
                    }),
                }
            }
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            }),
        };

        writeln!(stdout, "{}", response)?;
        stdout.flush()?;
    }

    Ok(())
}

fn tool_catalog() -> Value {
    json!([
        {"name":"health_snapshot","description":"Read top CPU and memory processes, swap and startup service paths.","inputSchema":{"type":"object","properties":{}}},
        {"name":"review_downloads","description":"Read-only local duplicate and large file review in Downloads. Only run on explicit request.","inputSchema":{"type":"object","properties":{}}},
        {"name":"app_inventory","description":"Read installed app bundle sizes.","inputSchema":{"type":"object","properties":{}}},
        {
            "name": "disk_status",
            "description": "Read current volume usage, purgeable bytes, and detected Frontier/rclone backup integrations.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Path to probe (defaults to ~)" }
                }
            }
        },
        {
            "name": "smartcare_scan",
            "description": "Run a read-only Smart Care scan across System Junk, Xcode/Dev caches, Agent & Frontier Hygiene, Local Models, and Trash.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "space_scan",
            "description": "Run a parallel Space Explorer scan returning largest folders, iCloud dataless counts, hard-link dedup, and >500 MB offload candidates.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Directory to scan (defaults to ~)" },
                    "max_depth": { "type": "integer", "minimum": 1, "maximum": 8 }
                }
            }
        },
        {
            "name": "create_cleanup_plan",
            "description": "Build a verified, TOCTOU-fingerprinted cleanup plan returning a selection_version token. No files are modified.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "item_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional Smart Care item IDs. Omit to plan all safe auto-selected items."
                    }
                }
            }
        },
        {
            "name": "apply_cleanup_plan",
            "description": "Apply or dry-run a verified cleanup plan using its selection_version token. Defaults to dry_run=true.",
            "inputSchema": {
                "type": "object",
                "required": ["selection_version"],
                "properties": {
                    "selection_version": { "type": "string" },
                    "dry_run": { "type": "boolean", "default": true }
                }
            }
        },
        {
            "name": "offload_path",
            "description": "Preview or copy files with rclone, rsync or an external volume. Only local archives support destination verification and optional reclaim.",
            "inputSchema": {
                "type": "object",
                "required": ["source_path", "profile_id"],
                "properties": {
                    "source_path": { "type": "string" },
                    "profile_id": { "type": "string" },
                    "dry_run": { "type": "boolean", "default": true },
                    "reclaim_local": { "type": "boolean", "default": false }
                }
            }
        },
        {
            "name": "list_protected_paths",
            "description": "List all folders unconditionally protected by kinda clean.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "recent_audit",
            "description": "Read recent cleanup and offload receipts from the local audit ledger.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                }
            }
        }
    ])
}

fn dispatch_tool(name: &str, args: &Value, default_root: &PathBuf) -> Result<Value> {
    let config = AppConfig::load()?;
    let manager = PlanManager::default_store();

    match name {
        "health_snapshot" => Ok(serde_json::to_value(kc_smartcare::health::health()?)?),
        "review_downloads" => Ok(serde_json::to_value(kc_smartcare::library::downloads()?)?),
        "app_inventory" => Ok(serde_json::to_value(kc_smartcare::library::applications()?)?),
        "disk_status" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .map(AppConfig::expand_tilde)
                .unwrap_or_else(|| default_root.clone());
            let vol = volume_status(&path)?;
            let integrations = detect_environment_integrations(&config);
            Ok(json!({ "volume": vol, "integrations": integrations }))
        }
        "smartcare_scan" => {
            let report = scan_smart_care(&config)?;
            Ok(serde_json::to_value(report)?)
        }
        "space_scan" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .map(AppConfig::expand_tilde)
                .unwrap_or_else(|| default_root.clone());
            let max_depth = args
                .get("max_depth")
                .and_then(|v| v.as_u64())
                .map(|n| n.clamp(1, 8) as usize)
                .unwrap_or(4);
            let opts = ScanOptions {
                max_depth,
                offload_threshold_bytes: config.offload_threshold_bytes,
                ..Default::default()
            };
            let report = scan_space(&path, &config, &opts)?;
            Ok(serde_json::to_value(report)?)
        }
        "create_cleanup_plan" => {
            let report = scan_smart_care(&config)?;
            let ids: Option<Vec<String>> = args.get("item_ids").and_then(|v| {
                v.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
            });
            let plan = build_plan_for_selection(&report, ids.as_deref(), &manager)?;
            Ok(serde_json::to_value(plan)?)
        }
        "apply_cleanup_plan" => {
            let token = args
                .get("selection_version")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("selection_version is required"))?;
            let dry_run = args
                .get("dry_run")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            kc_smartcare::scanner::check_plan_apps(&manager.load_plan(token)?)?;
            let receipt = manager.apply_plan(token, &config, dry_run)?;
            if !receipt.dry_run && receipt.succeeded_count > 0 {
                kc_space::invalidate_cached_scan();
            }
            Ok(serde_json::to_value(receipt)?)
        }
        "offload_path" => {
            let source_path = args
                .get("source_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("source_path is required"))?
                .to_string();
            let profile_id = args
                .get("profile_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("profile_id is required"))?
                .to_string();
            let dry_run = args
                .get("dry_run")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let reclaim_local = args
                .get("reclaim_local")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let receipt = offload_path(
                &OffloadRequest {
                    source_path,
                    profile_id,
                    dry_run,
                    reclaim_local,
                },
                &config,
                &manager,
            )?;
            if receipt.local_reclaimed {
                kc_space::invalidate_cached_scan();
            }
            Ok(serde_json::to_value(receipt)?)
        }
        "list_protected_paths" => {
            let set = ProtectedFolderSet::default_with_config(&config);
            let paths: Vec<String> = set
                .paths()
                .iter()
                .map(|p| p.display().to_string())
                .collect();
            Ok(json!({ "protected_paths": paths }))
        }
        "recent_audit" => {
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|n| n.clamp(1, 100) as usize)
                .unwrap_or(20);
            let entries = manager.recent_audit(limit)?;
            Ok(serde_json::to_value(entries)?)
        }
        _ => Err(anyhow::anyhow!("unknown tool: {name}")),
    }
}
