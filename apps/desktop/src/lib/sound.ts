import { preference, remember } from "./preferences";
// Original score. Schedule one bar at a time, and disconnect the entire music
// bus on pause so no scheduled notes can bleed into a later playback.
type Cue = "finish" | "start" | "done" | "move" | "hop" | "intro";
const cues: Record<Cue, number[]> = {
  start: [62, 69],
  done: [74],
  finish: [76],
  move: [74],
  hop: [81, 86],
  intro: [62, 69, 76, 78],
};
const bars = [
  [38, 57, 62, 66, 76, 81],
  [33, 57, 61, 64, 74, 73],
  [35, 54, 59, 62, 69, 76],
  [31, 55, 59, 62, 74, 69],
  [38, 54, 57, 64, 78, 81],
  [42, 57, 61, 66, 76, 73],
  [31, 55, 59, 66, 71, 74],
  [33, 52, 57, 62, 69, 64],
];
export const sound = {
  music: preference("audio.music") === "true",
  effects: preference("audio.effects") === "true",
  volume: Number(preference("audio.level") ?? 0.32),
};
let ctx: AudioContext | undefined,
  master: GainNode | undefined,
  bus: GainNode | undefined,
  effect: GainNode | undefined,
  timer: number | undefined;
function note(
  out: GainNode,
  pitch: number,
  time: number,
  gain: number,
  attack: number,
  duration: number,
) {
  const ac = out.context;
  const voice = ac.createOscillator(),
    env = ac.createGain();
  voice.frequency.value = 440 * Math.pow(2, (pitch - 69) / 12);
  env.gain.setValueAtTime(0, time);
  env.gain.linearRampToValueAtTime(gain, time + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  voice.connect(env).connect(out);
  voice.start(time);
  voice.stop(time + duration + 0.01);
}
function playMusic() {
  if (!ctx || !master || bus || !sound.music || document.hidden) return;
  bus = ctx.createGain();
  bus.connect(master);
  let next = ctx.currentTime + 0.08,
    index = 0;
  const schedule = () => {
    if (!ctx || !bus) return;
    const t = Math.max(next, ctx.currentTime + 0.03);
    const [root, a, b, c, d, e] = bars[index++ % bars.length];
    note(bus, root, t, 0.15, 0.6, 6);
    [a, b, c].forEach((pitch, i) =>
      note(bus!, pitch, t + i * 0.09, 0.054, 0.86, 6.8),
    );
    [d, e].forEach((pitch, i) => {
      const start = t + (i ? 2.7 : 1.2);
      note(bus!, pitch, start, 0.053, 0.009, 2.9);
      note(bus!, pitch + 12, start, 0.011, 0.006, 0.7);
      note(bus!, pitch, start + 0.45, 0.013, 0.04, 2.4);
    });
    next = t + 4.8;
    timer = window.setTimeout(schedule, (next - ctx.currentTime - 0.25) * 1000);
  };
  schedule();
}
function stopMusic() {
  window.clearTimeout(timer);
  if (bus && ctx) {
    const old = bus;
    old.gain.setTargetAtTime(0, ctx.currentTime, 0.032);
    window.setTimeout(() => old.disconnect(), 220);
    bus = undefined;
  }
}
export function unlock() {
  if (!window.AudioContext || (!sound.music && !sound.effects)) return;
  try {
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.gain.value = sound.volume;
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    playMusic();
  } catch {
    /* Audio is optional on machines without an output device. */
  }
}
function stopEffect() {
  if (!effect || !ctx) return;
  const old = effect;
  effect = undefined;
  old.gain.setTargetAtTime(0, ctx.currentTime, 0.014);
  window.setTimeout(() => old.disconnect(), 100);
}
export function cue(key: Cue) {
  if (!ctx || !master || !sound.effects || document.hidden) return;
  stopEffect();
  const out = ctx.createGain();
  effect = out;
  out.connect(master);
  const time = ctx.currentTime;
  if (key === "finish") {
    note(out, cues.finish[0], time, 0.064, 0.018, 0.94);
    return;
  }
  cues[key].forEach((pitch, i) => {
    const t = time + i * (key === "intro" ? 0.19 : 0.104);
    note(
      out,
      pitch,
      t,
      key === "move" ? 0.032 : 0.065,
      0.009,
      key === "intro" ? 1.9 : 0.68,
    );
    note(out, pitch + 12, t, 0.014, 0.006, 0.37);
  });
}
export function updateSound(next: Partial<typeof sound>) {
  Object.assign(sound, next);
  remember("audio.effects", String(sound.effects));
  remember("audio.music", String(sound.music));
  remember("audio.level", String(sound.volume));
  if (!sound.music) stopMusic();
  if (!sound.effects) stopEffect();
  unlock();
  if (ctx && master)
    master.gain.setTargetAtTime(sound.volume, ctx.currentTime, 0.02);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopMusic();
    stopEffect();
    void ctx?.suspend().catch(() => {});
  } else if (ctx) unlock();
});
