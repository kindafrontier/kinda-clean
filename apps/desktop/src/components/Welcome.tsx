import { useState } from "react";
import { ArrowRight, AudioLines, ChevronLeft, CircleHelp } from "lucide-react";
import { CareIcon, type SymbolName } from "./CareArtwork";
import { Dialog } from "./Dialog";
import { cue, sound, updateSound } from "../lib/sound";

const steps: { icon: SymbolName; title: string; body: string }[] = [
  {
    icon: "cleanup",
    title: "Scan your Mac.",
    body: "Review caches, busy apps, security settings, installed apps and duplicate downloads.",
  },
  {
    icon: "protection",
    title: "Ask your agent.",
    body: "Review the summary before sharing. It excludes file names, paths and contents.",
  },
  {
    icon: "activity",
    title: "Find the slowdown.",
    body: "Compare snapshots in Performance. Choose which apps to quit when you clean up.",
  },
  {
    icon: "downloads",
    title: "Make room for a project.",
    body: "Find large folders in Space Explorer. Preview a backup before transferring.",
  },
];
export function Welcome({ close }: { close: () => void }) {
  const [i, set] = useState(0);
  const { icon, title, body } = steps[i];
  return (
    <Dialog title="Welcome to kinda clean." busy={false} cancel={close}>
      <div className="tour">
        <div key={i} className="tour-chapter">
          <CareIcon name={icon} />
          <span className="small">
            {i + 1} of {steps.length}
          </span>
          <h2>{title}</h2>
          <p>{body}</p>
        </div>
        <div className="line">
          <button className="btn" onClick={close}>
            {i === steps.length - 1 ? "Close" : "Skip tour"}
          </button>
          {i > 0 && (
            <button
              className="btn push"
              aria-label="Previous tip"
              aria-describedby="tip-previous"
              onClick={() => {
                cue("move");
                set(i - 1);
              }}
            >
              <ChevronLeft size={16} />
              <span id="tip-previous" role="tooltip" className="tooltip">
                Previous tip
              </span>
            </button>
          )}
          <button
            className={"btn primary " + (i ? "" : "push")}
            onClick={() => {
              if (i === steps.length - 1) close();
              else {
                cue("move");
                set(i + 1);
              }
            }}
          >
            {i === steps.length - 1 ? "Got it" : "Next"}{" "}
            <ArrowRight size={16} />
          </button>
        </div>
      </div>
    </Dialog>
  );
}
export function SoundControls({ tour }: { tour: () => void }) {
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState({ ...sound });
  function change(next: Partial<typeof sound>) {
    updateSound(next);
    setPrefs({ ...sound });
  }
  return (
    <>
      <button
        className={"theme sound-toggle" + (prefs.music ? " playing" : "")}
        aria-label="Sound and tour"
        aria-describedby="tip-sound"
        onClick={() => setOpen(true)}
      >
        <AudioLines size={18} />
        <span id="tip-sound" role="tooltip" className="tooltip">
          Sound and tour
        </span>
      </button>
      {open && (
        <Dialog
          title="Sound and tour"
          busy={false}
          cancel={() => setOpen(false)}
        >
          <div className="audio-controls">
            <label>
              <span>
                Desert at dusk<small>Original ambient music</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={prefs.music}
                onChange={(e) => change({ music: e.target.checked })}
              />
            </label>
            <label>
              <span>
                Sound effects
                <small>One soft note when cleanup finishes</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={prefs.effects}
                onChange={(e) => change({ effects: e.target.checked })}
              />
            </label>
            <label>
              Volume
              <input
                aria-label="Volume"
                type="range"
                min="0"
                max="100"
                value={Math.round(prefs.volume * 100)}
                onChange={(e) =>
                  change({ volume: Number(e.target.value) / 100 })
                }
              />
              {Math.round(prefs.volume * 100)}%
            </label>
          </div>
          <div className="line">
            <button
              className="btn"
              onClick={() => {
                setOpen(false);
                tour();
              }}
            >
              <CircleHelp size={16} />
              Take the tour
            </button>
            <button className="btn push primary" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
