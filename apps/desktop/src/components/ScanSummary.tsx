import { useState } from "react";
import {
  ArrowRight,
  ChevronRight,
  LockKeyhole,
  MessageCircle,
  RefreshCw,
  ScrollText,
  FolderSearch,
} from "lucide-react";
import type { SmartCareReport, SmartCareItem } from "../lib/api";
import { groupFindings, kinds, sumBytes } from "../lib/care";
import { formatBytes, shortTime } from "../lib/format";

const icons = {
  rebuild: RefreshCw,
  history: ScrollText,
  blocked: LockKeyhole,
  review: FolderSearch,
};
export function ScanSummary({
  report,
  inspect,
  ask,
}: {
  report: SmartCareReport;
  inspect: (items?: SmartCareItem[]) => void;
  ask: () => void;
}) {
  const groups = groupFindings(report.items);
  const rebuild = groups
    .filter((g) => g.kind === "rebuild")
    .reduce((n, g) => n + g.bytes, 0);
  const available = report.volume.available_bytes;
  const locked = sumBytes(report.items.filter((i) => i.blocked_by_app));
  const total = sumBytes(report.items);
  const other = total - rebuild - locked;
  const [goal, setGoal] = useState("");
  const need = Number(goal) * 1e9 - available;
  const [showChecks, setShowChecks] = useState(false);
  return (
    <div className="care-summary scroll">
      <div className="care-brief">
        <span className="small">
          {shortTime(report.scanned_at)} · {report.rule_count} rules checked
        </span>
        {total ? (
          <>
            <h2>{formatBytes(rebuild || total)}</h2>
            <strong>{rebuild ? "in caches and downloads" : "to review"}</strong>
            <p>
              You have {formatBytes(available)} available.{" "}
              {rebuild
                ? rebuild < available * 0.05
                  ? "Clearing these would add less than 5% to your free space."
                  : "Review the largest caches first. Keep downloads you rely on offline."
                : "Check what you need for work or troubleshooting."}
            </p>
            <dl className="breakdown">
              {rebuild > 0 && (
                <div>
                  <dt>Can rebuild</dt>
                  <dd>{formatBytes(rebuild)}</dd>
                </div>
              )}
              {other > 0 && (
                <div>
                  <dt>Check first</dt>
                  <dd>{formatBytes(other)}</dd>
                </div>
              )}
              {locked > 0 && (
                <div>
                  <dt>Apps open</dt>
                  <dd>{formatBytes(locked)}</dd>
                </div>
              )}
              <div>
                <dt>Total found</dt>
                <dd>{formatBytes(total)}</dd>
              </div>
            </dl>
          </>
        ) : (
          <>
            <h2>All clear</h2>
            <p>No files matched. Nothing changed.</p>
          </>
        )}
        <button data-ask className="btn primary" onClick={ask}>
          <MessageCircle size={17} />
          Ask your agent
        </button>
        <button
          className="check-scope"
          aria-expanded={showChecks}
          onClick={() => setShowChecks(!showChecks)}
        >
          What did you check? <ChevronRight size={15} />
        </button>
        <details className="space-goal">
          <summary>Plan space for a project</summary>
          <label>
            Free space needed (GB)
            <input
              type="number"
              min="0"
              max="99999"
              placeholder="50"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          {Number(goal) > 0 && Number(goal) <= 99999 && (
            <p role="status">
              {need <= 0
                ? "You already have enough room."
                : need > rebuild
                  ? "Even after clearing all rebuildable files, you’d still need about " +
                    formatBytes(need - rebuild) +
                    ". Use Space Explorer to find large folders you could back up."
                  : "You need " +
                    formatBytes(need) +
                    " more. Review the largest caches, then check the space available after emptying Trash."}
            </p>
          )}
        </details>
        {showChecks && (
          <div className="scope">
            <p>
              Checks include caches, logs, developer tools, agent data, models
              and Trash.
            </p>
            <p>
              Excludes protected and unreadable folders, plus items under 64 KB.
            </p>
            <p>
              Sizes reflect disk usage. Verify your backups before deleting
              anything.
            </p>
          </div>
        )}
      </div>
      <div className="care-groups">
        <div className="line">
          <strong>Review by group</strong>
          <button className="push" onClick={() => inspect()}>
            View all items <ArrowRight size={15} />
          </button>
        </div>
        {groups.map((g) => {
          const Icon = icons[g.kind];
          return (
            <button
              key={g.kind + g.title}
              className={"care-group " + g.kind}
              onClick={() => inspect(g.items)}
            >
              <Icon size={19} />
              <span>
                <strong>{g.title}</strong>
                <small>
                  {g.items.some((i) => i.delete_mode === "permanent")
                    ? "Permanent deletion"
                    : g.kind === "rebuild"
                      ? ""
                      : kinds[g.kind]}
                </small>
                <span>
                  {g.kind === "blocked"
                    ? "Quit " +
                      [...new Set(g.items.map((i) => i.blocked_by_app))].join(
                        " and ",
                      ) +
                      " and rescan to review these files."
                    : g.impact}
                </span>
              </span>
              <strong>{formatBytes(g.bytes)}</strong>
              <ChevronRight size={16} />
            </button>
          );
        })}
        {!groups.length && (
          <p>
            You can still review scan details and maintenance information under
            All items.
          </p>
        )}
      </div>
    </div>
  );
}
