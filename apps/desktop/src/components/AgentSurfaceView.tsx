import { useState, useEffect, useRef } from "react";

import { ArrowRight, MessageCircle } from "lucide-react";
import { AuditEntry, SmartCareReport } from "../lib/api";
import { formatBytes, shortTime } from "../lib/format";

interface AgentSurfaceViewProps {
  protectedPaths: string[];
  audit: AuditEntry[];
  report: SmartCareReport | null;
  ask: () => void;
  scan: () => void;
  scanning: boolean;
}

const MCP_SNIPPET = `{
  "mcpServers": {
    "kinda-clean": {
      "command": "kinda-clean",
      "args": ["mcp"]
    }
  }
}`;

export function AgentSurfaceView({
  protectedPaths,
  audit,
  report,
  ask,
  scan,
  scanning,
}: AgentSurfaceViewProps) {
  const [message, setMessage] = useState("Copy configuration");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(MCP_SNIPPET);
      setMessage("Copied");
    } catch {
      setMessage("Select the text to copy");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () => setMessage("Copy configuration"),
      2200,
    );
  }
  return (
    <>
      <header>
        <h1>Agents</h1>
      </header>
      <div className="scroll agent-layout">
        <div className="agent-entry">
          <h2>{report ? "What should I keep?" : "Start with a scan."}</h2>
          <p>
            {report
              ? "Preview a summary without filenames, paths or file contents."
              : "Ask T3 Code, Frontier or Codex about your results."}
          </p>
          <button
            data-ask
            className="care-primary"
            disabled={scanning}
            onClick={() => (report ? ask() : scan())}
          >
            {report ? <MessageCircle size={16} /> : null}
            {scanning ? "Scanning…" : report ? "Ask your agent" : "Scan my Mac"}
            {!report && <ArrowRight size={16} />}
          </button>
          <details>
            <summary>Connect an MCP client</summary>
            <p>Connect only clients you trust to read paths and run cleanup.</p>
            <div className="line">
              <button className="btn push" onClick={copy}>
                {message}
              </button>
            </div>
            <pre>{MCP_SNIPPET}</pre>
          </details>
          <details>
            <summary>Available tools</summary>
            {[
              "disk_status",
              "health_snapshot",
              "review_downloads",
              "app_inventory",
              "smartcare_scan",
              "space_scan",
              "create_cleanup_plan",
              "apply_cleanup_plan",
              "offload_path",
              "list_protected_paths",
              "recent_audit",
            ].map((t) => (
              <code key={t}>{t}</code>
            ))}
          </details>
          <details>
            <summary>Protected folders</summary>
            {protectedPaths.map((p) => (
              <code key={p}>{p}</code>
            ))}
          </details>
        </div>
        <div className="activity-history">
          <h2>Activity</h2>
          {!audit.length && <p>No cleanups or backups recorded.</p>}
          {audit.map((entry, i) => (
            <div className="task" key={i}>
              <div className="line">
                <time title={entry.timestamp}>
                  {shortTime(entry.timestamp)}
                </time>
                <strong>
                  {(
                    {
                      plan_created: "Plan created",
                      plan_applied: "Cleanup",
                      space_trash: "Moved to Trash",
                      cleanup_undone: "Undo cleanup",
                      offload_verified: "Backup verified",
                      offload_transferred: "Remote transfer completed",
                      offload_and_reclaim:
                        "Backup verified and local copy trashed",
                    } as Record<string, string>
                  )[entry.action] ?? entry.action.replaceAll("_", " ")}
                </strong>
                {(entry.action !== "space_trash" || entry.bytes > 0) && (
                  <span className="push">{formatBytes(entry.bytes)}</span>
                )}
              </div>
              <p>{entry.detail}</p>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
