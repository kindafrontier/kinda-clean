import { cue } from "../lib/sound";
import { useState } from "react";

export function PaperCompanion({ busy }: { busy: boolean }) {
  const [hop, setHop] = useState(false);
  return (
    <button
      className="companion"
      aria-label="Make the companion jump"
      onClick={() => {
        cue("hop");
        setHop(true);
      }}
    >
      <svg
        aria-hidden="true"
        className={hop ? "hop" : busy ? "busy" : ""}
        onAnimationEnd={() => setHop(false)}
        viewBox="0 0 72 70"
        fill="#f5dfb1"
        stroke="#36231c"
        strokeWidth="1.3"
        strokeLinejoin="round"
      >
        <path
          d="M26 48L27 62L21 64L32 66L35 49M38 49L40 65L51 62L45 60L46 49"
          fill="#b96939"
        />
        <path d="M26 35L20 52L35 55L50 52L45 35Z" />
        <path fill="#cf4426" d="M35 54L37 40L49 52Z" />
        <path d="M23 25L48 22L46 37L35 42L25 38Z" />
        <path d="M9 28L34 17L62 23L36 33Z" fill="#402e21" />
        <path d="M6 28L34 4L64 24L35 21Z" fill="#e1542d" />
        <path d="M6 28L34 4L24 21Z" fill="#ffb778" />
        <path d="M35 21L34 4L64 24Z" fill="#a92f1b" />
        <path d="M8 27L35 20L63 23" fill="none" stroke="#ffdd98" />
        <path d="M58 26L59 39" stroke="#d3a55c" />
        <path d="M59 36L55 42L63 41Z" fill="#edbb62" />
        <g fill="#36231c">
          <circle cx="30" cy="34.5" r="1.2" />
          <circle cx="41" cy="34" r="1.2" />
        </g>
      </svg>
    </button>
  );
}
