import { ArrowRight, HardDrive, LoaderCircle, ScanLine } from "lucide-react";
import { VolumeStatus } from "../lib/api";
import { formatBytes } from "../lib/format";
import { PaperCompanion } from "./PaperCompanion";

interface Props {
  first: boolean;
  tour: () => void;
  volume: VolumeStatus;
  companion: boolean;
  scanning: boolean;
  hasReport: boolean;
  onScan: () => void;
  onResults: () => void;
  onExplore: () => void;
}

export function DiskView({
  first,
  tour,
  volume,
  companion,
  scanning,
  hasReport,
  onScan,
  onResults,
  onExplore,
}: Props) {
  const used = Math.min(100, Math.max(0, volume.used_percent));
  return (
    <div className="overview">
      <div className="readout">
        <div className="line">
          <HardDrive size={17} />
          {formatBytes(volume.total_bytes)} · {volume.filesystem}
        </div>
        <h1>
          {formatBytes(volume.available_bytes)} <em>free</em>
        </h1>
        <button className="scan" disabled={scanning} onClick={onScan}>
          {scanning ? (
            <LoaderCircle className="spin" size={19} />
          ) : (
            <ScanLine size={19} />
          )}
          {scanning ? "Scanning…" : "Scan my Mac"}
        </button>
        {hasReport && !scanning && (
          <button className="tour-link" onClick={onResults}>
            View results <ArrowRight size={14} />
          </button>
        )}
        {first && !hasReport && !scanning && (
          <button className="tour-link" onClick={tour}>
            Take a quick tour <ArrowRight size={14} />
          </button>
        )}
        {scanning && (
          <p role="status" className="scan-status">
            Checking app caches, logs, developer tools and Trash…
          </p>
        )}
      </div>
      <div className="capacity">
        <div className="line">
          <span>{formatBytes(volume.used_bytes)} used</span>
          <button className="push" onClick={onExplore}>
            Explore storage <ArrowRight size={16} />
          </button>
        </div>
        <meter aria-label="Disk usage" min="0" max="100" value={used} />
        {companion && <PaperCompanion busy={scanning} />}
      </div>
    </div>
  );
}
