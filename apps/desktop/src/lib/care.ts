import type { SmartCareItem, SmartCareReport } from "./api";
import { formatBytes } from "./format";

type Kind = "rebuild" | "history" | "review";
type Guide = [title: string, impact: string, kind: Kind];
const guides = new Map<string, Guide>([
  [
    "macos.user_caches",
    [
      "App caches",
      "Apps save temporary copies here to load faster. Close the app first. It may need to download data again, especially if you use it offline.",
      "rebuild",
    ],
  ],
  [
    "macos.user_logs",
    [
      "App logs",
      "These record what happened in your apps. Keep them if you’re troubleshooting. Future logs won’t restore this history.",
      "history",
    ],
  ],
  [
    "macos.crash_reports",
    [
      "Crash reports",
      "Keep these if an app is crashing. They can help support diagnose the issue and can’t be recreated later.",
      "history",
    ],
  ],
  [
    "macos.app_updaters",
    [
      "Update downloads",
      "These are downloads used to update apps. Finish any updates first. You may need to download the installer again.",
      "rebuild",
    ],
  ],
  [
    "macos.adobe_media_cache",
    [
      "Adobe media cache",
      "Premiere and After Effects build previews and audio data here. Reopening a project may take longer while they rebuild.",
      "rebuild",
    ],
  ],
  [
    "dev.xcode_derived_data",
    [
      "Xcode builds",
      "Xcode creates these files while compiling and indexing. The next build may take longer. Keep any build products you still need.",
      "rebuild",
    ],
  ],
  [
    "dev.xcode_device_support",
    [
      "Device support",
      "Xcode uses these symbols to debug connected devices. Keep the versions you still test on.",
      "review",
    ],
  ],
  [
    "dev.xcode_simulator_caches",
    [
      "Simulator caches",
      "Simulators store runtime data here. The next launch may be slower while caches rebuild.",
      "rebuild",
    ],
  ],
  [
    "dev.package_caches",
    [
      "Package downloads",
      "Package managers reuse these downloads when you install dependencies. Keep them for offline work or if a package is no longer available.",
      "rebuild",
    ],
  ],
  [
    "agent.claude_ephemeral",
    [
      "Claude diagnostics",
      "These include debug logs and shell snapshots. Keep them until current sessions and troubleshooting are finished.",
      "history",
    ],
  ],
  [
    "agent.claude_cowork_vm",
    [
      "Claude Cowork disk",
      "Cowork uses this disk image for its virtual machine. Removing it may require setup again. Verify your backup before deciding.",
      "review",
    ],
  ],
  [
    "agent.codex_caches",
    [
      "Codex tools",
      "Codex caches runtimes and tools here. Finish active tasks first. Tools may need to download again on the next run.",
      "rebuild",
    ],
  ],
  [
    "agent.frontier_t3_caches",
    [
      "Frontier & T3 caches",
      "These files speed up the interface. The next launch may be slower. Project and thread databases are outside these cache folders.",
      "rebuild",
    ],
  ],
  [
    "agent.browser_automation_caches",
    [
      "Browser caches",
      "Browser agents store copies of web resources here. Finish active runs first. The next run may need to fetch them again.",
      "rebuild",
    ],
  ],
  [
    "ai.local_models",
    [
      "Local AI models",
      "These are the model files themselves. Keep models you run locally unless you have a backup or can download them again.",
      "review",
    ],
  ],
  [
    "macos.user_trash",
    [
      "Trash",
      "These files are already in Trash. Check them in Finder first. Emptying Trash permanently deletes them and can’t be undone.",
      "review",
    ],
  ],
]);
export function guide(item: SmartCareItem): Guide {
  if (
    item.rule_id === "agent.browser_automation_caches" &&
    item.path.includes("/opencode/log/")
  )
    return [
      "OpenCode logs",
      "Keep these logs if you need to troubleshoot earlier sessions.",
      "history",
    ];
  if (
    item.rule_id === "agent.frontier_t3_caches" &&
    /\/logs\//i.test(item.path)
  )
    return [
      "Frontier & T3 logs",
      "These help diagnose app problems. Keep them if you’re investigating a failed session.",
      "history",
    ];
  if (
    item.rule_id === "macos.user_caches" &&
    /\/Caches\/(pnpm|Homebrew)$/.test(item.path)
  )
    return guides.get("dev.package_caches")!;
  return (
    guides.get(item.rule_id) ?? [
      "Custom rule",
      "Check the rule and the full path before deciding. Smart Care can’t tell whether you’ll need this again.",
      "review",
    ]
  );
}
export function itemName(i: SmartCareItem) {
  const path = i.path;
  const app = path.includes("/t3code-v2/")
    ? "T3 Code"
    : path.includes("/Frontier/")
      ? "Frontier"
      : "";
  if (app && i.rule_id === "agent.frontier_t3_caches") {
    const cache = path.includes("/Code Cache/")
      ? "code cache"
      : path.includes("/GPUCache/")
        ? "graphics cache"
        : path.includes("/logs/")
          ? "log"
          : "web cache";
    return app + " · " + (i.label === "js" ? "JavaScript cache" : cache);
  }
  if (i.rule_id === "dev.package_caches") {
    const tool = [
      ["/.cargo/", "Cargo"],
      ["/.bun/", "Bun"],
      ["/.npm/", "npm"],
      ["/Homebrew/", "Homebrew"],
      ["/pnpm", "pnpm"],
      ["/.cache/pip", "pip"],
      ["/.cache/uv", "uv"],
    ].find(([fragment]) => path.includes(fragment));
    if (tool) return tool[1] + " downloads";
  }
  if (i.rule_id === "macos.user_trash") return "Items in Trash";
  if (i.rule_id === "macos.user_caches") return i.label + " cache";
  if (i.rule_id === "macos.user_logs") return i.label + " logs";
  return i.label;
}
export const sumBytes = (items: { bytes: number }[]) =>
  items.reduce((sum, i) => sum + i.bytes, 0);
export function groupFindings(items: SmartCareItem[]) {
  const groups = new Map<
    string,
    {
      title: string;
      impact: string;
      kind: Kind | "blocked";
      items: SmartCareItem[];
      bytes: number;
    }
  >();
  for (const i of items) {
    const [title, impact, type] = guide(i);
    const kind = i.blocked_by_app
      ? "blocked"
      : i.delete_mode === "permanent" || i.safety !== "safe" || !i.auto_select
        ? "review"
        : type;
    const id = kind + "-" + title;
    const group = groups.get(id) ?? {
      title,
      impact,
      kind,
      items: [],
      bytes: 0,
    };
    group.items.push(i);
    group.bytes += i.bytes;
    groups.set(id, group);
  }
  const rank = { rebuild: 0, history: 1, review: 2, blocked: 3 };
  return [...groups.values()].sort(
    (a, b) => rank[a.kind] - rank[b.kind] || b.bytes - a.bytes,
  );
}
export const kinds = {
  rebuild: "Can rebuild",
  history: "Keep for troubleshooting",
  review: "Check first",
  blocked: "App open",
};
// Only fixed guide names, counts, sizes and dispositions enter the outgoing scan summary.
// Labels, custom rule text, paths and process names can contain arbitrary private data.
export function advicePrompt(
  report: SmartCareReport,
  question: string,
  overview?: string,
) {
  const groups = groupFindings(report.items);
  return [
    "Give advice only. Use this summary alone. Do not use tools, inspect files, run commands or make changes. Answer in plain text, under 160 words.",
    "Explain the trade-offs for my Mac. Prioritize what to keep, what can be rebuilt and what could disrupt work. Moving files to Trash does not free space until emptied. Never recommend permanent deletion.",
    "Available space: " + formatBytes(report.volume.available_bytes) + ".",
    ...groups.map(
      (g) =>
        g.title +
        " · " +
        formatBytes(g.bytes) +
        " · " +
        g.items.length +
        " " +
        (g.items.length === 1 ? "item" : "items") +
        " · " +
        kinds[g.kind] +
        (g.items.some((i) => i.delete_mode === "permanent")
          ? " · permanent deletion"
          : ""),
    ),
    ...(overview
      ? [
          overview,
          "Protection covers settings only. Avoid assuming malware or recommending forced quits.",
        ]
      : []),
    "Question: " + question.trim(),
  ].join("\n");
}
