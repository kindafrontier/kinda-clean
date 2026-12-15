import { CareIcon } from "./CareArtwork";
import type { Checkup } from "../lib/checkup";
import { useState, useEffect, useRef } from "react";
import { ActivityOverview } from "./ActivityOverview";
import type { Sample } from "../lib/performance";
import {
  ChevronDown,
  ArrowUpRight,
  RefreshCw,
  FolderSearch,
  ShieldCheck,
  Folder,
  Eye,
} from "lucide-react";
import {
  healthSnapshot,
  Inventory,
  inspectLibrary,
  openMacTool,
  quicklookPath,
  revealInFinder,
  isTauriRuntime,
  Scope,
} from "../lib/api";
import { formatBytes, shortTime } from "../lib/format";
import { cue } from "../lib/sound";

const pages = ["Activity", "Startup", "Downloads", "Apps", "System"] as const;
const filters = ["Duplicates", "Large", "Old", "Installers"] as const;
const system = [
  [
    "login",
    "Login Items",
    "Review apps that launch at sign-in and background activity.",
  ],
  [
    "updates",
    "Software Update",
    "Check for macOS updates when you have time to restart.",
  ],
  ["store", "App Store", "Check for updates to apps from the App Store."],
  [
    "privacy",
    "Privacy & Security",
    "Review app permissions and access to files, camera and microphone.",
  ],
  [
    "storage",
    "Mac storage",
    "Manage installed applications and see system storage categories.",
  ],
];
type Page = (typeof pages)[number];
export type Jump = { page: Page; checkup: Checkup };
export function PerformanceView({
  active,
  backup,
  jump,
}: {
  active: boolean;
  jump?: Jump;
  backup: (path: string) => void;
}) {
  const [page, setPage] = useState<Page>("Activity");
  const [health, setHealth] = useState<Sample>();
  const [previous, setPrevious] = useState<Sample>();
  const [library, setLibrary] = useState<Partial<Record<Scope, Inventory>>>({});
  const sequence = useRef(0);
  const usedJump = useRef<Jump | undefined>(undefined);
  const opened = useRef(false);
  const [filter, setFilter] = useState<(typeof filters)[number]>("Duplicates");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(60);
  useEffect(() => {
    if (!jump || usedJump.current === jump) return;
    usedJump.current = jump;
    opened.current = true;
    sequence.current++;
    setBusy(false);
    const { activity, apps, downloads } = jump.checkup;
    setPage(jump.page);
    setPrevious(undefined);
    setError("");
    setLimit(60);
    setHealth(activity ?? undefined);
    setLibrary({ apps: apps ?? undefined, downloads: downloads ?? undefined });
    if (jump.page === "Downloads")
      setFilter(
        downloads?.files.some((f) => f.duplicate !== null)
          ? "Duplicates"
          : downloads?.files.some((f) => f.bytes >= 1e8)
            ? "Large"
            : downloads?.files.some((f) => f.installer)
              ? "Installers"
              : "Old",
      );
  }, [jump]);
  const scope =
    page === "Downloads" ? "downloads" : page === "Apps" ? "apps" : null;
  const files = scope ? library[scope] : undefined;
  const rows =
    files?.files.filter(
      (f) =>
        page === "Apps" ||
        (filter === "Duplicates"
          ? f.duplicate !== null
          : filter === "Large"
            ? f.bytes >= 100e6
            : filter === "Old"
              ? f.days >= 90
              : f.installer),
    ) ?? [];
  if (filter === "Duplicates" && page === "Downloads")
    rows.sort((a, b) => (a.duplicate ?? 0) - (b.duplicate ?? 0));
  async function action(work: () => Promise<void>) {
    setError("");
    try {
      await work();
    } catch (e) {
      setError(String(e));
    }
  }
  async function read(quiet = false) {
    if (busy) return;
    const id = ++sequence.current;
    setBusy(true);
    setError("");
    if (!quiet) cue("start");
    try {
      if (scope) {
        const result = await inspectLibrary(scope);
        if (sequence.current !== id) return;
        setLibrary({ ...library, [scope]: result });
        setLimit(60);
      } else {
        const result = await healthSnapshot();
        if (sequence.current !== id) return;
        setPrevious(health);
        setHealth({ ...result, time: new Date().toISOString() });
      }
      if (!quiet) cue("done");
    } catch (e) {
      if (id === sequence.current)
        setError(
          scope
            ? String(e)
            : "Couldn’t check your Mac. Try again." +
                (health ? " The last reading is still shown." : ""),
        );
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  // One check when opened. A jump from Smart Care already has a reading.
  useEffect(() => {
    if (!active || (page !== "Activity" && page !== "Startup")) {
      opened.current = false;
      return;
    }
    if (opened.current || busy) return;
    opened.current = true;
    if (!health || Date.now() - Date.parse(health.time) > 30_000)
      void read(true);
  }, [active, page, busy, health]);
  const hasData = scope ? !!files : !!health;
  const labels = scope
    ? scope === "downloads"
      ? "Check Downloads"
      : "Measure apps"
    : "Check again";
  const introduction =
    page === "Startup"
      ? [
          "What starts with your Mac?",
          "Check background services and review changes in Login Items.",
        ]
      : scope === "downloads"
        ? [
            "Find repeat downloads.",
            "Compare same-size downloads of 1 MB or more. Reads up to 8 GB locally.",
          ]
        : scope === "apps"
          ? [
              "How much space do your apps use?",
              "Measure apps in both Applications folders, excluding separate caches and documents.",
            ]
          : [
              "How’s your Mac doing?",
              "Check your processor and memory without closing anything.",
            ];
  return (
    <>
      <div className="performance-bar">
        <div className="filters" role="group" aria-label="Performance">
          {pages.map((p) => (
            <button
              key={p}
              disabled={busy}
              aria-pressed={p === page}
              onClick={() => {
                setError("");
                setPage(p);
                setLimit(60);
              }}
            >
              {p === "Activity"
                ? "Overview"
                : p === "Apps"
                  ? "App sizes"
                  : p === "System"
                    ? "Mac settings"
                    : p}
            </button>
          ))}
        </div>
        {hasData && page !== "System" && (
          <div className="line">
            {!scope && health && (
              <time dateTime={health.time}>
                Checked {shortTime(health.time)}
              </time>
            )}
            <button className="btn" disabled={busy} onClick={() => read()}>
              <RefreshCw className={busy ? "spin" : ""} size={15} />
              {busy ? "Checking…" : scope ? "Rescan" : "Check again"}
            </button>
          </div>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="scroll" key={page}>
        {page === "System" ? (
          <>
            <p className="explain">
              Open Apple’s controls to review and make changes.
            </p>
            {system.map(([id, title, body]) => (
              <button
                className="system-link"
                key={id}
                onClick={() => action(() => openMacTool(id))}
              >
                <ShieldCheck size={18} />
                <span>
                  <strong>{title}</strong>
                  <small>{body}</small>
                </span>
                <ArrowUpRight size={16} className="push" />
              </button>
            ))}
          </>
        ) : !hasData && !scope && (busy || !error) ? (
          <div className="checking-mac" role="status">
            Checking your Mac…
          </div>
        ) : !hasData ? (
          <div className="invitation">
            <CareIcon
              name={page === "Startup" ? "apps" : (scope ?? "activity")}
            />
            <h2>{introduction[0]}</h2>
            <p>{introduction[1]}</p>
            <button
              className="care-primary"
              disabled={busy}
              onClick={() => read()}
            >
              {busy ? "Checking…" : labels}
            </button>
          </div>
        ) : page === "Activity" && health ? (
          <ActivityOverview
            sample={health}
            previous={previous}
            action={action}
          />
        ) : page === "Startup" && health ? (
          <>
            <div className="line explain">
              <div>
                <h2>Slow to start?</h2>
                <p>
                  Open Login Items to turn off apps you don’t need at sign-in.
                </p>
              </div>
              <button
                className="btn push"
                onClick={() => action(() => openMacTool("login"))}
              >
                Login Items <ArrowUpRight size={15} />
              </button>
            </div>
            <details className="health-more">
              <summary>
                <ChevronDown size={15} /> Background services (
                {health.agents.length})
              </summary>
              <p>
                These files tell macOS how to start services. A service may be
                idle.
                {health.unreadable > 0 && " Some locations couldn’t be read."}
              </p>
              {health.agents.slice(0, limit).map((path) => (
                <button
                  className="system-link"
                  key={path}
                  onClick={() => action(() => revealInFinder(path))}
                >
                  <Folder size={16} />
                  <span>{path}</span>
                  <span className="push">Finder</span>
                </button>
              ))}
              {health.agents.length > limit && (
                <button className="btn" onClick={() => setLimit(limit + 60)}>
                  Show more
                </button>
              )}
            </details>
          </>
        ) : (
          files && (
            <>
              {scope === "downloads" ? (
                <>
                  <div className="filters subfilters">
                    {filters.map((f) => (
                      <button
                        key={f}
                        aria-pressed={filter === f}
                        onClick={() => {
                          setFilter(f);
                          setLimit(60);
                        }}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <p>
                    {filter === "Duplicates"
                      ? "These files have matching contents. Preview them to decide which copy to keep."
                      : filter === "Large"
                        ? "Files of at least 100 MB."
                        : filter === "Old"
                          ? "Last modified 90+ days ago. These files may still be in use."
                          : "Downloaded disk images and installer packages."}
                  </p>
                </>
              ) : (
                <div className="line explain">
                  <p>Bundle sizes on disk. Review removal in macOS Storage.</p>
                  <button
                    className="btn push"
                    onClick={() => action(() => openMacTool("storage"))}
                  >
                    Manage apps <ArrowUpRight size={15} />
                  </button>
                </div>
              )}
              {(files.partial || files.skipped > 0) && (
                <p role="status">
                  Partial results. {files.partial && "Scan limit reached."}{" "}
                  {files.skipped} read errors.
                </p>
              )}
              {!rows.length && (
                <p className="empty">No matches in the files checked.</p>
              )}
              {rows.slice(0, limit).map((item, index) => (
                <div key={item.path}>
                  {scope === "downloads" &&
                    filter === "Duplicates" &&
                    item.duplicate !== rows[index - 1]?.duplicate && (
                      <h3 className="copy-group">
                        {item.path.split("/").pop()} and matching copies
                      </h3>
                    )}
                  <div className="line library-file">
                    <FolderSearch size={17} />
                    <span className="name">
                      <strong>{item.path.split("/").pop()}</strong>
                      <small title={item.path}>{item.path}</small>
                    </span>
                    {scope === "downloads" && filter === "Old" && (
                      <small>Modified {item.days} days ago</small>
                    )}
                    <strong>{formatBytes(item.bytes)}</strong>
                    <button
                      className="btn"
                      disabled={!isTauriRuntime()}
                      onClick={() => action(() => revealInFinder(item.path))}
                    >
                      Finder
                    </button>
                    {scope === "downloads" && (
                      <>
                        <button
                          className="btn"
                          disabled={!isTauriRuntime()}
                          aria-label={"Quick Look " + item.path}
                          onClick={() => action(() => quicklookPath(item.path))}
                        >
                          <Eye size={16} />
                        </button>
                        <button
                          className="btn"
                          onClick={() => backup(item.path)}
                        >
                          Back up
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {rows.length > limit && (
                <button className="btn" onClick={() => setLimit(limit + 60)}>
                  Show more
                </button>
              )}
            </>
          )
        )}
      </div>
    </>
  );
}
