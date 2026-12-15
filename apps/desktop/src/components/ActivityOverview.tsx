import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useState } from "react";
import { isTauriRuntime, openMacTool, showApplication } from "../lib/api";
import { memorySize, shortTime } from "../lib/format";
import {
  advice,
  appShare,
  change,
  memoryLabels,
  roundedUse,
  type Sample,
} from "../lib/performance";

type Props = {
  sample: Sample;
  previous?: Sample;
  action: (work: () => Promise<void>) => Promise<void>;
};

function ProcessDetails({ sample, previous, action }: Props) {
  const [metric, setMetric] = useState<"cpu" | "memory">("cpu");
  const list = [...sample.processes]
    .sort((a, b) => b[metric] - a[metric])
    .slice(0, 10);
  const value = (n: number) =>
    metric === "cpu" ? n.toFixed(1) + "%" : memorySize(n);
  return (
    <div className="process-details">
      <div className="line explain">
        <div>
          <h2>Processes</h2>
          <p>
            {metric === "cpu"
              ? "100% here means one CPU core. An app can use several."
              : "These are individual processes. Shared memory can appear more than once."}
          </p>
          <p className="small">
            {[
              sample.logical_cpus && sample.logical_cpus + " logical cores",
              sample.memory_bytes &&
                memorySize(sample.memory_bytes) + " installed",
              sample.swap_bytes != null &&
                memorySize(sample.swap_bytes) + " swap in use",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <button
          className="btn push"
          disabled={!isTauriRuntime()}
          onClick={() => action(() => openMacTool("activity"))}
        >
          Activity Monitor <ArrowUpRight size={14} />
        </button>
      </div>
      <div className="filters">
        {(["cpu", "memory"] as const).map((m) => (
          <button
            key={m}
            aria-pressed={m === metric}
            onClick={() => setMetric(m)}
          >
            {m === "cpu" ? "CPU" : "Memory"}
          </button>
        ))}
      </div>
      {previous && (
        <p className="small">
          Change since {shortTime(previous.time)} for matching names and process
          IDs
        </p>
      )}
      {list.length === 0 && <p>Process details unavailable.</p>}
      {list.map((row) => {
        const last = previous?.processes.find(
          (p) => p.pid === row.pid && p.name === row.name,
        );
        const diff = last ? row[metric] - last[metric] : null;
        return (
          <div className="process line" key={row.pid}>
            <span className="name">
              <strong>{row.name}</strong>
              <small>PID {row.pid}</small>
            </span>
            <meter
              aria-label={row.name + " relative to busiest"}
              max={list[0][metric] || 1}
              value={row[metric]}
            />
            <span>{value(row[metric])}</span>
            {previous && (
              <small>
                {diff === null
                  ? "—"
                  : (diff > 0 ? "+" : diff < 0 ? "−" : "") +
                    (metric === "cpu"
                      ? Math.abs(diff).toFixed(1) + " pt"
                      : memorySize(Math.abs(diff)))}
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ActivityOverview({ sample, previous, action }: Props) {
  const [expanded, setExpanded] = useState(false);
  const { title, emphasis, tip, apps, order } = advice(sample);
  const use = roundedUse(sample);
  const memory = sample.memory_pressure;
  const delta = previous && change(previous, sample);
  const cpu = order === "cpu" && !!sample.logical_cpus;
  const showMonitor =
    use == null ||
    !memory ||
    (use >= 80 && (!apps[0] || (appShare(apps[0], sample) ?? 0) < 10));
  return (
    <>
      <div className="mac-health">
        <div className="mac-reading" aria-live="polite" aria-atomic="true">
          <h1>
            {title} <em>{emphasis}</em>
          </h1>
          <p>{tip}</p>
          <dl className="health-vitals">
            <div>
              <dt>Processor</dt>
              <dd>{use === null ? "Unavailable" : use + "% in use"}</dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>{memory ? memoryLabels[memory] : "Unavailable"}</dd>
            </div>
          </dl>
          {delta && (
            <p className="change" key={sample.time}>
              {delta}
            </p>
          )}
          {showMonitor && (
            <button
              className="btn"
              disabled={!isTauriRuntime()}
              onClick={() => action(() => openMacTool("activity"))}
            >
              Activity Monitor <ArrowUpRight size={14} />
            </button>
          )}
        </div>
        <div className="open-apps">
          <div className="app-list-title">
            <h2>Open apps</h2>
            <span>{cpu ? "Processor" : "Memory"}</span>
          </div>
          {!apps.length && <p>No apps to show in this reading.</p>}
          {apps.slice(0, expanded ? undefined : 4).map((app) => {
            const share = appShare(app, sample);
            return (
              <div className="running-app" key={app.pid}>
                <strong>
                  {app.icon && (
                    <img
                      alt=""
                      width="34"
                      height="34"
                      src={"data:image/png;base64," + app.icon}
                    />
                  )}
                  <span>{app.name}</span>
                </strong>
                <span>
                  {!cpu || share === null
                    ? memorySize(app.memory)
                    : share < 1 && share > 0
                      ? "<1%"
                      : Math.round(share) + "%"}
                </span>
                <button
                  aria-label={"Show " + app.name}
                  disabled={!isTauriRuntime()}
                  onClick={() => action(() => showApplication(app))}
                >
                  Show <ArrowUpRight size={14} />
                </button>
              </div>
            );
          })}
          {apps.length > 4 && (
            <button
              className="more-apps"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show fewer" : "Show all " + apps.length + " apps"}{" "}
              <ChevronDown size={14} />
            </button>
          )}
          {apps.length > 0 && (
            <p className="app-scope">
              {cpu
                ? "Recent processor use, excluding background helpers."
                : "These estimates exclude background helpers."}
            </p>
          )}
        </div>
      </div>
      <details
        className="health-more"
        onToggle={(e) => {
          if (e.currentTarget.open)
            e.currentTarget.scrollIntoView({ block: "start" });
        }}
      >
        <summary>
          <ChevronDown size={15} /> Advanced
        </summary>
        <ProcessDetails sample={sample} previous={previous} action={action} />
      </details>
    </>
  );
}
