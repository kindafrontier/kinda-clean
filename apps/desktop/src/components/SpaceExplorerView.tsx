import { useEffect, useMemo, useState, useRef } from "react";
import {
  ChevronRight,
  Cloud,
  Eye,
  File,
  Folder,
  FolderOpen,
  Home,
  List,
  LockKeyhole,
  RefreshCw,
  Search,
  X,
  ChartPie,
} from "lucide-react";
import {
  quicklookPath,
  revealInFinder,
  SpaceNode,
  SpaceScanReport,
  trashSpacePath,
} from "../lib/api";
import { formatBytes, formatPercent, shortTime } from "../lib/format";
import { Dialog } from "./Dialog";

import { DiskChart, segmentColor } from "./DiskChart";
type Level = { node: SpaceNode; selected?: SpaceNode };
interface Props {
  backupBusy: boolean;
  report: SpaceScanReport | null;
  scanning: boolean;
  scanError: string;
  onRescan: (path?: string, silent?: boolean) => Promise<void>;
  onMove: () => void;
  onSendToOffload: (path: string) => void;
}
export function SpaceExplorerView({
  backupBusy,
  report,
  scanning,
  scanError,
  onRescan,
  onMove,
  onSendToOffload,
}: Props) {
  const [details, setDetails] = useState(false);
  const [limit, setLimit] = useState(100);
  const [list, setList] = useState(false);
  const [filter, setFilter] = useState("");
  const [searching, setSearching] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  function showSearch(on: boolean) {
    setSearching(on);
    if (!on) {
      setFilter("");
      if (searching) filterButton.current?.focus();
    } else search.current?.focus();
  }
  useEffect(() => {
    function find(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "f" &&
        filterButton.current?.offsetWidth &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        showSearch(true);
      }
    }
    document.addEventListener("keydown", find);
    return () => document.removeEventListener("keydown", find);
  }, []);
  useEffect(() => {
    if (searching) search.current?.focus();
  }, [searching]);
  const [stack, setStack] = useState<Level[]>([]);
  const [busy, setBusy] = useState(false);
  const [trash, setTrash] = useState<SpaceNode | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!report) {
      setStack([]);
      return;
    }
    const root = report.root;
    setStack((prev) => {
      // Keep the trail but never navigate back into pre-rescan file data.
      const ancestors = prev.filter(({ node }) =>
        root.path.startsWith(node.path.replace(/\/$/, "") + "/"),
      );
      const previous = prev.find(
        ({ node }) => node.path === root.path,
      )?.selected;
      const selected =
        root.children.find((n) => n.path === previous?.path) ??
        root.children[0];
      return [
        ...ancestors.map(({ node }) => ({ node: { ...node, children: [] } })),
        { node: root, selected },
      ];
    });
  }, [report]);
  const level = stack.at(-1);
  const current = level?.node;
  useEffect(() => {
    setFilter("");
    setSearching(false);
  }, [current]);
  const query = filter.trim().toLocaleLowerCase();
  const children = useMemo(() => {
    const entries = current?.children ?? [];
    return query
      ? entries.filter((n) => n.name.toLocaleLowerCase().includes(query))
      : entries;
  }, [current, query]);
  const selected =
    query && (!level?.selected || !children.includes(level.selected))
      ? children[0]
      : level?.selected;
  useEffect(() => setLimit(100), [current, query]);
  const locked = busy || scanning || backupBusy;
  function select(node: SpaceNode) {
    if (level) setStack([...stack.slice(0, -1), { ...level, selected: node }]);
  }
  async function perform(work: () => Promise<unknown>) {
    setError("");
    setStatus("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function open(node: SpaceNode) {
    if (!node.is_dir || locked || node.cloud_status === "cloud_evicted") return;
    if (!node.children.length) {
      void onRescan(node.path, true);
      return;
    }
    setStack([...stack, { node, selected: node.children[0] }]);
  }
  return (
    <>
      <header>
        <h1>Space Explorer</h1>
        <button
          className="btn"
          disabled={locked}
          onClick={() => {
            setError("");
            setStatus("");
            void onRescan(current?.path);
          }}
        >
          <RefreshCw size={15} className={scanning ? "spin" : ""} />
          {scanning ? "Scanning…" : current ? "Rescan" : "Scan home"}
        </button>
      </header>
      {scanError && <div role="alert">{scanError}</div>}
      {error && <div role="alert">{error}</div>}
      {status && (
        <div role="status" className="notice">
          {status}
        </div>
      )}
      {!report || !current || !level ? (
        <p className="empty" role="status">
          {scanning ? "Measuring your home folder…" : "No folder scan yet."}
        </p>
      ) : (
        <>
          <div className="line toolbar">
            <button
              aria-label="Scan home folder"
              aria-describedby="tip-home"
              disabled={locked}
              onClick={() => void onRescan()}
            >
              <Home size={17} />
              <span className="tooltip" role="tooltip" id="tip-home">
                Scan home folder
              </span>
            </button>
            <div className="crumbs">
              {stack.map(({ node }, i) => (
                <span key={node.path}>
                  <ChevronRight size={13} />
                  <button
                    title={node.path}
                    disabled={locked}
                    onClick={() =>
                      node.children.length || node === current
                        ? setStack(stack.slice(0, i + 1))
                        : void onRescan(node.path, true)
                    }
                  >
                    {node.name}
                  </button>
                </span>
              ))}
            </div>
            <strong className="push" title="Folder total">
              <span className="folder-total">Folder total </span>
              {formatBytes(current.physical_bytes)}
            </strong>
            <button
              aria-label="Find in folder"
              aria-describedby="tip-find"
              aria-pressed={searching}
              ref={filterButton}
              onClick={() => showSearch(!searching)}
            >
              <Search size={16} />
              <span id="tip-find" role="tooltip" className="tooltip">
                Find in folder
              </span>
            </button>
            <div className="switch">
              <button
                aria-describedby="tip-map"
                aria-label="Disk chart"
                aria-pressed={!list && !searching}
                onClick={() => {
                  showSearch(false);
                  setList(false);
                }}
              >
                <ChartPie size={16} />
                <span className="tooltip" role="tooltip" id="tip-map">
                  Disk chart
                </span>
              </button>
              <button
                aria-describedby="tip-list"
                aria-label="List view"
                aria-pressed={list || searching}
                onClick={() => {
                  showSearch(false);
                  setList(true);
                }}
              >
                <List size={16} />
                <span className="tooltip" role="tooltip" id="tip-list">
                  List view
                </span>
              </button>
            </div>
          </div>
          {searching && (
            <div className="line filter-bar">
              <input
                ref={search}
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                aria-label="Filter this folder"
                placeholder="Filter this folder"
                onKeyDown={(e) => {
                  if (e.key === "Escape") showSearch(false);
                }}
              />
              <span className="small" role="status">
                {children.length} {children.length === 1 ? "item" : "items"}
              </span>
              <button
                aria-label="Close search"
                aria-describedby="tip-close-search"
                onClick={() => showSearch(false)}
              >
                <X size={16} />
                <span id="tip-close-search" role="tooltip" className="tooltip">
                  Close search
                </span>
              </button>
            </div>
          )}
          <div
            className={
              "explore scroll" +
              (!list && !searching && current.children.length ? " chart" : "")
            }
          >
            {!list && !searching && current.children.length > 0 && (
              <DiskChart
                key={current.path}
                folder={current}
                selected={selected}
                locked={locked}
                select={select}
                open={open}
              />
            )}
            <div key={current.path} className="map">
              {!children.length ? (
                <p className="empty">
                  {query
                    ? "No matches in this folder."
                    : "No items found in this folder."}
                </p>
              ) : (
                <>
                  {" "}
                  {children.slice(0, limit).map((n, i) => (
                    <button
                      key={n.path}
                      className="file line"
                      title={n.path}
                      aria-description={
                        !list && !searching
                          ? (current.physical_bytes && n.physical_bytes
                              ? formatPercent(
                                  n.physical_bytes / current.physical_bytes,
                                )
                              : "0%") + " of folder"
                          : undefined
                      }
                      aria-pressed={selected === n}
                      disabled={locked}
                      onClick={() => select(n)}
                      onDoubleClick={() => open(n)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                          const next =
                            e.key === "ArrowDown"
                              ? e.currentTarget.nextElementSibling
                              : e.currentTarget.previousElementSibling;
                          if (next instanceof HTMLButtonElement) {
                            e.preventDefault();
                            next.focus();
                            if (next.classList.contains("file")) next.click();
                          }
                        } else if (
                          e.key === "Enter" &&
                          selected === n &&
                          n.is_dir
                        ) {
                          e.preventDefault();
                          open(n);
                        }
                      }}
                    >
                      {!list && !searching ? (
                        <i
                          aria-hidden="true"
                          style={{ background: segmentColor(i) }}
                        />
                      ) : n.is_dir ? (
                        <Folder size={16} />
                      ) : (
                        <File size={16} />
                      )}
                      <span>{n.name}</span>
                      {n.is_protected && (
                        <LockKeyhole size={14} aria-label="Protected" />
                      )}
                      {n.cloud_status !== "not_cloud" && (
                        <Cloud size={14} aria-label="iCloud" />
                      )}
                      {(list || searching) && (
                        <small className="push">
                          {current.physical_bytes
                            ? formatPercent(
                                n.physical_bytes / current.physical_bytes,
                              )
                            : "0%"}
                        </small>
                      )}
                      <strong className={list || searching ? "" : "push"}>
                        {formatBytes(n.physical_bytes)}
                      </strong>
                    </button>
                  ))}{" "}
                  {children.length > limit && (
                    <button
                      className="btn"
                      onClick={() => setLimit(limit + 100)}
                    >
                      Show more
                    </button>
                  )}
                </>
              )}
            </div>
            {selected && (
              <aside className="inspect" key={selected.path}>
                <div className="line inspect-heading">
                  {selected.is_dir ? <Folder size={26} /> : <File size={26} />}{" "}
                  {selected.is_protected && (
                    <span className="line push">
                      <LockKeyhole size={13} />
                      Protected
                    </span>
                  )}
                </div>
                <h2>{selected.name}</h2>
                <p>{selected.path}</p>
                <dl>
                  {[
                    ["On disk", formatBytes(selected.physical_bytes)],
                    ["Logical size", formatBytes(selected.logical_bytes)],
                    ["Files", selected.file_count.toLocaleString()],
                    ["Folders", selected.dir_count.toLocaleString()],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
                {selected.cloud_status !== "not_cloud" && (
                  <p>
                    {selected.cloud_status === "cloud_local"
                      ? selected.is_protected
                        ? "Synced with iCloud"
                        : "Deleting this iCloud item removes it from all synced devices."
                      : "Stored in iCloud only"}
                  </p>
                )}
                {selected.is_dir &&
                  selected.cloud_status !== "cloud_evicted" && (
                    <button
                      className="btn"
                      disabled={locked}
                      onClick={() => open(selected)}
                    >
                      <FolderOpen size={15} />
                      Open folder
                    </button>
                  )}
                <div className="line">
                  <button
                    className="btn"
                    disabled={locked}
                    onClick={() =>
                      void perform(() => revealInFinder(selected.path))
                    }
                  >
                    Finder
                  </button>
                  <button
                    className="btn"
                    disabled={locked}
                    onClick={() =>
                      void perform(() => quicklookPath(selected.path))
                    }
                  >
                    <Eye size={15} />
                    Quick Look
                  </button>
                </div>
                {!selected.is_protected &&
                  selected.cloud_status !== "cloud_evicted" && (
                    <>
                      <button
                        className="btn primary"
                        disabled={locked}
                        onClick={() => onSendToOffload(selected.path)}
                      >
                        Back up
                      </button>
                      <button
                        className="danger"
                        disabled={locked || !!scanError}
                        onClick={() => setTrash(selected)}
                      >
                        Move to Trash
                      </button>
                    </>
                  )}
              </aside>
            )}
          </div>
          <div className="stats">
            <button onClick={() => setDetails(true)}>
              Scan details · {shortTime(report.scanned_at)}{" "}
              <ChevronRight size={14} />
            </button>
          </div>
          {details && (
            <Dialog
              title="Scan details"
              busy={false}
              cancel={() => setDetails(false)}
            >
              <p>
                {current.file_count.toLocaleString()} files ·{" "}
                {report.dataless_files.toLocaleString()} iCloud placeholders ·{" "}
                {formatBytes(report.deduplicated_hardlink_bytes)} in duplicate
                links · {report.skipped_permission_errors} permission errors
              </p>
              <code>
                {report.scanner_engine} · {report.duration_ms} ms
              </code>
              <button className="btn" onClick={() => setDetails(false)}>
                Done
              </button>
            </Dialog>
          )}
        </>
      )}
      {trash && (
        <Dialog
          title="Move to Trash?"
          busy={busy}
          cancel={() => setTrash(null)}
        >
          <p>{trash.path}</p>
          <strong>
            {formatBytes(trash.physical_bytes)}
            {trash.is_dir &&
              " · " +
                trash.file_count.toLocaleString() +
                (trash.file_count === 1 ? " file" : " files")}
          </strong>
          {trash.cloud_status === "cloud_local" && (
            <p className="danger">
              This removes the item from all synced devices.
            </p>
          )}
          <div className="line">
            <button
              className="btn push"
              disabled={busy}
              data-initial-focus
              onClick={() => setTrash(null)}
            >
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  try {
                    setStatus(await trashSpacePath(trash.path));
                    onMove();
                    await onRescan(current?.path, true);
                  } finally {
                    setTrash(null);
                  }
                })
              }
            >
              {busy ? "Moving…" : "Move to Trash"}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
