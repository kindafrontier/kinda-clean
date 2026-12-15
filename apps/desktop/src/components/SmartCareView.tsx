import { Finish, Working, type Outcome, type Work } from "./Finish";
import { cue } from "../lib/sound";
import { quit, type Candidate } from "../lib/checkup";
import { QuickReview, verifiedPlan } from "./QuickReview";
import { SmartScan } from "./SmartScan";
import { recommended, type Checkup } from "../lib/checkup";
import type { Jump } from "./PerformanceView";
import { ScanSummary } from "./ScanSummary";
import type { AdviceScope } from "../lib/scanAdvice";
import { guide, itemName } from "../lib/care";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import {
  ArrowRight,
  MessageCircle,
  ChevronLeft,
  Boxes,
  CodeXml,
  Layers,
  LockKeyhole,
  Monitor,
  RefreshCw,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  applyCleanupPlan,
  CleanupPlan,
  undoCleanup,
  reviewRecentCleanup,
  RuleCategory,
  SmartCareReport,
  SmartCareItem,
} from "../lib/api";
import { formatBytes, shortTime } from "../lib/format";
import { Dialog } from "./Dialog";

const categories = {
  system_junk: ["System", Monitor],
  dev_junk: ["Developer", CodeXml],
  agent_hygiene: ["Agents", Terminal],
  local_models: ["Models", Boxes],
  trash_bins: ["Trash", Trash2],
} as const;

interface Props {
  checkup: Checkup;
  ask: (scope: AdviceScope) => void;
  openPage: (page: Jump["page"]) => void;
  report: SmartCareReport | null;
  scanning: boolean;
  scanError: string;
  onHome: () => void;
  onRescan: () => Promise<void>;
  onAfterApply: () => Promise<void>;
  onWorking: (working: boolean) => void;
}
export function SmartCareView({
  checkup,
  ask,
  openPage,
  report,
  scanning,
  scanError,
  onHome,
  onRescan,
  onAfterApply,
  onWorking,
}: Props) {
  const [scope, setScope] = useState<{
    report: SmartCareReport;
    items?: SmartCareItem[];
  }>();
  const [advanced, setAdvanced] = useState(false);
  const [quick, setQuick] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const [work, setWork] = useState<Work>();
  const active = useRef(false);
  const [pending, setPending] = useState<CleanupPlan | null>(null);
  const handoff = useRef<{ from: DOMRect; key: string } | null>(null);
  const returnTo = useRef<string>(".care-primary");
  function switchReview(open: boolean) {
    const key =
      checkup.cleanup && recommended(checkup.cleanup).length
        ? ".symbol-cleanup"
        : ".symbol-activity";
    const from = document
      .querySelector(".care-window " + key)
      ?.getBoundingClientRect();
    if (from?.width) handoff.current = { from, key };
    if (open)
      returnTo.current = document.activeElement?.closest(".check-row")
        ? ".check-row:first-child"
        : ".care-primary";
    setError("");
    setQuick(open);
  }
  useLayoutEffect(() => {
    const root = document.querySelector(".care-window:not([hidden])");
    if (!root) return;
    const transition = handoff.current;
    handoff.current = null;
    if (!quick && transition)
      root
        .querySelector<HTMLElement>(returnTo.current)
        ?.focus({ preventScroll: true });
    if (!transition || matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    const { key, from } = transition;
    const target = root.querySelector<HTMLElement>(key);
    if (!target?.animate) return;
    target.getAnimations().forEach((a) => a.cancel());
    const to = target.getBoundingClientRect();
    if (!to.width) return;
    const dx = from.left + from.width / 2 - to.left - to.width / 2;
    const dy = from.top + from.height / 2 - to.top - to.height / 2;
    target.animate(
      [
        {
          transform:
            "translate(" +
            dx +
            "px," +
            dy +
            "px) scale(" +
            from.width / to.width +
            ")",
        },
        { transform: "none" },
      ],
      { duration: 375, easing: "cubic-bezier(.2,.78,.22,1)" },
    );
  }, [quick]);
  const inspecting = scope && scope.report === report;
  const group = inspecting ? scope.items : undefined;
  useEffect(() => {
    setScope(undefined);
    setSelection(null);
    setFilter("all");
    setPlan(null);
  }, [report]);
  const [filter, setFilter] = useState<RuleCategory | "all">("all");
  const [limit, setLimit] = useState(100);
  useEffect(() => setLimit(100), [report, filter]);
  const [selection, setSelection] = useState<{
    report: SmartCareReport;
    ids: Set<string>;
  } | null>(null);
  const [plan, setPlan] = useState<CleanupPlan | null>(null);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState("");
  const items = report?.items ?? [];
  const selected =
    selection && selection.report === report
      ? selection.ids
      : new Set<string>();
  const visible =
    group ?? items.filter((i) => filter === "all" || filter === i.category);
  const back = () => {
    if (!report) {
      onHome();
      return;
    }
    if (inspecting) {
      setScope(undefined);
      setFilter("all");
    } else if (advanced) setAdvanced(false);
    else onHome();
  };
  const destination = inspecting
    ? "Scan summary"
    : advanced
      ? "Smart Care"
      : "Disk overview";
  const checked = items.filter((i) => selected.has(i.id) && !i.blocked_by_app);
  const bytes = checked.reduce((sum, i) => sum + i.bytes, 0);
  const permanent = plan?.items.some((i) => i.mode === "permanent");
  const locked = busy || scanning;
  const simple = scanning || (!advanced && !inspecting) || !report;
  async function review() {
    setBusy(true);
    setError("");
    setOutcome(undefined);
    try {
      setPlan(await verifiedPlan(checked));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!scanning) return;
    setOutcome(undefined);
    setPending(null);
    setAdvanced(false);
    setQuick(false);
    setPlan(null);
    setScope(undefined);
    setError("");
    setSelection(null);
  }, [scanning]);
  function rescan() {
    void onRescan();
  }
  function release() {
    active.current = false;
    setWork(undefined);
    setBusy(false);
    onWorking(false);
  }
  async function apply(
    picked: SmartCareItem[],
    apps: Candidate[],
    prepared?: CleanupPlan,
  ) {
    if (active.current || (!picked.length && !apps.length)) return;
    active.current = true;
    onWorking(true);
    setBusy(true);
    setError("");
    setPlan(null);
    try {
      let receipt = null;
      if (picked.length) {
        setWork({ step: "Checking files", done: 0, total: 0 });
        const next = prepared ?? (await verifiedPlan(picked));
        if (!prepared && next.items.some((i) => i.mode !== "trash"))
          throw Error("Review permanent items separately.");
        setWork({ step: "Cleaning up", done: 0, total: next.items.length });
        receipt = await applyCleanupPlan(
          next.selection_version,
          false,
          (done, total) => {
            if (active.current)
              setWork((current) =>
                current?.step === "Cleaning up"
                  ? { ...current, done, total }
                  : current,
              );
          },
        );
      }
      if (apps.length) setWork({ step: "Requesting quits", done: 0, total: 0 });
      const quits = await Promise.allSettled(apps.map(quit));
      const refused = apps
        .filter((_, i) => quits[i].status === "rejected")
        .map((a) => a.name);
      const requests = apps.length - refused.length;
      setWork(undefined);
      setQuick(false);
      setOutcome({ receipt, requests, refused, offerSpace: quick });
      if (
        !refused.length &&
        !receipt?.failed_count &&
        (requests || receipt?.succeeded_count)
      )
        cue("finish");
      await onAfterApply();
    } catch (e) {
      setError(String(e));
    } finally {
      release();
    }
  }
  async function restore() {
    if (!outcome?.receipt || active.current) return;
    active.current = true;
    onWorking(true);
    setBusy(true);
    setError("");
    setWork({ step: "Restoring files", done: 0, total: 0 });
    try {
      const undo = await undoCleanup(outcome.receipt.selection_version);
      setOutcome({ ...outcome, undo });
      setWork(undefined);
      await onAfterApply();
    } catch (e) {
      setError(String(e));
    } finally {
      release();
    }
  }
  async function freeSpace(confirmed?: CleanupPlan) {
    if (active.current || !outcome?.receipt || !outcome.offerSpace) return;
    const original = outcome.receipt;
    active.current = true;
    onWorking(true);
    setBusy(true);
    setError("");
    try {
      if (!confirmed) {
        const plan = await reviewRecentCleanup(original.selection_version);
        if (
          !plan.items.length ||
          plan.items.length !== original.undo_count ||
          plan.item_count !== plan.items.length ||
          plan.items.reduce((n, i) => n + i.bytes, 0) !== plan.total_bytes ||
          new Set(plan.items.map((i) => i.id)).size !== plan.items.length ||
          plan.items.some(
            (i) => i.mode !== "permanent" || i.rule_id !== "macos.user_trash",
          ) ||
          new Set(plan.items.map((i) => i.path)).size !== plan.items.length
        ) {
          throw Error("Couldn’t verify this cleanup. Nothing was deleted.");
        }
        setPending(plan);
        return;
      }
      if (confirmed !== pending) return;
      setPending(null);
      setWork({
        step: "Freeing space",
        done: 0,
        total: confirmed.items.length,
      });
      const released = await applyCleanupPlan(
        confirmed.selection_version,
        false,
        (done, total) => {
          setWork((current) =>
            current?.step === "Freeing space"
              ? { ...current, done, total }
              : current,
          );
        },
        original.selection_version,
      );
      setOutcome({ ...outcome, released });
      setWork(undefined);
      await onAfterApply();
    } catch (e) {
      setError(String(e));
    } finally {
      release();
    }
  }
  function reset() {
    setQuick(false);
    setOutcome(undefined);
    setAdvanced(false);
    setError("");
    setSelection(null);
    setScope(undefined);
    setPlan(null);
    onHome();
  }
  if (outcome && !work)
    return (
      <Finish
        pending={pending}
        cancel={() => setPending(null)}
        review={() => void freeSpace()}
        confirm={freeSpace}
        outcome={outcome}
        close={reset}
        undo={restore}
        busy={busy}
        error={error}
      />
    );
  if (quick || work)
    return (
      <>
        {quick && (
          <QuickReview
            data={checkup}
            initial={selection?.report === report ? selection.ids : undefined}
            busy={busy}
            error={error}
            ask={(selected, quits) => ask({ from: "Review", selected, quits })}
            close={() => switchReview(false)}
            run={apply}
          />
        )}
        {work && <Working work={work} />}
      </>
    );
  return (
    <>
      <header className={simple ? "survey-tools" : undefined}>
        <div className="line">
          <button
            aria-label={simple ? "Home" : destination}
            aria-describedby={!simple ? "tip-overview" : undefined}
            className={simple ? "back-link" : "btn"}
            onClick={back}
            disabled={locked}
          >
            <ChevronLeft size={16} />
            {simple && "Home"}
            {!simple && (
              <span id="tip-overview" role="tooltip" className="tooltip">
                {destination}
              </span>
            )}
          </button>
          {!simple && (
            <h1>
              {inspecting
                ? group
                  ? guide(group[0])[0]
                  : "All items"
                : "Scan summary"}
            </h1>
          )}
        </div>
        <div className="line care-tools">
          {!inspecting && !scanning && report && (
            <div className="care-mode">
              <button
                aria-pressed={!advanced}
                disabled={locked}
                onClick={() => setAdvanced(false)}
              >
                Simple
              </button>
              <button
                aria-pressed={advanced}
                disabled={locked}
                onClick={() => setAdvanced(true)}
              >
                Advanced
              </button>
            </div>
          )}
          {inspecting && (
            <button
              className="btn"
              disabled={locked}
              data-ask
              onClick={() => ask({ from: "Files", group, selected: checked })}
            >
              <MessageCircle size={15} />
              Ask your agent
            </button>
          )}
          {!scanning && (
            <button
              className="btn"
              disabled={locked}
              onClick={() => {
                rescan();
              }}
            >
              <RefreshCw size={15} />
              Rescan
            </button>
          )}
        </div>
      </header>
      {scanError && <div role="alert">{scanError}</div>}
      {error && <div role="alert">{error}</div>}
      {simple || !report ? (
        <SmartScan
          data={checkup}
          scanning={scanning}
          advanced={() => setAdvanced(true)}
          openPage={openPage}
          ask={() => ask({ from: "Results" })}
          prepare={() => switchReview(true)}
          rescan={rescan}
          busy={locked}
        />
      ) : (
        <>
          {!inspecting ? (
            <ScanSummary
              report={report}
              ask={() => ask({ from: "Scan summary" })}
              inspect={(items) => {
                setLimit(100);
                setFilter("all");
                setScope({ report, items });
              }}
            />
          ) : (
            <>
              {group ? (
                <div className="care-impact">
                  <p>{guide(group[0])[1]}</p>
                  {group[0].blocked_by_app ? (
                    <p>
                      Quit {group[0].blocked_by_app} and scan again to review
                      these items.
                    </p>
                  ) : (
                    guide(group[0])[2] === "rebuild" &&
                    group.every(
                      (i) =>
                        i.safety === "safe" &&
                        i.auto_select &&
                        i.delete_mode === "trash" &&
                        !i.blocked_by_app,
                    ) &&
                    group.length > 1 && (
                      <button
                        className="btn"
                        onClick={() => {
                          const ids = new Set(selected);
                          const clear = group.every((i) => ids.has(i.id));
                          group.forEach((i) =>
                            clear ? ids.delete(i.id) : ids.add(i.id),
                          );
                          setSelection({ report, ids });
                        }}
                        disabled={locked}
                      >
                        {group.every((i) => selected.has(i.id))
                          ? "Clear group"
                          : "Select group"}
                      </button>
                    )
                  )}
                </div>
              ) : (
                <div className="filters">
                  <button
                    aria-pressed={filter === "all"}
                    onClick={() => setFilter("all")}
                  >
                    All items
                  </button>
                  {report.categories.map((cat) => (
                    <button
                      key={cat.category}
                      aria-pressed={filter === cat.category}
                      onClick={() => setFilter(cat.category)}
                      title={formatBytes(cat.total_bytes)}
                    >
                      {categories[cat.category]?.[0] ?? cat.display_name}
                    </button>
                  ))}
                </div>
              )}
              <div className="scroll">
                <div className="list-head">
                  <span>
                    {visible.length === 1
                      ? "1 item"
                      : visible.length + " items"}{" "}
                    ·{" "}
                    {formatBytes(visible.reduce((sum, i) => sum + i.bytes, 0))}
                  </span>
                  <span>Files</span>
                  <span>Size</span>
                </div>
                {!visible.length && (
                  <p className="empty">
                    Nothing to clean{" "}
                    {filter === "all" ? "" : "in this category"}.
                  </p>
                )}
                {visible.slice(0, limit).map((i) => {
                  const Icon = categories[i.category]?.[1] ?? Layers;
                  return (
                    <label key={i.id} className="finding" title={i.description}>
                      <input
                        type="checkbox"
                        checked={selected.has(i.id)}
                        aria-label={"Select " + itemName(i) + " · " + i.path}
                        disabled={locked || !!i.blocked_by_app}
                        onChange={() => {
                          const ids = new Set(selected);
                          if (!ids.delete(i.id)) ids.add(i.id);
                          setSelection({ report, ids });
                        }}
                      />
                      <span className={"glyph " + i.category}>
                        <Icon size={19} />
                      </span>
                      <span className="name">
                        <strong title={i.label}>{itemName(i)}</strong>
                        {!group && (
                          <span className="item-impact">{guide(i)[1]}</span>
                        )}
                        <small title={i.path}>
                          {i.path.replace(/^\/Users\/[^/]+\//, "~/")}
                        </small>
                      </span>
                      <span className="flags">
                        {i.blocked_by_app && (
                          <span>
                            <LockKeyhole size={13} /> {i.blocked_by_app} open
                          </span>
                        )}
                        {i.delete_mode === "permanent" ? (
                          <span className="danger">Permanent</span>
                        ) : (
                          i.safety !== "safe" && <span>Review first</span>
                        )}
                      </span>
                      <span className="files">
                        {i.file_count.toLocaleString()}
                      </span>
                      <strong>{formatBytes(i.bytes)}</strong>
                    </label>
                  );
                })}
                {visible.length > limit && (
                  <button className="btn" onClick={() => setLimit(limit + 100)}>
                    Show more
                  </button>
                )}
                <details>
                  <summary>Scan details</summary>
                  <p>
                    {shortTime(report.scanned_at)} · {report.duration_ms} ms ·{" "}
                    {report.rule_count} rules ·{" "}
                    {formatBytes(report.total_reclaimable_bytes)} found
                  </p>
                  {report.maintenance.swap_summary && (
                    <p>Swap {report.maintenance.swap_summary}</p>
                  )}
                  <p>
                    Maintenance options are listed for reference. The scan
                    didn’t run them.
                  </p>
                  {report.maintenance.tasks.map((t) => (
                    <div className="task" key={t.id}>
                      <strong>
                        {t.name} · {t.status}
                      </strong>
                      <p>{t.detail}</p>
                    </div>
                  ))}
                </details>
              </div>
            </>
          )}
          <footer>
            {!checked.length ? (
              <span className="small">
                {inspecting ? "Select files to review." : "No items selected."}
              </span>
            ) : (
              <span aria-live="polite">
                <strong>{formatBytes(bytes)}</strong> selected{" "}
                <span className="count">
                  · {checked.length} {checked.length === 1 ? "item" : "items"}
                </span>
              </span>
            )}
            {!!checked.length && (
              <button
                className="btn primary"
                disabled={!checked.length || locked || !!scanError}
                onClick={review}
              >
                {busy && !plan ? "Preparing…" : "Review cleanup"}{" "}
                <ArrowRight size={16} />
              </button>
            )}
          </footer>
        </>
      )}
      {plan && (
        <Dialog title="Review cleanup" busy={busy} cancel={() => setPlan(null)}>
          <div className="review-list">
            {[...plan.items]
              .sort(
                (a, b) =>
                  Number(b.mode === "permanent") -
                  Number(a.mode === "permanent"),
              )
              .map((i) => (
                <div className="line" key={i.id}>
                  <div className="name">
                    <strong>{i.label}</strong>
                    <small>{i.path}</small>
                    {i.mode === "permanent" && (
                      <b className="danger">Delete permanently</b>
                    )}
                  </div>
                  <strong className="push">{formatBytes(i.bytes)}</strong>
                </div>
              ))}
          </div>
          {permanent && (
            <p className="danger">
              <b>
                {formatBytes(
                  plan.items
                    .filter((i) => i.mode === "permanent")
                    .reduce((sum, i) => sum + i.bytes, 0),
                )}{" "}
                will be permanently deleted.
              </b>{" "}
              This can’t be undone.
            </p>
          )}
          {plan.items.some((i) => i.mode === "trash") && (
            <p>Files stay in Trash until you empty it.</p>
          )}
          <div className="line">
            <strong>{formatBytes(plan.total_bytes)}</strong>
            <button
              className="btn push"
              data-initial-focus
              onClick={() => setPlan(null)}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className={permanent ? "btn primary delete" : "btn primary"}
              disabled={busy}
              onClick={() => void apply(checked, [], plan)}
            >
              {busy ? "Cleaning…" : permanent ? "Confirm deletion" : "Clean Up"}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
