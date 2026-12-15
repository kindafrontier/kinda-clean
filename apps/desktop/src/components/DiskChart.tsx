import { SpaceNode } from "../lib/api";
import { formatBytes, formatPercent } from "../lib/format";

// Small slices share a color. Every item remains available in the list.
export function segmentColor(index: number) {
  return (
    [
      "#f56b43",
      "#f39a65",
      "#f4c28c",
      "#d1bfaa",
      "#aaa9a2",
      "#83909b",
      "#617786",
    ][index] ?? "#495867"
  );
}

type Props = {
  folder: SpaceNode;
  selected?: SpaceNode;
  locked: boolean;
  select: (item: SpaceNode) => void;
  open: (item: SpaceNode) => void;
};

function coordinates(fraction: number, radius: number) {
  const theta = fraction * 2 * Math.PI;
  return [150 + Math.sin(theta) * radius, 150 - Math.cos(theta) * radius];
}

function arc(start: number, end: number, radius: number) {
  const a = coordinates(start, radius);
  const b = coordinates(end, radius);
  return (
    "M" +
    a.join(" ") +
    " A" +
    radius +
    " " +
    radius +
    " 0 " +
    (end - start > 0.5 ? 1 : 0) +
    " 1 " +
    b.join(" ")
  );
}

export function DiskChart({ folder, selected, locked, select, open }: Props) {
  const total = folder.physical_bytes;
  // Group tiny entries into the remainder, with a marker for the selected entry.
  let offset = 0;
  let shown = 0;
  const visible = folder.children.slice(0, 40);
  if (selected && !visible.includes(selected)) visible.push(selected);
  const slices = visible.map((item, index) => {
    const size = total ? item.physical_bytes / total : 0;
    if (size < 0.001 && item !== selected) return null;
    const start = offset;
    offset = Math.min(1, offset + size);
    const gap = Math.min(0.002, size / 8);
    const color = segmentColor(index);
    const active = item === selected;
    if (start >= offset - gap * 2) return null;
    shown += item.physical_bytes;
    return (
      <g key={item.path} stroke={color}>
        <path
          d={arc(start + gap, offset - gap, 106)}
          strokeWidth={active ? 42 : 30}
          className={locked ? "" : "sector"}
          onDoubleClick={() => !locked && open(item)}
          onClick={() => !locked && select(item)}
        >
          <title>{item.name + " · " + formatBytes(item.physical_bytes)}</title>
        </path>
        {active && (
          <path
            className="sector-marker"
            d={arc(start + gap, offset - gap, 134)}
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        )}
      </g>
    );
  });
  const share = total && selected ? selected.physical_bytes / total : 0;
  return (
    <div className="chart-area">
      <div className="platter">
        <svg aria-hidden="true" viewBox="0 0 300 300" fill="none">
          <circle
            cx="150"
            cy="150"
            r="106"
            stroke="var(--line)"
            strokeWidth="30"
          />
          <defs>
            <radialGradient
              id="edge-sheen"
              gradientUnits="userSpaceOnUse"
              cx="150"
              cy="150"
              r="128"
            >
              <stop offset=".64" stopColor="#020817" stopOpacity=".22" />
              <stop offset=".81" stopColor="#020817" stopOpacity="0" />
              <stop offset="1" stopColor="#ffffff" stopOpacity=".2" />
            </radialGradient>
          </defs>
          {slices}
          <circle
            cx="150"
            cy="150"
            r="106"
            stroke="url(#edge-sheen)"
            strokeWidth="42"
            pointerEvents="none"
          />
          <circle
            cx="150"
            cy="150"
            r="76"
            stroke="currentColor"
            opacity=".45"
            pathLength="120"
            strokeDasharray=".23 .77"
            strokeWidth="5"
          />
        </svg>
        <div role="status">
          <strong key={selected?.path}>
            {share ? formatPercent(share) : "0%"}
          </strong>
          <span>of folder</span>
        </div>
      </div>
      {shown < total && (
        <small className="other-space">
          Other items · {formatBytes(total - shown)}
        </small>
      )}
    </div>
  );
}
