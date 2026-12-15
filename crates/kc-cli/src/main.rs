mod mcp;

use anyhow::Result;
use clap::{Parser, Subcommand};
use kc_core::{AppConfig, PlanManager, ProtectedFolderSet, format_bytes, volume_status};
use kc_offload::{OffloadRequest, detect_environment_integrations, offload_path};
use kc_smartcare::{build_plan_for_selection, load_rule_pack, scan_smart_care};
use kc_space::{ScanOptions, save_cached_scan, scan_space};
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    name = "kinda-clean",
    version,
    about = "Explore disk usage, review cleanup plans and back up files on macOS."
)]
struct Cli {
    /// Output machine-readable JSON
    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Show disk pressure, volume stats, and Frontier/backup integrations
    Status {
        #[arg(default_value = "~")]
        path: String,
    },
    /// Run a read-only Smart Care scan (System Junk, Xcode, Agent Hygiene, Local Models, Trash)
    Smartcare,
    /// Report top processes and launch services without changing them
    Health,
    /// Find large, old, duplicate and installer files in Downloads
    Downloads,
    /// Measure installed app bundles
    Apps,
    /// Run a fast parallel Space Explorer scan
    Space {
        #[arg(default_value = "~")]
        path: String,
        #[arg(long, default_value_t = 4)]
        depth: usize,
        #[arg(long, default_value_t = 15)]
        top: usize,
    },
    /// Create a verified cleanup plan with a selection_version token
    Plan {
        /// Specific Smart Care item IDs (omit to plan all safe auto-selected items)
        #[arg(long = "id")]
        ids: Vec<String>,
    },
    /// Apply (or dry-run) a previously created plan by its selection_version token
    Apply {
        #[arg(long = "token")]
        selection_version: String,
        /// Actually remove/trash items (omit for dry-run preview)
        #[arg(long)]
        execute: bool,
    },
    /// Offload a large file or folder with a SHA-256 source manifest
    Offload {
        path: String,
        #[arg(long)]
        profile: String,
        /// Execute the transfer (omit for dry-run preview)
        #[arg(long)]
        execute: bool,
        /// Move the original to Trash after verifying a local archive (local profiles only)
        #[arg(long)]
        reclaim: bool,
    },
    /// Inspect transparent Smart Care rules or protected paths
    Rules,
    /// Show protected folders locked against removal
    Protected,
    /// Show recent audit ledger entries
    Audit {
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Start the native stdio MCP server for Frontier, T3 Code, Claude, and k.
    Mcp,
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let config = AppConfig::load()?;
    let manager = PlanManager::default_store();

    match cli.command {
        Commands::Status { path } => {
            let expanded = AppConfig::expand_tilde(&path);
            let vol = volume_status(&expanded)?;
            let integrations = detect_environment_integrations(&config);
            if cli.json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "volume": vol,
                        "integrations": integrations,
                    }))?
                );
            } else {
                println!("kinda clean.  {} ({})", vol.mount_point, vol.filesystem);
                println!(
                    "  Used: {} / {} ({:.1}%)  |  Available: {}",
                    format_bytes(vol.used_bytes),
                    format_bytes(vol.total_bytes),
                    vol.used_percent,
                    format_bytes(vol.available_bytes)
                );
                if let Some(p) = vol.purgeable_bytes {
                    println!("  Purgeable (macOS): {}", format_bytes(p));
                }
                println!(
                    "  Frontier: {}  |  rclone: {}  |  Offload profiles: {}",
                    if integrations.frontier_installed {
                        "detected"
                    } else {
                        "not found"
                    },
                    integrations.rclone_path.as_deref().unwrap_or("not found"),
                    integrations.profiles.len()
                );
            }
        }
        Commands::Health => println!(
            "{}",
            serde_json::to_string_pretty(&kc_smartcare::health::health()?)?
        ),
        Commands::Downloads => println!(
            "{}",
            serde_json::to_string_pretty(&kc_smartcare::library::downloads()?)?
        ),
        Commands::Apps => println!(
            "{}",
            serde_json::to_string_pretty(&kc_smartcare::library::applications()?)?
        ),
        Commands::Smartcare => {
            let report = scan_smart_care(&config)?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                println!(
                    "Smart Care scan ({} ms, {} rules)",
                    report.duration_ms, report.rule_count
                );
                println!(
                    "  Reclaimable: {}  |  Safe auto-selected: {}",
                    format_bytes(report.total_reclaimable_bytes),
                    format_bytes(report.recommended_bytes)
                );
                for cat in &report.categories {
                    println!(
                        "  {:28} {:>10}  ({} items, {} locked)",
                        cat.display_name,
                        format_bytes(cat.total_bytes),
                        cat.item_count,
                        cat.blocked_count
                    );
                }
                if !report.items.is_empty() {
                    println!("\nTop items:");
                    for item in report.items.iter().take(12) {
                        let lock = item
                            .blocked_by_app
                            .as_deref()
                            .map(|a| format!(" [locked: {a} running]"))
                            .unwrap_or_default();
                        println!(
                            "  {:>10}  {:34}  {}{}",
                            format_bytes(item.bytes),
                            item.id,
                            item.path,
                            lock
                        );
                    }
                }
            }
        }
        Commands::Space { path, depth, top } => {
            let expanded = AppConfig::expand_tilde(&path);
            let opts = ScanOptions {
                max_depth: depth,
                offload_threshold_bytes: config.offload_threshold_bytes,
                ..Default::default()
            };
            let report = scan_space(&expanded, &config, &opts)?;
            let _ = save_cached_scan(&report);
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                println!(
                    "Space Explorer: {}  ({} ms, {}, {} entries, {} dataless iCloud)",
                    report.root_path,
                    report.duration_ms,
                    report.scanner_engine,
                    report.total_entries,
                    report.dataless_files
                );
                println!(
                    "  Total measured: {}",
                    format_bytes(report.root.physical_bytes)
                );
                for child in report.root.children.iter().take(top) {
                    let flags = [
                        if child.is_protected { "protected" } else { "" },
                        if child.offload_candidate {
                            "offload>500MB"
                        } else {
                            ""
                        },
                    ]
                    .into_iter()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(", ");
                    let suffix = if flags.is_empty() {
                        String::new()
                    } else {
                        format!("  [{flags}]")
                    };
                    println!(
                        "  {:>10}  {}{}",
                        format_bytes(child.physical_bytes),
                        child.name,
                        suffix
                    );
                }
            }
        }
        Commands::Plan { ids } => {
            let report = scan_smart_care(&config)?;
            let filter = if ids.is_empty() {
                None
            } else {
                Some(ids.as_slice())
            };
            let plan = build_plan_for_selection(&report, filter, &manager)?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&plan)?);
            } else {
                println!("Plan token: {}", plan.selection_version);
                println!(
                    "Items: {}  |  Total: {}  |  Expires: {}",
                    plan.item_count,
                    format_bytes(plan.total_bytes),
                    plan.expires_at
                );
                println!(
                    "Run `kinda-clean apply --token {} --execute` to apply.",
                    plan.selection_version
                );
            }
        }
        Commands::Apply {
            selection_version,
            execute,
        } => {
            kc_smartcare::scanner::check_plan_apps(&manager.load_plan(&selection_version)?)?;
            let receipt = manager.apply_plan(&selection_version, &config, !execute)?;
            if !receipt.dry_run && receipt.succeeded_count > 0 {
                kc_space::invalidate_cached_scan();
            }
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&receipt)?);
            } else {
                let mode = if receipt.dry_run {
                    "DRY RUN"
                } else {
                    "APPLIED"
                };
                println!(
                    "[{mode}] {}  |  Reclaimed: {}  ({} ok, {} failed)",
                    receipt.selection_version,
                    format_bytes(receipt.reclaimed_bytes),
                    receipt.succeeded_count,
                    receipt.failed_count
                );
            }
        }
        Commands::Offload {
            path,
            profile,
            execute,
            reclaim,
        } => {
            let receipt = offload_path(
                &OffloadRequest {
                    source_path: path,
                    profile_id: profile,
                    dry_run: !execute,
                    reclaim_local: reclaim,
                },
                &config,
                &manager,
            )?;
            if receipt.local_reclaimed {
                kc_space::invalidate_cached_scan();
            }
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&receipt)?);
            } else {
                let mode = if receipt.dry_run {
                    "DRY RUN"
                } else {
                    "OFFLOADED"
                };
                println!(
                    "[{mode}] {} ({}, {} files)",
                    receipt.source_path,
                    format_bytes(receipt.bytes),
                    receipt.file_count
                );
                println!("  Destination: {}", receipt.destination);
                if let Some(sha) = &receipt.manifest_sha256 {
                    println!("  SHA-256:     {sha}");
                }
                if receipt.audit_error.is_some() {
                    eprintln!("Couldn’t save this backup to activity history.");
                }
                println!("  Command:     {}", receipt.command_preview);
                if !receipt.dry_run {
                    println!(
                        "  Verified: {}  |  Local moved to Trash: {}",
                        receipt.verified, receipt.local_reclaimed
                    );
                }
            }
        }
        Commands::Rules => {
            let pack = load_rule_pack()?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&pack)?);
            } else {
                for rule in &pack.rules {
                    println!(
                        "{:30} [{:?} | {:?}] {}",
                        rule.id, rule.category, rule.safety, rule.name
                    );
                }
            }
        }
        Commands::Protected => {
            let set = ProtectedFolderSet::default_with_config(&config);
            let paths: Vec<String> = set
                .paths()
                .iter()
                .map(|p| p.display().to_string())
                .collect();
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&paths)?);
            } else {
                for p in paths {
                    println!("  {p}");
                }
            }
        }
        Commands::Audit { limit } => {
            let entries = manager.recent_audit(limit)?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&entries)?);
            } else if entries.is_empty() {
                println!("No audit entries yet.");
            } else {
                for e in entries {
                    println!(
                        "{}  {:20} {:>10}  {}",
                        e.timestamp.format("%Y-%m-%d %H:%M"),
                        e.action,
                        format_bytes(e.bytes),
                        e.detail
                    );
                }
            }
        }
        Commands::Mcp => {
            let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
            mcp::run_stdio_server(home)?;
        }
    }

    Ok(())
}
