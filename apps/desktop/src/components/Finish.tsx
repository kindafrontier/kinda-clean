import { useEffect, useRef } from "react";
import { Check, CircleAlert, Undo2 } from "lucide-react";
import { CareHeading, ProgressLine, CareIcon } from "./CareArtwork";
import { Dialog } from "./Dialog";
import type { CleanupPlan, ExecutionReceipt, RestoreReceipt } from "../lib/api";
import { formatBytes } from "../lib/format";

export type Outcome = {
  receipt: ExecutionReceipt | null;
  offerSpace?: boolean;
  released?: ExecutionReceipt;
  requests: number;
  refused: string[];
  undo?: RestoreReceipt;
};
export type Work = {
  step:
    | "Checking files"
    | "Cleaning up"
    | "Requesting quits"
    | "Restoring files"
    | "Freeing space";
  done: number;
  total: number;
};

export function Working({ work }: { work: Work }) {
  return (
    <div className="care-finish working" role="status">
      <CareIcon
        name={work.step === "Requesting quits" ? "activity" : "cleanup"}
      />
      <CareHeading lead={work.step + "…"} />
      {work.total > 0 && (
        <div className="check-progress">
          <ProgressLine done={work.done} total={work.total} />
          <span>
            {work.done} of {work.total} {work.total === 1 ? "item" : "items"}
          </span>
        </div>
      )}
    </div>
  );
}

export function Finish({
  outcome,
  close,
  undo,
  busy,
  error,
  review,
  pending,
  cancel,
  confirm,
}: {
  outcome: Outcome;
  review: () => void;
  pending: CleanupPlan | null;
  cancel: () => void;
  confirm: (plan: CleanupPlan) => void;
  close: () => void;
  undo: () => void;
  busy: boolean;
  error: string;
}) {
  const { requests, refused, undo: restored, released } = outcome;
  const receipt = released ?? outcome.receipt;
  const done = useRef<HTMLButtonElement>(null);
  const free = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!busy && !pending) done.current?.focus({ preventScroll: true });
  }, [busy, restored]);
  function dismiss() {
    cancel();
    requestAnimationFrame(() => free.current?.focus({ preventScroll: true }));
  }
  const moved =
    receipt?.results.filter((i) => i.ok && i.mode === "trash") ?? [];
  const permanently =
    receipt?.results.filter((i) => i.ok && i.mode === "permanent") ?? [];
  const skipped = receipt?.results.filter((i) => !i.ok) ?? [];
  const failed = restored
    ? restored.errors.length
    : (receipt?.failed_count ?? 0) + refused.length;
  const count = restored
    ? restored.restored
    : (receipt?.succeeded_count ?? 0) + requests;
  const issues = !!failed;
  const undoCount = receipt?.undo_count ?? 0;
  const headline = restored
    ? restored.restored === 1
      ? "1 item"
      : restored.restored + " items"
    : receipt?.succeeded_count
      ? formatBytes(receipt.reclaimed_bytes)
      : requests
        ? String(requests)
        : "Nothing changed";
  const accent = restored
    ? "restored"
    : receipt?.succeeded_count
      ? released
        ? "removed"
        : "cleaned"
      : requests
        ? requests === 1
          ? "quit requested"
          : "quits requested"
        : undefined;
  const warning = restored?.audit_error ?? receipt?.audit_error;
  const canRelease =
    outcome.offerSpace &&
    !released &&
    !restored &&
    undoCount > 0 &&
    undoCount === moved.length &&
    !issues;
  return (
    <div className="care-finish scroll">
      {issues ? (
        <CircleAlert className="finish-warning" size={72} strokeWidth={1.35} />
      ) : (
        <CareIcon name="complete" />
      )}
      <div role="status">
        <CareHeading lead={headline} accent={accent} />
        {busy && <p>Checking storage…</p>}
        {!busy && !restored && moved.length > 0 && (
          <p>
            {canRelease
              ? "In Trash. Free the space now or undo this cleanup."
              : "Files in Trash still use disk space."}
          </p>
        )}
        {!restored && permanently.length > 0 && (
          <p>
            {permanently.length} {permanently.length === 1 ? "item" : "items"}{" "}
            permanently deleted.
          </p>
        )}
        {!restored && !!receipt?.succeeded_count && requests > 0 && (
          <p>
            {requests === 1 ? "1 quit request" : requests + " quit requests"}{" "}
            sent.
          </p>
        )}
        {restored && failed > 0 && (
          <p>Check Trash in Finder for files that couldn’t be restored.</p>
        )}
        {restored && requests > 0 && <p>Apps won’t reopen automatically.</p>}
        {warning && <p>Couldn’t save this run to Activity.</p>}
      </div>
      {issues && (
        <details className="failures">
          <summary>
            {failed} {failed === 1 ? "item needs" : "items need"} attention
          </summary>
          {restored ? (
            restored.errors.map((e, i) => <p key={i}>{e}</p>)
          ) : (
            <>
              {skipped.map((r) => (
                <p key={r.id}>
                  {r.path} · {r.error ?? "Couldn’t clean this item."}
                </p>
              ))}
              {refused.map((app) => (
                <p key={app}>Couldn’t request quit for {app}.</p>
              ))}
            </>
          )}
        </details>
      )}
      {error && <div role="alert">{error}</div>}
      <div className="care-actions">
        <button
          className="care-primary"
          disabled={busy}
          ref={done}
          onClick={close}
        >
          {count > 0 && <Check size={18} />}Done
        </button>
        {canRelease && (
          <button
            ref={free}
            className="agent-link"
            disabled={busy}
            onClick={review}
          >
            Free space…
          </button>
        )}
        {!restored && undoCount > 0 && (
          <button className="agent-link" disabled={busy} onClick={undo}>
            <Undo2 size={17} />{" "}
            {undoCount === moved.length
              ? "Undo cleanup"
              : "Restore " + undoCount + (undoCount === 1 ? " item" : " items")}
          </button>
        )}
      </div>
      {pending && (
        <Dialog title="Free space now?" busy={busy} cancel={dismiss}>
          <p>
            Only the{" "}
            {pending.items.length === 1
              ? "item"
              : pending.items.length + " items"}{" "}
            from this cleanup will be permanently deleted.
          </p>
          <div className="review-list">
            {pending.items.map((item) => (
              <div key={item.id} className="line">
                <div className="name">
                  <strong>{item.label}</strong>
                  <small>{item.path}</small>
                </div>
                <strong className="push">{formatBytes(item.bytes)}</strong>
              </div>
            ))}
          </div>
          <p className="danger">This can’t be undone.</p>
          <div className="line">
            <button
              className="btn"
              data-initial-focus
              disabled={busy}
              onClick={dismiss}
            >
              Cancel
            </button>
            <button
              className="btn primary delete push"
              disabled={busy}
              onClick={() => confirm(pending)}
            >
              Permanently delete {formatBytes(pending.total_bytes)}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
