import { groupFindings, sumBytes } from "./care";
import { recommended } from "./checkup";
import { formatBytes } from "./format";
import type { SmartCareItem, SmartCareReport } from "./api";

export type AdviceScope =
  | { from: "Results" | "Agents" | "Scan summary" }
  | { from: "Files"; group?: SmartCareItem[]; selected: SmartCareItem[] }
  | { from: "Review"; selected: SmartCareItem[]; quits: number };

type Group = ReturnType<typeof groupFindings>[number];

function startingPoint(first: Group) {
  const amount = formatBytes(first.bytes);
  switch (first.title) {
    case "Update downloads":
      return (
        "Once updates finish, you can remove " +
        amount +
        " of downloaded installers."
      );
    case "Package downloads":
      return (
        "Keep the " + amount + " of package downloads if you’ll work offline."
      );
    case "Adobe media cache":
      return (
        "Adobe’s " +
        amount +
        " of previews may take time to rebuild. Finish any active projects first."
      );
    case "Browser caches":
      return (
        "Wait for browser tasks to finish before clearing " +
        amount +
        " of cached data."
      );
    case "App caches":
      return "Close the apps first. They may need to download some files again.";
    default:
      return first.impact;
  }
}

// This explanation is immediate, local and independent of the CLI. It follows
// the exact same eligibility rules as the review, including open apps.
export function scanNotes(report: SmartCareReport, scope: AdviceScope) {
  const reviewing =
    scope.from === "Review" ||
    (scope.from === "Files" && scope.selected.length > 0);
  const group = scope.from === "Files" ? scope.group : undefined;
  const focused = group && groupFindings(group)[0];
  const items = reviewing ? scope.selected : recommended(report);
  const groups = groupFindings(items);
  const total = sumBytes(items);
  const primary =
    groups.find((g) => g.title === "Update downloads") ?? groups[0];
  const all = groupFindings(report.items);
  const history = all.filter((g) => g.kind === "history");
  const blocked = all.filter((g) => g.kind === "blocked");
  const models = all.find(
    (g) => g.title === "Local AI models" && g.kind !== "blocked",
  );
  const packages = all.find(
    (g) => g.title === "Package downloads" && g.kind !== "blocked",
  );
  const keep = [
    models &&
      "Keep your " +
        formatBytes(models.bytes) +
        " of local models unless you can download them again.",
    !!history.length &&
      "Keep " +
        formatBytes(sumBytes(history)) +
        " of logs or reports if you’re troubleshooting.",
    packages &&
      "Keep " +
        formatBytes(packages.bytes) +
        " of package downloads for offline work.",
    !!blocked.length &&
      "Smart Care left out " +
        formatBytes(sumBytes(blocked)) +
        " used by open apps.",
  ]
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
  const permanent = items.some((item) => item.delete_mode === "permanent");
  const appCount = scope.from === "Review" ? scope.quits : 0;
  let clean: string;
  if (reviewing && permanent) {
    clean =
      "Your selection includes files marked for permanent deletion. Review them separately. You won’t be able to undo that step.";
  } else if (focused) {
    clean =
      formatBytes(focused.bytes) +
      " in this group. " +
      (focused.kind === "blocked"
        ? "An app is using these files. Quit it and scan again to review them."
        : focused.impact);
  } else if (appCount > 0) {
    clean =
      (total
        ? "You selected " + formatBytes(total) + " and "
        : "No files selected. You chose ") +
      appCount +
      (appCount === 1 ? " app" : " apps") +
      " to quit. Save your work first.";
  } else if (primary) {
    const other = groups.find((g) => g.kind !== "rebuild");
    clean = other
      ? "You selected " + formatBytes(total) + ". " + other.impact
      : (reviewing ? "You selected " : "Smart Care found ") +
        formatBytes(total) +
        " of caches and downloads. " +
        startingPoint(primary);
  } else if (reviewing) {
    clean = "No files selected. Choose the files or apps you want to review.";
  } else {
    clean = report.items.length
      ? "Nothing qualifies for automatic selection. You can check individual items in Advanced."
      : "The scan found no cleanup suggestions. Space Explorer can show which folders take up the most space.";
  }
  const space =
    "You have " +
    formatBytes(report.volume.available_bytes) +
    " free. " +
    (total
      ? (reviewing ? "Your selection totals " : "Smart Care suggests ") +
        formatBytes(total) +
        ". Files in Trash still use space until you remove them permanently."
      : reviewing
        ? "You haven’t selected any files."
        : "Smart Care found no rebuildable caches to clear.");
  return [
    {
      lead:
        focused && !permanent
          ? "What’s in"
          : reviewing
            ? "What did I"
            : "What can I",
      accent:
        focused && !permanent
          ? "this group?"
          : reviewing
            ? "select?"
            : "clean?",
      text: clean,
    },
    {
      lead: "What should I",
      accent: "keep?",
      text:
        keep ||
        "Keep downloads you’ll need offline and anything used by a project in progress. Review individual files before you clean up.",
    },
    { lead: "How much", accent: "space?", text: space },
  ];
}

// Only allowlisted guide titles, counts and byte totals describe the focus.
// Never include the actual paths, file labels, process names or project ID.
export function scopeSummary(scope: AdviceScope) {
  const lines: string[] = [];
  if (scope.from === "Files" && scope.group?.length) {
    const group = groupFindings(scope.group)[0];
    lines.push(
      "Focus on " + group.title + " (" + formatBytes(group.bytes) + ").",
    );
  }
  if ("selected" in scope) {
    lines.push(
      "Current selection: " + formatBytes(sumBytes(scope.selected)) + ".",
    );
    if (scope.from === "Review")
      lines.push("Apps selected to quit: " + scope.quits + ".");
    for (const group of groupFindings(scope.selected)) {
      const permanent = group.items.some(
        (item) => item.delete_mode === "permanent",
      );
      lines.push(
        group.title +
          " · " +
          group.items.length +
          " selected · " +
          formatBytes(group.bytes) +
          (permanent ? " · includes permanent deletion" : " · Trash"),
      );
    }
  }
  return lines.join("\n");
}
