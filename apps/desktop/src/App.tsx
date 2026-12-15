import { preference, remember } from "./lib/preferences";
import { AskAssistant } from "./components/AskAssistant";
import type { AdviceScope } from "./lib/scanAdvice";
import { scanAll, aggregate, type Checkup } from "./lib/checkup";
import { PerformanceView, type Jump } from "./components/PerformanceView";
import { SoundControls, Welcome } from "./components/Welcome";
import { cue, unlock } from "./lib/sound";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Moon, Sun } from "lucide-react";
import {
  AuditEntry,
  bootstrapState,
  DashboardBootstrap,
  getAuditLog,
  runSpaceScan,
  savePreferences,
  SmartCareReport,
  SpaceScanReport,
} from "./lib/api";

import { AgentSurfaceView } from "./components/AgentSurfaceView";
import { OffloadView } from "./components/OffloadView";
import { DiskView } from "./components/DiskView";
import { SmartCareView } from "./components/SmartCareView";
import { SpaceExplorerView } from "./components/SpaceExplorerView";

const tabs = [
  ["smartcare", "Smart Care"],
  ["space", "Space Explorer"],
  ["performance", "Performance"],
  ["offload", "Backups"],
  ["agent", "Agents"],
] as const;
type Tab = (typeof tabs)[number][0];
type Theme = "blue-hour" | "field";

export function App() {
  const [tab, setTab] = useState<Tab>(
    () => tabs.find(([id]) => location.hash === "#" + id)?.[0] ?? "smartcare",
  );
  const [theme, setTheme] = useState<Theme>("blue-hour");
  const [boot, setBoot] = useState<DashboardBootstrap | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [smart, setSmart] = useState<SmartCareReport | null>(null);
  const [space, setSpace] = useState<SpaceScanReport | null>(null);
  const [target, setTarget] = useState<{ path: string } | null>(null);
  const [checkup, setCheckup] = useState<Checkup>({});
  const [advice, setAdvice] = useState<{
    scope: AdviceScope;
    open: boolean;
    report: SmartCareReport;
  }>();
  const advising = advice?.open && advice.report === smart;
  function ask(scope: AdviceScope) {
    if (smart && !smartBusy && !working)
      setAdvice({ scope, report: smart, open: true });
  }
  function leaveAdvice(restoreFocus = true) {
    setAdvice((a) => a && { ...a, open: false });
    if (restoreFocus)
      requestAnimationFrame(() => {
        const source = document.querySelector("main section:not([hidden])");
        source
          ?.querySelector<HTMLElement>("[data-ask]")
          ?.focus({ preventScroll: true });
      });
  }
  const [jump, setJump] = useState<Jump>();
  const [working, setWorking] = useState(false);
  const [smartBusy, setSmartBusy] = useState(false);
  const [spaceBusy, setSpaceBusy] = useState(false);
  const [error, setError] = useState("");
  const [smartError, setSmartError] = useState("");
  const [spaceError, setSpaceError] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [details, setDetails] = useState(false);
  const [tour, setTour] = useState(false);
  const [first, setFirst] = useState(() => preference("intro.seen") !== "1");
  function finishIntro() {
    remember("intro.seen", "1");
    setFirst(false);
    setTour(false);
  }
  function showTour() {
    cue("intro");
    setTour(true);
  }
  const started = useRef(false);
  const spaceVersion = useRef(0);
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = nav.current,
      current = bar?.querySelector<HTMLElement>("[aria-current]");
    if (!bar || !current) return;
    const align = () => {
      bar.style.setProperty("--tab-left", current.offsetLeft + "px");
      bar.style.setProperty("--tab-width", current.offsetWidth + "px");
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(bar);
    observer.observe(current);
    return () => observer.disconnect();
  }, [tab]);
  async function scanCare(show = false, refresh = false) {
    if (smartBusy || (working && !refresh)) return;
    setAdvice(undefined);
    if (!refresh) setSmartBusy(true);
    setSmartError("");
    try {
      if (show) finishIntro();
      if (!refresh) {
        setDetails(true);
        cue("start");
      }
      const results = await scanAll(setCheckup, refresh ? checkup : undefined);
      const report = results.cleanup;
      setSmart(report ?? null);
      if (report)
        setBoot((prev) => (prev ? { ...prev, volume: report.volume } : prev));
      else
        setSmartError(
          results.cleanupError ||
            "Cleanup couldn’t finish. Try scanning again.",
        );
      if (!refresh && report) cue("done");
    } finally {
      if (!refresh) setSmartBusy(false);
    }
  }
  async function scanSpace(path?: string, silent = false) {
    const index = ++spaceVersion.current;
    setSpaceBusy(true);
    setSpaceError("");
    try {
      const report = await runSpaceScan(path);
      if (index !== spaceVersion.current) return;
      if (!silent) cue("done");
      setSpace(report);
      setBoot((prev) => (prev ? { ...prev, volume: report.volume } : prev));
    } catch (e) {
      if (index === spaceVersion.current) setSpaceError(String(e));
    } finally {
      if (index === spaceVersion.current) setSpaceBusy(false);
    }
  }
  async function start() {
    setError("");
    try {
      const state = await bootstrapState();
      setBoot(state);
      setAudit(state.audit);
      setSpace(state.cached_space);
      setTheme(state.config.theme === "field" ? "field" : "blue-hour");
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void start();
    }
  }, []);
  useEffect(() => {
    if (tab === "space" && boot && !space && !spaceBusy && !spaceError)
      void scanSpace(undefined, true);
  }, [tab, boot, space, spaceBusy, spaceError]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  async function toggle() {
    if (!boot) return;
    const next = theme === "field" ? "blue-hour" : "field";
    setSaving(true);
    setTheme(next);
    try {
      await savePreferences(next, boot.config.paper_companion);
    } catch (e) {
      setTheme(theme);
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  async function refreshAudit() {
    try {
      setAudit(await getAuditLog());
    } catch (e) {
      setError(String(e));
    }
  }

  const landing = tab === "smartcare" && !details;
  return (
    <div
      className={
        (landing ? "shell landing" : "shell") + (first ? " first-visit" : "")
      }
      onPointerDownCapture={unlock}
      onKeyDownCapture={unlock}
    >
      {tour && <Welcome close={finishIntro} />}
      <div className="drag" data-tauri-drag-region="true" />
      <div className="topbar">
        <div className="brand">
          kinda clean<span>.</span>
        </div>
        <nav ref={nav} aria-label="Workspace">
          {tabs.map(([id, name]) => (
            <button
              key={id}
              disabled={working}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => {
                if (advising) leaveAdvice(false);
                setTab(id);
                if (!advising && id === "smartcare" && tab === id && !smartBusy)
                  setDetails(false);
              }}
            >
              {name}
            </button>
          ))}
        </nav>
        <SoundControls tour={showTour} />
        <button
          className="theme"
          aria-describedby="tip-theme"
          onClick={toggle}
          disabled={!boot || saving}
          aria-label={theme === "field" ? "Use dark mode" : "Use light mode"}
        >
          <span role="tooltip" id="tip-theme" className="tooltip">
            {theme === "field" ? "Dark mode" : "Light mode"}
          </span>
          {theme === "field" ? <Moon size={16} /> : <Sun size={16} />}
        </button>
      </div>
      <main>
        {error && (
          <div role="alert">
            {error}
            <button
              className="btn"
              onClick={() => (boot ? setError("") : void start())}
            >
              {boot ? "Dismiss" : "Retry"}
            </button>
          </div>
        )}
        {!boot && !error && (
          <p className="empty" role="status">
            Reading disk information…
          </p>
        )}
        {boot && (
          <>
            {advice && advice.report === smart && (
              <section
                hidden={!advising}
                className="advice-window"
                aria-label="Ask your agent"
              >
                <AskAssistant
                  active={advice.open}
                  report={advice.report}
                  scope={advice.scope}
                  overview={aggregate(checkup)}
                  close={() => leaveAdvice()}
                />
              </section>
            )}
            <section hidden={!landing}>
              {smartError && <div role="alert">{smartError}</div>}
              <DiskView
                first={first}
                tour={showTour}
                volume={boot.volume}
                companion={boot.config.paper_companion}
                scanning={smartBusy}
                hasReport={!!smart}
                onScan={() => void scanCare(true)}
                onResults={() => setDetails(true)}
                onExplore={() => setTab("space")}
              />
            </section>
            <section
              className="care-window"
              hidden={advising || tab !== "smartcare" || !details}
            >
              <SmartCareView
                ask={ask}
                onWorking={setWorking}
                checkup={checkup}
                openPage={(page) => {
                  setJump({ page, checkup });
                  setTab("performance");
                }}
                report={smart}
                scanning={smartBusy}
                scanError={smartError}
                onHome={() => setDetails(false)}
                onRescan={() => scanCare()}
                onAfterApply={async () => {
                  ++spaceVersion.current;
                  setSpaceBusy(false);
                  setSpaceError("");
                  setSpace(null);
                  await Promise.all([scanCare(false, true), refreshAudit()]);
                }}
              />
            </section>
            <section hidden={tab !== "space"}>
              <SpaceExplorerView
                report={space}
                scanning={spaceBusy}
                scanError={spaceError}
                onRescan={scanSpace}
                onMove={() => {
                  setSmart(null);
                  setAdvice(undefined);
                  setCheckup({});
                  setDetails(false);
                  void refreshAudit();
                }}
                backupBusy={backupBusy}
                onSendToOffload={(path) => {
                  setTarget({ path });
                  setTab("offload");
                }}
              />
            </section>
            <section hidden={tab !== "performance"}>
              <PerformanceView
                active={tab === "performance"}
                jump={jump}
                backup={(path) => {
                  setTarget({ path });
                  setTab("offload");
                }}
              />
            </section>
            <section hidden={tab !== "offload"}>
              <OffloadView
                integrations={boot.integrations}
                spaceReport={space}
                target={target}
                busy={backupBusy}
                setBusy={setBackupBusy}
                onComplete={async (reclaimed) => {
                  if (reclaimed) {
                    setSpace(null);
                    setSmart(null);
                    setAdvice(undefined);
                    setCheckup({});
                    setDetails(false);
                    await Promise.all([
                      refreshAudit(),
                      scanSpace(undefined, true),
                    ]);
                  } else await refreshAudit();
                }}
              />
            </section>
            <section hidden={advising || tab !== "agent"}>
              <AgentSurfaceView
                report={smart}
                ask={() => ask({ from: "Agents" })}
                scanning={smartBusy}
                scan={() => {
                  setTab("smartcare");
                  void scanCare(true);
                }}
                protectedPaths={boot.protected_paths}
                audit={audit}
              />
            </section>
          </>
        )}
      </main>
    </div>
  );
}
