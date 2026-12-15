import { invoke } from "@tauri-apps/api/core";
import { groupFindings, sumBytes } from "./care";
import { formatBytes } from "./format";
import { roundedUse } from "./performance";
import {
  healthSnapshot,
  inspectLibrary,
  isTauriRuntime,
  runSmartCareScan,
  type Health,
  type Inventory,
  type SmartCareReport,
} from "./api";

export type Candidate = {
  pid: number;
  launched: string;
  name: string;
  cpu: number;
  memory: number;
};
type Activity = Health & { candidates: Candidate[]; time: string };
type Protection = {
  filevault: boolean | null;
  gatekeeper: boolean | null;
  integrity: boolean | null;
};
export type Checkup = {
  cleanup?: SmartCareReport | null;
  cleanupError?: string;
  protection?: Protection | null;
  activity?: Activity | null;
  apps?: Inventory | null;
  downloads?: Inventory | null;
};
export const checks = [
  "cleanup",
  "protection",
  "activity",
  "apps",
  "downloads",
] as const;
export type Check = (typeof checks)[number];
export const titles = {
  cleanup: "Cleanup",
  protection: "Protection",
  activity: "Performance",
  apps: "Applications",
  downloads: "Clutter",
};
export const settings = {
  filevault: "FileVault",
  gatekeeper: "Gatekeeper",
  integrity: "System Integrity Protection",
};
export function recommended(report?: SmartCareReport | null) {
  return groupFindings(report?.items ?? [])
    .filter((g) => g.kind === "rebuild")
    .flatMap((g) => g.items)
    .filter((i) => i.delete_mode === "trash");
}
export function finding(check: Check, r: Checkup) {
  if (r[check] === undefined) return "Checking…";
  if (!r[check]) return "Unavailable";
  switch (check) {
    case "cleanup": {
      const n = recommended(r.cleanup).length;
      return n
        ? n === 1
          ? "1 cache"
          : n + " caches"
        : r.cleanup!.items.length
          ? "Review manually"
          : "No matches";
    }
    case "protection": {
      const values = (Object.keys(settings) as (keyof Protection)[]).map(
        (k) => r.protection![k] ?? null,
      );
      const off = values.filter((v) => v === false).length;
      return off
        ? off + " off"
        : values.includes(null)
          ? "Check settings"
          : "3 settings on";
    }
    case "activity": {
      const sample = r.activity!;
      const cpu = roundedUse(sample);
      if (sample.memory_pressure === "critical") return "Very low memory";
      if (sample.memory_pressure === "warning") return "Low memory";
      if (cpu !== null && cpu >= 80) return "Processor busy";
      return cpu === null || !sample.memory_pressure
        ? "View activity"
        : "No issues found";
    }
    case "apps": {
      const inv = r.apps!;
      return (
        inv.files.length +
        (inv.files.length === 1 ? " app" : " apps") +
        (inv.skipped || inv.partial
          ? " · partial"
          : " · " + formatBytes(sumBytes(inv.files)))
      );
    }
    case "downloads": {
      const inv = r.downloads!;
      const matches = inv.files.filter((f) => f.duplicate !== null);
      const n = matches.length - new Set(matches.map((f) => f.duplicate)).size;
      return (
        (n
          ? n === 1
            ? "1 extra copy"
            : n + " extra copies"
          : inv.files.length
            ? inv.files.length + " to review"
            : "No matches") + (inv.partial || inv.skipped ? " · partial" : "")
      );
    }
  }
}
const sampleClosed = new Set<number>();
export async function scanAll(
  publish: (value: Checkup) => void,
  previous?: Checkup,
) {
  const native = isTauriRuntime();
  const result: Checkup = {};
  // A post-cleanup refresh must not re-read gigabytes of Downloads.
  if (previous) {
    result.apps = previous.apps;
    result.downloads = previous.downloads;
    result.protection = previous.protection;
  }
  publish({ ...result });
  async function run<K extends Check>(
    key: K,
    read: () => Promise<Checkup[K]>,
    delay: number,
  ) {
    if (result[key] !== undefined) return;
    try {
      if (!native)
        await new Promise((resolve) =>
          window.setTimeout(resolve, previous ? 180 : delay),
        );
      result[key] = await read();
    } catch (error) {
      if (key === "cleanup") result.cleanupError = String(error);
      Object.assign(result, { [key]: null });
    }
    publish({ ...result });
  }
  await Promise.all([
    run(
      "activity",
      async () => {
        if (native)
          return {
            ...(await invoke<Activity>("scan_activity")),
            time: new Date().toISOString(),
          };
        const h = await healthSnapshot();
        h.apps = h.apps.filter((p) => !sampleClosed.has(p.pid));
        return {
          ...h,
          time: new Date().toISOString(),
          candidates: h.processes
            .filter(
              (p) =>
                !sampleClosed.has(p.pid) &&
                ["Safari", "Logic Pro"].includes(p.name),
            )
            .map((p) => ({ ...p, launched: "sample" })),
        };
      },
      1280,
    ),
    run(
      "protection",
      async () =>
        native
          ? invoke<Protection>("protection_status")
          : { filevault: true, gatekeeper: true, integrity: true },
      900,
    ),
    run("cleanup", runSmartCareScan, 520),
    run("apps", () => inspectLibrary("apps"), 1700),
    run("downloads", () => inspectLibrary("downloads"), 2200),
  ]);
  return result;
}
export async function quit(app: Candidate) {
  if (isTauriRuntime())
    await invoke("request_quit", { pid: app.pid, launched: app.launched });
  else sampleClosed.add(app.pid);
}
export function aggregate(r: Checkup) {
  return checks
    .slice(1)
    .map((key) => titles[key] + " · " + finding(key, r))
    .join("\n");
}
