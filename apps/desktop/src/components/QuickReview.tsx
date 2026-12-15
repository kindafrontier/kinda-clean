import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft } from "lucide-react";
import { CareHeading, CareIcon } from "./CareArtwork";
import { recommended, type Candidate, type Checkup } from "../lib/checkup";
import { createCleanupPlan, type SmartCareItem } from "../lib/api";
import { groupFindings, sumBytes, itemName } from "../lib/care";
import { formatBytes, memorySize } from "../lib/format";

export async function verifiedPlan(checked: SmartCareItem[]) {
  const next = await createCleanupPlan(checked.map((i) => i.id));
  const byId = new Map(checked.map((i) => [i.id, i]));
  if (
    !checked.length ||
    next.item_count !== checked.length ||
    next.total_bytes !== sumBytes(checked) ||
    byId.size !== checked.length ||
    new Set(next.items.map((i) => i.id)).size !== checked.length ||
    next.items.length !== checked.length ||
    next.items.some(
      (i) =>
        byId.get(i.id)?.rule_id !== i.rule_id ||
        byId.get(i.id)?.bytes !== i.bytes ||
        byId.get(i.id)?.path !== i.path ||
        byId.get(i.id)?.delete_mode !== i.mode,
    )
  )
    throw Error("Selection changed. Scan again before reviewing.");
  return {
    ...next,
    items: next.items.map((i) => ({ ...i, label: itemName(byId.get(i.id)!) })),
  };
}

export function QuickReview({
  data,
  initial,
  close,
  run,
  busy,
  error,
  ask,
}: {
  data: Checkup;
  initial?: Set<string>;
  close: () => void;
  run: (picked: SmartCareItem[], apps: Candidate[]) => void;
  busy: boolean;
  error: string;
  ask: (selected: SmartCareItem[], quits: number) => void;
}) {
  const eligible = recommended(data.cleanup),
    apps = data.activity?.candidates ?? [];
  const [ids, setIds] = useState(
    () =>
      new Set(
        eligible.filter((i) => !initial || initial.has(i.id)).map((i) => i.id),
      ),
  );
  const [pids, setPids] = useState(new Set<number>());
  const cancel = useRef<HTMLButtonElement>(null);
  const picked = eligible.filter((i) => ids.has(i.id)),
    quitting = apps.filter((a) => pids.has(a.pid));
  useEffect(() => {
    if (!busy) cancel.current?.focus({ preventScroll: true });
  }, [busy]);
  function toggle(items: SmartCareItem[], on: boolean) {
    const next = new Set(ids);
    items.forEach((i) => (on ? next.add(i.id) : next.delete(i.id)));
    setIds(next);
  }
  return (
    <div
      className="review-page"
      hidden={busy}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) close();
      }}
    >
      <header>
        <button ref={cancel} className="back-link" onClick={close}>
          <ChevronLeft size={16} />
          Results
        </button>
        {data.cleanup && (
          <button
            data-ask
            className="subtle"
            onClick={() => ask(picked, quitting.length)}
          >
            Ask your agent
          </button>
        )}
      </header>
      <div className="review-body">
        <div className="review-amount">
          <CareIcon name={eligible.length ? "cleanup" : "activity"} />
          <div role="status">
            <CareHeading
              lead={
                eligible.length
                  ? formatBytes(sumBytes(picked))
                  : String(quitting.length)
              }
            />
            <p>
              {eligible.length
                ? "selected"
                : quitting.length === 1
                  ? "app to quit"
                  : "apps to quit"}
            </p>
          </div>
        </div>
        <div className="review-right">
          <fieldset
            className="quick-review scroll"
            aria-label="Cleanup choices"
            disabled={busy}
          >
            {eligible.length > 0 && (
              <>
                <div className="line group-title">
                  <h2>Cleanup</h2>
                  <button
                    className="push subtle"
                    onClick={() =>
                      toggle(eligible, picked.length !== eligible.length)
                    }
                  >
                    {picked.length === eligible.length
                      ? "Clear all"
                      : "Select all"}
                  </button>
                </div>
                {groupFindings(eligible).map((g) => (
                  <div className="quick-group" key={g.title}>
                    <input
                      aria-label={g.title}
                      type="checkbox"
                      checked={g.items.every((i) => ids.has(i.id))}
                      ref={(el) => {
                        if (el) {
                          const n = g.items.filter((i) => ids.has(i.id)).length;
                          el.indeterminate = n > 0 && n < g.items.length;
                        }
                      }}
                      onChange={(e) => toggle(g.items, e.target.checked)}
                    />
                    <details>
                      <summary>
                        <strong>{g.title}</strong>
                        <span className="push">{formatBytes(g.bytes)}</span>
                        <ChevronDown size={16} />
                      </summary>
                      <p>{g.impact}</p>
                      {g.items.map((i) => (
                        <label key={i.id} className="review-file">
                          <input
                            type="checkbox"
                            checked={ids.has(i.id)}
                            onChange={(e) => toggle([i], e.target.checked)}
                          />
                          <span>
                            {itemName(i)}
                            <small>
                              {i.path.replace(/^\/Users\/[^/]+\//, "~/")}
                            </small>
                          </span>
                          <small>{formatBytes(i.bytes)}</small>
                        </label>
                      ))}
                    </details>
                  </div>
                ))}
              </>
            )}
            {apps.length > 0 && (
              <details className="quit-apps" open={!eligible.length}>
                <summary>
                  <strong>Quit apps</strong>
                  <span className="push">
                    {quitting.length
                      ? quitting.length + " selected"
                      : "Optional"}
                  </span>
                  <ChevronDown size={16} />
                </summary>
                <p>Save your work first. Quitting can interrupt exports.</p>
                {apps.map((app) => (
                  <label className="review-file" key={app.pid}>
                    <input
                      type="checkbox"
                      checked={pids.has(app.pid)}
                      onChange={(e) => {
                        const next = new Set(pids);
                        if (e.target.checked) next.add(app.pid);
                        else next.delete(app.pid);
                        setPids(next);
                      }}
                    />
                    <span>{app.name}</span>
                    <small>{memorySize(app.memory)} memory</small>
                  </label>
                ))}
              </details>
            )}
          </fieldset>
          {error && <div role="alert">{error}</div>}
          {picked.length > 0 && (
            <p className="consequence">
              Moves files to Trash. Apps may download them again.
            </p>
          )}
          <div className="review-controls">
            <button className="subtle" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className="care-primary"
              disabled={busy || (!picked.length && !quitting.length)}
              onClick={() => run(picked, quitting)}
            >
              {picked.length
                ? quitting.length
                  ? "Clean Up & quit " +
                    quitting.length +
                    (quitting.length === 1 ? " app" : " apps")
                  : "Clean Up"
                : quitting.length
                  ? "Quit " +
                    quitting.length +
                    (quitting.length === 1 ? " app" : " apps")
                  : "Clean Up"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
