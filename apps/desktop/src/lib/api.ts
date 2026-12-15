import { Channel, invoke } from "@tauri-apps/api/core";

export interface VolumeStatus {
  mount_point: string;
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  available_bytes: number;
  purgeable_bytes: number | null;
  used_percent: number;
  filesystem: string;
}

export interface OffloadProfile {
  id: string;
  name: string;
  transport: "rclone" | "rsync_ssh" | "local_archive";
  destination: string;
  binary_override?: string | null;
  extra_args: string[];
  detected: boolean;
}

export interface EnvironmentIntegrations {
  frontier_installed: boolean;
  frontier_cli_path: string | null;
  frontier_tunnel_active: boolean;
  rclone_path: string | null;
  rclone_remotes: string[];
  obsidian_vault_path: string | null;
  profiles: OffloadProfile[];
}

export type CloudStatus = "not_cloud" | "cloud_evicted" | "cloud_local";

export interface SpaceNode {
  path: string;
  name: string;
  physical_bytes: number;
  logical_bytes: number;
  file_count: number;
  dir_count: number;
  is_dir: boolean;
  is_protected: boolean;
  cloud_status: CloudStatus;
  offload_candidate: boolean;
  children: SpaceNode[];
}

export interface PackedBubble {
  id: string;
  name: string;
  path: string;
  bytes: number;
  share: number;
  x: number;
  y: number;
  radius: number;
  is_dir: boolean;
  is_protected: boolean;
  cloud_status: CloudStatus;
  offload_candidate: boolean;
  is_aggregate: boolean;
  child_count: number;
}

export interface SpaceScanReport {
  root_path: string;
  scanned_at: string;
  duration_ms: number;
  scanner_engine: string;
  volume: VolumeStatus;
  total_entries: number;
  dataless_files: number;
  deduplicated_hardlink_bytes: number;
  skipped_permission_errors: number;
  root: SpaceNode;
  bubbles: PackedBubble[];
}

export type RuleCategory =
  | "system_junk"
  | "dev_junk"
  | "agent_hygiene"
  | "local_models"
  | "trash_bins";

export interface SmartCareItem {
  id: string;
  rule_id: string;
  rule_name: string;
  label: string;
  category: RuleCategory;
  path: string;
  bytes: number;
  file_count: number;
  safety: "safe" | "review" | "confirm";
  auto_select: boolean;
  delete_mode: "trash" | "permanent";
  blocked_by_app: string | null;
  description: string;
}

export interface CategorySummary {
  category: RuleCategory;
  display_name: string;
  total_bytes: number;
  recommended_bytes: number;
  item_count: number;
  blocked_count: number;
}

export interface MaintenanceTask {
  id: string;
  name: string;
  status: string;
  detail: string;
  requires_privilege: boolean;
  safe_command: string;
}

export interface SmartCareReport {
  scanned_at: string;
  duration_ms: number;
  volume: VolumeStatus;
  total_reclaimable_bytes: number;
  recommended_bytes: number;
  item_count: number;
  categories: CategorySummary[];
  items: SmartCareItem[];
  maintenance: {
    local_snapshots_count: number;
    swap_summary: string | null;
    tasks: MaintenanceTask[];
  };
  rule_count: number;
}

export interface CleanupPlan {
  selection_version: string;
  created_at: string;
  expires_at: string;
  total_bytes: number;
  item_count: number;
  items: {
    id: string;
    rule_id: string;
    label: string;
    category: string;
    path: string;
    bytes: number;
    mode: "trash" | "permanent";
  }[];
}

export interface RestoreReceipt {
  restored: number;
  errors: string[];
  audit_error: string | null;
}

export interface ExecutionReceipt {
  undo_count: number;
  audit_error?: string | null;
  selection_version: string;
  executed_at: string;
  dry_run: boolean;
  reclaimed_bytes: number;
  succeeded_count: number;
  failed_count: number;
  results: {
    id: string;
    path: string;
    bytes: number;
    mode: "trash" | "permanent";
    ok: boolean;
    error: string | null;
  }[];
}

export interface OffloadReceipt {
  executed_at: string;
  source_path: string;
  profile_id: string;
  destination: string;
  dry_run: boolean;
  bytes: number;
  file_count: number;
  manifest_sha256: string | null;
  audit_error?: string | null;
  command_preview: string;
  verified: boolean;
  local_reclaimed: boolean;
}

export interface AuditEntry {
  timestamp: string;
  action: string;
  selection_version: string | null;
  bytes: number;
  item_count: number;
  detail: string;
}

export interface DashboardBootstrap {
  volume: VolumeStatus;
  integrations: EnvironmentIntegrations;
  protected_paths: string[];
  cached_space: SpaceScanReport | null;
  audit: AuditEntry[];
  config: {
    theme: string;
    paper_companion: boolean;
    offload_threshold_bytes: number;
  };
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function bootstrapState(): Promise<DashboardBootstrap> {
  if (!isTauriRuntime()) {
    return DEMO_BOOTSTRAP;
  }
  return invoke<DashboardBootstrap>("bootstrap_state");
}

const sampleRemoved = new Set<string>();
let samplePlan: CleanupPlan["items"] = [];
export async function runSmartCareScan(): Promise<SmartCareReport> {
  if (!isTauriRuntime()) {
    const items = DEMO_SMARTCARE.items.filter((i) => !sampleRemoved.has(i.id));
    const bytes = (rows: SmartCareItem[]) =>
      rows.reduce((n, i) => n + i.bytes, 0);
    const stats = (rows: SmartCareItem[]) => ({
      item_count: rows.length,
      recommended_bytes: bytes(
        rows.filter((i) => i.auto_select && !i.blocked_by_app),
      ),
    });
    return {
      ...DEMO_SMARTCARE,
      ...stats(items),
      items,
      total_reclaimable_bytes: bytes(items),
      categories: DEMO_SMARTCARE.categories.map((cat) => {
        const rows = items.filter((i) => i.category === cat.category);
        return { ...cat, ...stats(rows), total_bytes: bytes(rows) };
      }),
    };
  }
  return invoke<SmartCareReport>("run_smartcare_scan");
}

export async function runSpaceScan(path?: string): Promise<SpaceScanReport> {
  if (!isTauriRuntime()) {
    return DEMO_SPACE;
  }
  return invoke<SpaceScanReport>("run_space_scan", {
    path: path ?? null,
    maxDepth: 4,
  });
}

export async function packSpaceChildren(
  children: SpaceNode[],
): Promise<PackedBubble[]> {
  if (!isTauriRuntime()) {
    return packClientFallback(children);
  }
  return invoke<PackedBubble[]>("pack_space_children", { children });
}

export async function createCleanupPlan(
  itemIds: string[],
): Promise<CleanupPlan> {
  if (!isTauriRuntime()) {
    const items = DEMO_SMARTCARE.items
      .filter((i) => itemIds.includes(i.id))
      .map((i) => ({
        id: i.id,
        rule_id: i.rule_id,
        label: i.label,
        category: i.category,
        path: i.path,
        bytes: i.bytes,
        mode: i.delete_mode,
      }));
    samplePlan = items;
    return {
      selection_version: "kc_9f41c8a20b7e",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      total_bytes: items.reduce((sum, x) => sum + x.bytes, 0),
      item_count: items.length,
      items,
    };
  }
  return invoke<CleanupPlan>("create_cleanup_plan", { itemIds });
}

let lastSample: CleanupPlan["items"] = [];
export async function applyCleanupPlan(
  selectionVersion: string,
  dryRun: boolean,
  progress: (done: number, total: number) => void,
  recentVersion?: string,
): Promise<ExecutionReceipt> {
  if (!isTauriRuntime()) {
    const items = samplePlan.slice();
    if (!dryRun) {
      lastSample = items.filter((i) => i.mode === "trash");
      for (const [index, item] of items.entries()) {
        await new Promise((resolve) => window.setTimeout(resolve, 190));
        sampleRemoved.add(item.id);
        progress(index + 1, items.length);
      }
    }
    return {
      selection_version: selectionVersion,
      executed_at: new Date().toISOString(),
      dry_run: dryRun,
      undo_count: dryRun ? 0 : lastSample.length,
      reclaimed_bytes: items.reduce((n, i) => n + i.bytes, 0),
      succeeded_count: items.length,
      failed_count: 0,
      results: items.map((i) => ({ ...i, ok: true, error: null })),
    };
  }
  const onProgress = new Channel<[number, number]>();
  onProgress.onmessage = ([done, total]) => progress(done, total);
  return invoke<ExecutionReceipt>("apply_cleanup_plan", {
    selectionVersion,
    dryRun,
    recentVersion: recentVersion ?? null,
    onProgress,
  });
}

export async function reviewRecentCleanup(
  selectionVersion: string,
): Promise<CleanupPlan> {
  if (isTauriRuntime())
    return invoke("review_recent_cleanup", { selectionVersion });
  const items = lastSample.map((item, i) => ({
    ...item,
    rule_id: "macos.user_trash",
    path: "~/.Trash/" + (item.path.split("/").pop() || "Item " + (i + 1)),
    mode: "permanent" as const,
  }));
  samplePlan = items;
  return {
    selection_version: "kc_sample_recent",
    items,
    item_count: items.length,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 1800000).toISOString(),
    total_bytes: items.reduce((total, item) => total + item.bytes, 0),
  };
}

export async function undoCleanup(
  selectionVersion: string,
): Promise<RestoreReceipt> {
  if (isTauriRuntime()) return invoke("undo_cleanup", { selectionVersion });
  const restored = lastSample.length;
  for (const item of lastSample) sampleRemoved.delete(item.id);
  lastSample = [];
  return { restored, errors: [], audit_error: null };
}

export async function trashSpacePath(path: string): Promise<string> {
  if (!isTauriRuntime()) return "Sample only. No files moved.";
  return invoke<string>("trash_space_path", { path });
}

export async function chooseBackupSource(): Promise<string | null> {
  return invoke("choose_backup_source");
}

export async function runOffload(request: {
  source_path: string;
  profile_id: string;
  dry_run: boolean;
  reclaim_local: boolean;
}): Promise<OffloadReceipt> {
  if (!isTauriRuntime()) {
    return {
      executed_at: new Date().toISOString(),
      source_path: request.source_path,
      profile_id: request.profile_id,
      destination: `gdrive:kinda-clean-archive/20261215-${request.source_path.split("/").pop()}`,
      dry_run: request.dry_run,
      bytes: 3_900_000_000,
      file_count: 412,
      manifest_sha256: request.dry_run
        ? null
        : "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      command_preview: `rclone copy --checksum ${request.source_path} gdrive:kinda-clean-archive`,
      verified: false,
      local_reclaimed: false,
    };
  }
  return invoke<OffloadReceipt>("run_offload", { request });
}

export async function revealInFinder(path: string): Promise<void> {
  if (isTauriRuntime()) await invoke("reveal_in_finder", { path });
}

export async function quicklookPath(path: string): Promise<void> {
  if (isTauriRuntime()) await invoke("quicklook_path", { path });
}

export async function savePreferences(
  theme: string,
  paperCompanion: boolean,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("save_preferences", { theme, paperCompanion });
  }
}

export async function getAuditLog(): Promise<AuditEntry[]> {
  if (!isTauriRuntime()) return DEMO_BOOTSTRAP.audit;
  return invoke<AuditEntry[]>("get_audit_log");
}

function packClientFallback(nodes: SpaceNode[]): PackedBubble[] {
  const total = nodes.reduce((s, n) => s + n.physical_bytes, 0) || 1;
  const sorted = [...nodes]
    .sort((a, b) => b.physical_bytes - a.physical_bytes)
    .slice(0, 14);
  const golden = 2.39996323;
  return sorted.map((n, i) => {
    const share = n.physical_bytes / total;
    const r = Math.max(0.11, Math.min(0.46, Math.pow(share, 0.42) * 0.72));
    const angle = i * golden;
    const dist = i === 0 ? 0 : 0.35 + Math.sqrt(i) * 0.24;
    return {
      id: `b-${i}`,
      name: n.name,
      path: n.path,
      bytes: n.physical_bytes,
      share,
      x: Math.cos(angle) * dist * 0.75,
      y: Math.sin(angle) * dist * 0.68,
      radius: r,
      is_dir: n.is_dir,
      is_protected: n.is_protected,
      cloud_status: n.cloud_status,
      offload_candidate: n.offload_candidate,
      is_aggregate: false,
      child_count: n.children.length,
    };
  });
}

// Fictional data for the browser preview. Native scans use the Tauri bridge.
const DEMO_VOLUME: VolumeStatus = {
  mount_point: "/System/Volumes/Data",
  total_bytes: 500_000_000_000,
  used_bytes: 416_000_000_000,
  free_bytes: 84_000_000_000,
  available_bytes: 84_000_000_000,
  purgeable_bytes: 5_000_000_000,
  used_percent: 83.2,
  filesystem: "APFS",
};

const DEMO_SPACE: SpaceScanReport = {
  root_path: "/Users/alex",
  scanned_at: "2026-12-15T01:45:00Z",
  duration_ms: 840,
  scanner_engine: "macos-getattrlistbulk+rayon",
  volume: DEMO_VOLUME,
  total_entries: 640_000,
  dataless_files: 1_450,
  deduplicated_hardlink_bytes: 1_940_000_000,
  skipped_permission_errors: 4,
  root: {
    path: "/Users/alex",
    name: "alex",
    physical_bytes: 108_000_000_000,
    logical_bytes: 112_400_000_000,
    file_count: 520_000,
    dir_count: 120_000,
    is_dir: true,
    is_protected: true,
    cloud_status: "not_cloud",
    offload_candidate: false,
    children: [
      {
        path: "/Users/alex/Library",
        name: "Library",
        physical_bytes: 48_000_000_000,
        logical_bytes: 48_200_000_000,
        file_count: 148_200,
        dir_count: 24_100,
        is_dir: true,
        is_protected: true,
        cloud_status: "not_cloud",
        offload_candidate: false,
        children: [
          {
            path: "/Users/alex/Library/Group Containers",
            name: "Group Containers (Voice Memos 19 GB)",
            physical_bytes: 25_000_000_000,
            logical_bytes: 25_000_000_000,
            file_count: 12_400,
            dir_count: 890,
            is_dir: true,
            is_protected: true,
            cloud_status: "not_cloud",
            offload_candidate: false,
            children: [],
          },
          {
            path: "/Users/alex/Library/Application Support",
            name: "Application Support",
            physical_bytes: 17_000_000_000,
            logical_bytes: 17_100_000_000,
            file_count: 68_400,
            dir_count: 9_100,
            is_dir: true,
            is_protected: false,
            cloud_status: "not_cloud",
            offload_candidate: true,
            children: [],
          },
        ],
      },
      {
        path: "/Users/alex/Pictures",
        name: "Pictures",
        physical_bytes: 11_000_000_000,
        logical_bytes: 11_000_000_000,
        file_count: 18_920,
        dir_count: 640,
        is_dir: true,
        is_protected: true,
        cloud_status: "cloud_local",
        offload_candidate: false,
        children: [],
      },
      {
        path: "/Users/alex/Music",
        name: "Music (Logic)",
        physical_bytes: 11_000_000_000,
        logical_bytes: 11_000_000_000,
        file_count: 4_810,
        dir_count: 520,
        is_dir: true,
        is_protected: true,
        cloud_status: "not_cloud",
        offload_candidate: false,
        children: [],
      },
      {
        path: "/Users/alex/code",
        name: "code",
        physical_bytes: 6_700_000_000,
        logical_bytes: 6_850_000_000,
        file_count: 52_100,
        dir_count: 8_400,
        is_dir: true,
        is_protected: false,
        cloud_status: "not_cloud",
        offload_candidate: true,
        children: [
          {
            path: "/Users/alex/code/field-notes",
            name: "field-notes",
            physical_bytes: 3_900_000_000,
            logical_bytes: 3_900_000_000,
            file_count: 412,
            dir_count: 44,
            is_dir: true,
            is_protected: false,
            cloud_status: "not_cloud",
            offload_candidate: true,
            children: [],
          },
          {
            path: "/Users/alex/code/weekend-map",
            name: "weekend-map",
            physical_bytes: 659_000_000,
            logical_bytes: 659_000_000,
            file_count: 1_840,
            dir_count: 210,
            is_dir: true,
            is_protected: false,
            cloud_status: "not_cloud",
            offload_candidate: true,
            children: [],
          },
        ],
      },
      {
        path: "/Users/alex/.t3",
        name: ".t3",
        physical_bytes: 3_600_000_000,
        logical_bytes: 3_600_000_000,
        file_count: 14_200,
        dir_count: 1_240,
        is_dir: true,
        is_protected: false,
        cloud_status: "not_cloud",
        offload_candidate: true,
        children: [],
      },
      {
        path: "/Users/alex/.local",
        name: ".local",
        physical_bytes: 3_100_000_000,
        logical_bytes: 3_100_000_000,
        file_count: 19_400,
        dir_count: 2_600,
        is_dir: true,
        is_protected: false,
        cloud_status: "not_cloud",
        offload_candidate: true,
        children: [],
      },
      {
        path: "/Users/alex/Downloads",
        name: "Downloads",
        physical_bytes: 2_200_000_000,
        logical_bytes: 2_200_000_000,
        file_count: 184,
        dir_count: 12,
        is_dir: true,
        is_protected: false,
        cloud_status: "not_cloud",
        offload_candidate: true,
        children: [],
      },
      {
        path: "/Users/alex/.frontier",
        name: ".frontier",
        physical_bytes: 1_900_000_000,
        logical_bytes: 1_900_000_000,
        file_count: 9_800,
        dir_count: 720,
        is_dir: true,
        is_protected: false,
        cloud_status: "not_cloud",
        offload_candidate: false,
        children: [],
      },
      {
        path: "/Users/alex/.codex",
        name: ".codex",
        physical_bytes: 1_900_000_000,
        logical_bytes: 1_900_000_000,
        file_count: 6_200,
        dir_count: 480,
        is_dir: true,
        is_protected: false,
        cloud_status: "not_cloud",
        offload_candidate: false,
        children: [],
      },
    ],
  },
  bubbles: [
    {
      id: "b-0",
      name: "Library",
      path: "/Users/alex/Library",
      bytes: 48_000_000_000,
      share: 0.444,
      x: -0.22,
      y: 0.04,
      radius: 0.48,
      is_dir: true,
      is_protected: true,
      cloud_status: "not_cloud",
      offload_candidate: false,
      is_aggregate: false,
      child_count: 2,
    },
    {
      id: "b-1",
      name: "Pictures",
      path: "/Users/alex/Pictures",
      bytes: 11_000_000_000,
      share: 0.102,
      x: 0.56,
      y: -0.26,
      radius: 0.28,
      is_dir: true,
      is_protected: true,
      cloud_status: "cloud_local",
      offload_candidate: false,
      is_aggregate: false,
      child_count: 0,
    },
    {
      id: "b-2",
      name: "Music (Logic)",
      path: "/Users/alex/Music",
      bytes: 11_000_000_000,
      share: 0.102,
      x: 0.55,
      y: 0.36,
      radius: 0.28,
      is_dir: true,
      is_protected: true,
      cloud_status: "not_cloud",
      offload_candidate: false,
      is_aggregate: false,
      child_count: 0,
    },
    {
      id: "b-3",
      name: "code",
      path: "/Users/alex/code",
      bytes: 6_700_000_000,
      share: 0.062,
      x: -0.08,
      y: -0.71,
      radius: 0.23,
      is_dir: true,
      is_protected: false,
      cloud_status: "not_cloud",
      offload_candidate: true,
      is_aggregate: false,
      child_count: 2,
    },
    {
      id: "b-4",
      name: ".t3",
      path: "/Users/alex/.t3",
      bytes: 3_600_000_000,
      share: 0.033,
      x: -0.68,
      y: -0.52,
      radius: 0.19,
      is_dir: true,
      is_protected: false,
      cloud_status: "not_cloud",
      offload_candidate: true,
      is_aggregate: false,
      child_count: 0,
    },
    {
      id: "b-5",
      name: "Downloads",
      path: "/Users/alex/Downloads",
      bytes: 2_200_000_000,
      share: 0.02,
      x: -0.69,
      y: 0.54,
      radius: 0.16,
      is_dir: true,
      is_protected: false,
      cloud_status: "not_cloud",
      offload_candidate: true,
      is_aggregate: false,
      child_count: 0,
    },
    {
      id: "b-6",
      name: ".frontier",
      path: "/Users/alex/.frontier",
      bytes: 1_900_000_000,
      share: 0.018,
      x: -0.18,
      y: 0.72,
      radius: 0.15,
      is_dir: true,
      is_protected: false,
      cloud_status: "not_cloud",
      offload_candidate: false,
      is_aggregate: false,
      child_count: 0,
    },
  ],
};

const DEMO_SMARTCARE: SmartCareReport = {
  scanned_at: "2026-12-15T01:46:00Z",
  duration_ms: 412,
  volume: DEMO_VOLUME,
  total_reclaimable_bytes: 7_420_000_000,
  recommended_bytes: 5_180_000_000,
  item_count: 6,
  rule_count: 15,
  categories: [
    {
      category: "system_junk",
      display_name: "System Junk",
      total_bytes: 2_380_000_000,
      recommended_bytes: 2_380_000_000,
      item_count: 2,
      blocked_count: 0,
    },
    {
      category: "dev_junk",
      display_name: "Xcode & Dev Caches",
      total_bytes: 1_640_000_000,
      recommended_bytes: 1_640_000_000,
      item_count: 1,
      blocked_count: 0,
    },
    {
      category: "agent_hygiene",
      display_name: "Agent & Frontier Hygiene",
      total_bytes: 2_120_000_000,
      recommended_bytes: 1_160_000_000,
      item_count: 2,
      blocked_count: 1,
    },
    {
      category: "local_models",
      display_name: "Local AI Models",
      total_bytes: 0,
      recommended_bytes: 0,
      item_count: 0,
      blocked_count: 0,
    },
    {
      category: "trash_bins",
      display_name: "Trash Bins",
      total_bytes: 1_280_000_000,
      recommended_bytes: 0,
      item_count: 1,
      blocked_count: 0,
    },
  ],
  items: [
    {
      id: "macos.app_updaters:Loom_ShipIt",
      rule_id: "macos.app_updaters",
      rule_name: "Stale App Updaters",
      label: "Loom & Electron ShipIt installers",
      category: "system_junk",
      path: "/Users/alex/Library/Caches/com.loom.desktop.ShipIt",
      bytes: 1_320_000_000,
      file_count: 14,
      safety: "safe",
      auto_select: true,
      delete_mode: "trash",
      blocked_by_app: null,
      description: "Downloaded Sparkle and ShipIt installer bundles",
    },
    {
      id: "macos.adobe_media_cache:Media_Cache",
      rule_id: "macos.adobe_media_cache",
      rule_name: "Adobe Media Cache",
      label: "Premiere Media Cache Files",
      category: "system_junk",
      path: "/Users/alex/Library/Application Support/Adobe/Common/Media Cache Files",
      bytes: 1_060_000_000,
      file_count: 342,
      safety: "safe",
      auto_select: true,
      delete_mode: "trash",
      blocked_by_app: null,
      description: "Rebuilt automatically when projects reopen",
    },
    {
      id: "dev.package_caches:uv_npm_brew",
      rule_id: "dev.package_caches",
      rule_name: "Package Manager Caches",
      label: "uv, npm, bun & Homebrew downloads",
      category: "dev_junk",
      path: "/Users/alex/.cache/uv",
      bytes: 1_640_000_000,
      file_count: 8_420,
      safety: "safe",
      auto_select: true,
      delete_mode: "trash",
      blocked_by_app: null,
      description:
        "Download caches for npm, pnpm, bun, uv, pip, cargo, and Homebrew",
    },
    {
      id: "agent.browser_automation_caches:hyperframes",
      rule_id: "agent.browser_automation_caches",
      rule_name: "Headless Browser & Agent Profile Caches",
      label: "MCP Chrome & HyperFrames caches",
      category: "agent_hygiene",
      path: "/Users/alex/.cache/chrome-devtools-mcp/chrome-profile/Default/Cache",
      bytes: 1_160_000_000,
      file_count: 2_190,
      safety: "safe",
      auto_select: true,
      delete_mode: "trash",
      blocked_by_app: null,
      description:
        "Cached HTTP/GPU assets inside MCP Chrome and HyperFrames profiles",
    },
    {
      id: "agent.frontier_t3_caches:t3code",
      rule_id: "agent.frontier_t3_caches",
      rule_name: "Frontier & T3 Caches / Logs",
      label: "t3code-v2 GPUCache & rotated logs",
      category: "agent_hygiene",
      path: "/Users/alex/Library/Application Support/t3code-v2/Cache",
      bytes: 960_000_000,
      file_count: 1_480,
      safety: "safe",
      auto_select: false,
      delete_mode: "trash",
      blocked_by_app: "T3 Code",
      description: "Chromium GPU/code caches; skips while app is open",
    },
    {
      id: "macos.user_trash:Trash",
      rule_id: "macos.user_trash",
      rule_name: "User Trash",
      label: "~/.Trash",
      category: "trash_bins",
      path: "/Users/alex/.Trash",
      bytes: 1_280_000_000,
      file_count: 37,
      safety: "review",
      auto_select: false,
      delete_mode: "permanent",
      blocked_by_app: null,
      description: "Permanent deletion; cannot be undone",
    },
  ],
  maintenance: {
    local_snapshots_count: 0,
    swap_summary: "total = 4096.00M  used = 1824.00M  free = 2272.00M",
    tasks: [
      {
        id: "thin_snapshots",
        name: "Thin APFS Local Snapshots",
        status: "clear",
        detail: "0 local snapshots on /",
        requires_privilege: false,
        safe_command: "tmutil thinlocalsnapshots / 10000000000 4",
      },
      {
        id: "flush_dns",
        name: "Flush DNS Cache",
        status: "ready",
        detail: "Clears mDNSResponder cache",
        requires_privilege: true,
        safe_command: "dscacheutil -flushcache && killall -HUP mDNSResponder",
      },
      {
        id: "homebrew_cleanup",
        name: "Prune Homebrew Downloads",
        status: "ready",
        detail: "Removes stale formula tarballs and old versions",
        requires_privilege: false,
        safe_command: "brew cleanup --prune=all",
      },
    ],
  },
};

const DEMO_BOOTSTRAP: DashboardBootstrap = {
  volume: DEMO_VOLUME,
  integrations: {
    frontier_installed: true,
    frontier_cli_path: "/Users/alex/.local/bin/frontier",
    frontier_tunnel_active: true,
    rclone_path: "/opt/homebrew/bin/rclone",
    rclone_remotes: ["gdrive:"],
    obsidian_vault_path: "/Users/alex/second-brain",
    profiles: [
      {
        id: "rclone-gdrive",
        name: "rclone (gdrive)",
        transport: "rclone",
        destination: "gdrive:kinda-clean-archive",
        binary_override: "/opt/homebrew/bin/rclone",
        extra_args: ["--checksum"],
        detected: true,
      },
    ],
  },
  protected_paths: [
    "/Users/alex/Pictures",
    "/Users/alex/Music/Logic",
    "/Users/alex/second-brain",
    "/Users/alex/Library/Keychains",
    "/Users/alex/Library/Mobile Documents",
    "/Users/alex/Library/Group Containers",
  ],
  cached_space: DEMO_SPACE,
  audit: [
    {
      timestamp: "2026-12-15T01:40:00Z",
      action: "plan_created",
      selection_version: "kc_9f41c8a20b7e",
      bytes: 5_180_000_000,
      item_count: 4,
      detail: "Created verified plan (4 items)",
    },
  ],
  config: {
    theme: "blue-hour",
    paper_companion: true,
    offload_threshold_bytes: 500_000_000,
  },
};

export type Assistant = "t3" | "frontier" | "codex";
export async function availableAssistants(): Promise<Assistant[]> {
  return isTauriRuntime() ? invoke<Assistant[]>("available_assistants") : [];
}
export function chooseProjectFolder() {
  return invoke<string | null>("choose_project_folder");
}
export function askAssistant(
  client: Assistant,
  project: string,
  prompt: string,
): Promise<string> {
  if (!isTauriRuntime()) throw Error("Open the Mac app to use a CLI.");
  return invoke("ask_assistant", { client, project, prompt });
}

export interface ProcessReading {
  name: string;
  cpu: number;
  pid: number;
  memory: number;
}
export type RunningApp = ProcessReading & {
  launched: string;
  icon?: string | null;
};
export interface Health {
  apps: RunningApp[];
  cpu_percent: number | null;
  logical_cpus: number | null;
  memory_pressure: "normal" | "warning" | "critical" | null;
  processes: ProcessReading[];
  memory_bytes: number | null;
  swap_bytes: number | null;
  agents: string[];
  unreadable: number;
}
export interface LibraryItem {
  path: string;
  bytes: number;
  duplicate: number | null;
  days: number;
  installer: boolean;
}
export interface Inventory {
  files: LibraryItem[];
  skipped: number;
  partial: boolean;
  hashed: number;
}
export type Scope = "downloads" | "apps";
export async function showApplication({
  pid,
  launched,
}: RunningApp): Promise<void> {
  if (!isTauriRuntime()) throw Error("Switching apps is available on Mac.");
  return invoke("show_application", { pid, launched });
}

export async function healthSnapshot(): Promise<Health> {
  if (isTauriRuntime()) return invoke("health_snapshot");
  const processes = [
    ["Logic Pro", 83.2, 3120],
    ["T3 Code", 31.2, 1670],
    ["WindowServer", 18, 690],
    ["Safari", 13.5, 2030],
    ["Finder", 4.4, 212],
    ["Music", 3.5, 186],
  ].map(([name, cpu, mb], pid) => ({
    name: String(name),
    cpu: Number(cpu),
    memory: Number(mb) * 1e6,
    pid: pid + 101,
  }));
  return {
    cpu_percent: 24,
    memory_pressure: "normal",
    logical_cpus: 8,
    memory_bytes: 16 * 1024 ** 3,
    swap_bytes: 524_288_000,
    unreadable: 0,
    agents: [
      "~/Library/LaunchAgents/com.example.sync.plist",
      "/Library/LaunchAgents/com.example.update.plist",
    ],
    processes,
    apps: processes
      .filter((p) => !["Finder", "WindowServer"].includes(p.name))
      .map((p) => ({ ...p, launched: "sample" })),
  };
}
export async function inspectLibrary(scope: Scope): Promise<Inventory> {
  if (isTauriRuntime()) return invoke("inspect_library", { scope });
  const samples =
    scope === "apps"
      ? [
          ["Logic Pro.app", 2890, 83],
          ["Xcode.app", 8700, 42],
          ["T3 Code.app", 390, 2],
        ]
      : [
          ["Mix 04.wav", 721, 5],
          ["Mix 04 copy.wav", 721, 6],
          ["Stems.zip", 3280, 132],
          ["Studio.dmg", 108, 92],
        ];
  return {
    files: samples.map(([name, size, days], i) => ({
      path: (scope === "apps" ? "/Applications/" : "~/Downloads/") + name,
      bytes: Number(size) * 1e6,
      days: Number(days),
      installer: String(name).endsWith(".dmg"),
      duplicate: i < 2 && scope === "downloads" ? 1 : null,
    })),
    skipped: 0,
    partial: false,
    hashed: scope === "downloads" ? 1442000000 : 0,
  };
}
export async function openMacTool(tool: string) {
  if (!isTauriRuntime()) throw Error("Open the Mac app to use system tools.");
  await invoke("open_mac_tool", { tool });
}
