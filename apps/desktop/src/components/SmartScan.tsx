import { useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  Check,
  CircleAlert,
  MessageCircle,
  ArrowRight,
} from "lucide-react";
import { Dialog } from "./Dialog";
import { formatBytes } from "../lib/format";
import { sumBytes } from "../lib/care";
import { openMacTool } from "../lib/api";
import {
  checks,
  finding,
  settings,
  titles,
  recommended,
  type Checkup,
  type Check as CheckName,
} from "../lib/checkup";
import { CareHeading, ProgressLine, CareIcon } from "./CareArtwork";
import type { Jump } from "./PerformanceView";

export function SmartScan({
  data,
  scanning,
  advanced,
  openPage,
  ask,
  prepare,
  busy,
  rescan,
}: {
  data: Checkup;
  scanning: boolean;
  advanced: () => void;
  openPage: (page: Jump["page"]) => void;
  ask: () => void;
  prepare: () => void;
  busy: boolean;
  rescan: () => void;
}) {
  const [protect, setProtect] = useState(false);
  const [error, setError] = useState("");
  const ready = checks.filter((k) => data[k] !== undefined).length;
  const caches = recommended(data.cleanup);
  const apps = data.activity?.candidates ?? [];
  function open(key: CheckName) {
    switch (key) {
      case "cleanup":
        if (!data.cleanup) rescan();
        else if (caches.length) prepare();
        else advanced();
        break;
      case "protection":
        setError("");
        setProtect(true);
        break;
      case "activity":
        openPage("Activity");
        break;
      case "apps":
        openPage("Apps");
        break;
      case "downloads":
        openPage("Downloads");
        break;
    }
  }
  const total = sumBytes(caches);
  const reviewOnly = !total && !!data.cleanup?.items.length;
  const canRun = caches.length > 0 || apps.length > 0;
  return (
    <>
      <div className={"checkup scroll" + (scanning ? " surveying" : "")}>
        <div className="sky-title" role="status">
          {scanning ? (
            <CareHeading lead="Scanning" accent="your Mac" />
          ) : total ? (
            <CareHeading lead={formatBytes(total)} accent="to clean" />
          ) : !data.cleanup ? (
            <CareHeading lead="Cleanup" accent="unavailable" />
          ) : (
            <CareHeading lead="Scan" accent="complete" />
          )}
        </div>
        <div className="sky-dock">
          {scanning ? (
            <div className="check-progress">
              <ProgressLine done={ready} total={checks.length} />
              <span role="status">{ready} of 5 checks complete</span>
            </div>
          ) : (
            <div className="care-actions">
              {canRun && (
                <button
                  className="care-primary"
                  disabled={busy}
                  onClick={prepare}
                >
                  {total ? "Clean Up…" : "Review apps"} <ArrowRight size={17} />
                </button>
              )}
              {reviewOnly && !canRun && (
                <button
                  className="care-primary"
                  disabled={busy}
                  onClick={advanced}
                >
                  Review files
                </button>
              )}
              {!data.cleanup && (
                <button className="btn" disabled={busy} onClick={rescan}>
                  Try again
                </button>
              )}
              {data.cleanup && (
                <button
                  data-ask
                  className="agent-link"
                  onClick={ask}
                  disabled={busy}
                >
                  <MessageCircle size={17} /> Ask your agent
                </button>
              )}
            </div>
          )}
        </div>
        <div className="check-list">
          {checks.map((key) => {
            const pending = data[key] === undefined;
            const attention =
              data[key] === null ||
              (key === "protection" &&
                data.protection &&
                Object.values(data.protection).some((v) => !v));
            return (
              <button
                key={key}
                className={"check-row" + (pending ? " waiting" : " settled")}
                disabled={scanning || busy}
                onClick={() => open(key)}
              >
                <CareIcon name={key} />
                <strong>{titles[key]}</strong>
                <span key={String(pending)} className="outcome">
                  {attention ? (
                    <CircleAlert size={15} />
                  ) : !pending && scanning ? (
                    <Check size={14} />
                  ) : null}
                  {finding(key, data)}
                  {!scanning && <ChevronRight size={14} />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {protect && (
        <Dialog
          title="Protection"
          busy={false}
          cancel={() => setProtect(false)}
        >
          <p>Mac security settings only. Malware isn’t scanned.</p>
          {(Object.keys(settings) as (keyof typeof settings)[]).map((key) => (
            <div className="line check-setting" key={key}>
              {settings[key]}
              <strong className="push">
                {data.protection?.[key] == null
                  ? "Unknown"
                  : data.protection[key]
                    ? "On"
                    : "Off"}
              </strong>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
          <div className="line">
            <button className="btn" onClick={() => setProtect(false)}>
              Close
            </button>
            <button
              className="btn push"
              onClick={() =>
                openMacTool("privacy").catch((e) => setError(String(e)))
              }
            >
              Privacy &amp; Security <ArrowUpRight size={14} />
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
