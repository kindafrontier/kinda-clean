import type { Check } from "../lib/checkup";

export type SymbolName = Check | "complete";

const symbols = {
  cleanup: (
    <>
      <path d="M3 36Q16 11 43 6Q24 17 17 36L3 42L12 31" />
      <circle cx="37" cy="34" r="4.3" stroke="none" fill="currentColor" />
    </>
  ),
  protection: (
    <path d="M24 3L41 10V20Q41 34 24 44Q7 34 7 20V10L24 3ZM17 23L22 28L32 17" />
  ),
  activity: <path d="M2 27H10L16 12L24 41L32 6L38 27H46" />,
  apps: (
    <>
      <rect x="5" y="5" width="14" height="14" rx="3.5" />
      <rect x="29" y="5" width="14" height="14" rx="3.5" />
      <rect x="5" y="29" width="14" height="14" rx="3.5" />
      <rect x="29" y="29" width="14" height="14" rx="3.5" />
    </>
  ),
  downloads: (
    <path d="M24 4L45 15L24 26L3 15L24 4ZM3 24L24 35L45 24M3 33L24 44L45 33" />
  ),
  complete: <path d="M6 26L18 37L43 10" />,
};

export function CareIcon({ name }: { name: SymbolName }) {
  return (
    <span className={"care-icon symbol-" + name} aria-hidden="true">
      <svg
        viewBox="0 0 48 48"
        stroke="currentColor"
        strokeWidth="2.7"
        strokeLinejoin="round"
        strokeLinecap="round"
        fill="none"
        focusable="false"
      >
        {symbols[name]}
      </svg>
    </span>
  );
}
