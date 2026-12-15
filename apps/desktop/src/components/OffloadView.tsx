import { useEffect, useMemo, useState } from "react";
import { Folder, FolderOpen } from "lucide-react";
import {
  EnvironmentIntegrations,
  chooseBackupSource,
  isTauriRuntime,
  OffloadReceipt,
  runOffload,
  SpaceNode,
  SpaceScanReport,
} from "../lib/api";
import { formatBytes } from "../lib/format";

interface OffloadViewProps {
  integrations: EnvironmentIntegrations;
  spaceReport: SpaceScanReport | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
  target: { path: string } | null;
  onComplete: (reclaimed: boolean) => Promise<void>;
}

export function OffloadView({
  integrations,
  spaceReport,
  target,
  onComplete,
  busy,
  setBusy,
}: OffloadViewProps) {
  const [sourcePath, setSourcePath] = useState(target?.path ?? "");
  const [profileId, setProfileId] = useState(
    integrations.profiles[0]?.id ?? "",
  );
  const [reclaimLocal, setReclaimLocal] = useState(false);
  const [preview, setPreview] = useState<OffloadReceipt | null>(null);

  const [previewing, setPreviewing] = useState(false);
  const local =
    integrations.profiles.find((p) => p.id === profileId)?.transport ===
    "local_archive";
  const ready =
    !!preview?.dry_run &&
    preview.source_path === sourcePath &&
    preview.profile_id === profileId;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setSourcePath(target.path);
      setReclaimLocal(false);
      setError("");
      setPreview(null);
    }
  }, [target]);

  const candidates = useMemo(() => {
    if (!spaceReport) return [];
    const list: SpaceNode[] = [];
    function collect(node: SpaceNode, depth: number) {
      if (
        depth > 0 &&
        node.offload_candidate &&
        !node.is_protected &&
        node.cloud_status !== "cloud_evicted"
      ) {
        list.push(node);
      }
      if (depth < 2) {
        for (const child of node.children) collect(child, depth + 1);
      }
    }
    collect(spaceReport.root, 0);
    return list.sort((a, b) => b.physical_bytes - a.physical_bytes).slice(0, 8);
  }, [spaceReport]);

  function pick(path: string) {
    setSourcePath(path);
    setPreview(null);
    setReclaimLocal(false);
    setError(null);
  }
  async function choose() {
    try {
      const path = await chooseBackupSource();
      if (path) pick(path);
    } catch (e) {
      setError(String(e));
    }
  }
  async function handleRun(dryRun: boolean) {
    if (!sourcePath || !profileId) return;
    setPreviewing(dryRun);
    setBusy(true);
    if (dryRun) setPreview(null);
    setError(null);
    try {
      const receipt = await runOffload({
        source_path: sourcePath,
        profile_id: profileId,
        dry_run: dryRun,
        reclaim_local: local && reclaimLocal,
      });
      setPreview(receipt);
      setSourcePath(receipt.source_path);
      if (!dryRun) await onComplete(receipt.local_reclaimed);
    } catch (e) {
      setPreview(null);
      setError(String(e));
    } finally {
      setPreviewing(false);
      setBusy(false);
    }
  }

  return (
    <>
      <header>
        <h1>Backups</h1>
      </header>
      <div className="scroll">
        <fieldset disabled={busy}>
          <div className="form">
            <div className="source-field">
              <label htmlFor="source">File or folder</label>
              <div className="line">
                <input
                  id="source"
                  type="text"
                  value={sourcePath}
                  placeholder="/Users/…"
                  onChange={(e) => pick(e.target.value)}
                />
                {isTauriRuntime() && (
                  <button className="btn" onClick={choose}>
                    <FolderOpen size={15} />
                    Choose…
                  </button>
                )}
              </div>
            </div>
            <label>
              Destination
              <select
                value={profileId}
                onChange={(e) => {
                  setProfileId(e.target.value);
                  setReclaimLocal(false);
                  setPreview(null);
                }}
              >
                {!integrations.profiles.length && (
                  <option value="">Add a profile in config.toml</option>
                )}
                {integrations.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {local ? (
            <label className="line">
              <input
                type="checkbox"
                checked={reclaimLocal}
                onChange={(e) => {
                  setReclaimLocal(e.target.checked);
                  setPreview(null);
                }}
              />
              Move the local copy to Trash after verification
            </label>
          ) : (
            profileId && (
              <p>
                Keeps the original. Verify the remote copy before removing
                anything.
              </p>
            )
          )}
          <div className="line">
            <button
              className={ready ? "btn" : "btn primary"}
              disabled={!sourcePath.trim() || !profileId}
              onClick={() => void handleRun(true)}
            >
              {previewing
                ? "Previewing…"
                : ready
                  ? "Refresh preview"
                  : "Preview"}
            </button>
            {ready && (
              <button
                className="btn primary"
                onClick={() => void handleRun(false)}
              >
                {busy
                  ? "Backing up…"
                  : reclaimLocal
                    ? "Back up and remove local copy"
                    : "Back up"}
              </button>
            )}
          </div>
        </fieldset>
        {error && <div role="alert">{error}</div>}
        {preview && (
          <div className="receipt" role="status">
            <strong>
              {preview.dry_run
                ? "Preview"
                : preview.verified
                  ? "Backup verified"
                  : "Transfer complete · destination unverified"}
            </strong>{" "}
            · {formatBytes(preview.bytes)} · {preview.file_count} files
            <p>{preview.destination}</p>
            {preview.local_reclaimed && <p>Local copy moved to Trash.</p>}
            {preview.audit_error && <p>Couldn’t save this backup to activity history.</p>}
            <details>
              <summary>Transfer details</summary>
              <code>{preview.command_preview}</code>
              {preview.manifest_sha256 && <p>SHA-256 {preview.manifest_sha256}</p>}
            </details>
          </div>
        )}
        <h2>Large items</h2>
        {!candidates.length && (
          <p>
            {spaceReport
              ? "No eligible items in this scan."
              : "Scan a folder in Space Explorer to find large items."}
          </p>
        )}
        {candidates.map((n) => (
          <button
            className="file line"
            title={n.path}
            key={n.path}
            disabled={busy}
            aria-pressed={sourcePath === n.path}
            onClick={() => {
              pick(n.path);
            }}
          >
            <Folder size={17} />
            <span className="name">
              <strong>{n.name}</strong>
              <small>{n.path}</small>
            </span>
            <strong className="push">{formatBytes(n.physical_bytes)}</strong>
          </button>
        ))}
        <details>
          <summary>Connections</summary>
          <p>
            Frontier ·{" "}
            {integrations.frontier_tunnel_active
              ? "Tunnel active"
              : integrations.frontier_installed
                ? "Installed"
                : "Not found"}
          </p>
          <p>rclone · {integrations.rclone_path ?? "Not found"}</p>
          <p>Obsidian · {integrations.obsidian_vault_path ?? "Not found"}</p>
        </details>
      </div>
    </>
  );
}
