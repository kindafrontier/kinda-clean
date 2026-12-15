import { type Health, type RunningApp } from "./api";

export type Sample = Health & { time: string };

export const memoryLabels = {
  normal: "Normal",
  warning: "Running low",
  critical: "Very low",
};

export function roundedUse(sample: Sample) {
  const n = sample.cpu_percent;
  return n != null && Number.isFinite(n) && n >= 0 && n <= 100
    ? Math.round(n)
    : null;
}

// ps reports recent use per core. Never add that to the system sample,
// which covers a different interval and already includes background work.
export function appShare(app: RunningApp, sample: Sample) {
  return sample.logical_cpus && sample.logical_cpus > 0
    ? Math.min(100, app.cpu / sample.logical_cpus)
    : null;
}

export function advice(sample: Sample) {
  const use = roundedUse(sample);
  const pressure = sample.memory_pressure;
  const low = pressure === "warning" || pressure === "critical";
  const busy = use !== null && use >= 80;
  const order =
    !low && (busy || !pressure) && sample.logical_cpus ? "cpu" : "memory";
  const apps = [...(sample.apps ?? [])].sort((a, b) => b[order] - a[order]);
  const first = apps[0];
  if (low) {
    const target = first && first.memory >= 500_000_000 ? first.name : null;
    return {
      title: pressure === "critical" ? "Memory is" : "Memory is running",
      emphasis: pressure === "critical" ? "very low." : "low.",
      tip: target
        ? "If you’re done with " +
          target +
          ", save your work and quit it. Then check again."
        : "Save your work, close apps or tabs you’re done with, then check again.",
      order,
      apps,
    };
  }
  if (busy) {
    const target =
      first && (appShare(first, sample) ?? 0) >= 10 ? first.name : null;
    return {
      title: "Your Mac is",
      emphasis: "busy.",
      tip: target
        ? "Switch to " +
          target +
          " to see what’s running. Let it finish or pause the work, then check again."
        : "If you’re waiting on a big task, let it finish and check again. Activity Monitor can show what’s running in the background.",
      order,
      apps,
    };
  }
  if (use === null || !pressure)
    return {
      title: "Some readings are",
      emphasis: "missing.",
      tip: "Check again or open Activity Monitor for a closer look.",
      order,
      apps,
    };
  return use < 50
    ? {
        title: "Plenty of room",
        emphasis: "to work.",
        tip: "Processor use is low and memory looks good. You can leave your apps open.",
        order,
        apps,
      }
    : {
        title: "Your Mac is",
        emphasis: "at work.",
        tip: "Memory looks good. If things feel slow, let big tasks finish and check again.",
        order,
        apps,
      };
}

export function change(before: Sample, now: Sample) {
  const old = roundedUse(before),
    next = roundedUse(now);
  const pieces: string[] = [];
  const a = before.memory_pressure,
    b = now.memory_pressure;
  if (a && b && a !== b) {
    pieces.push(
      b === "normal"
        ? "Memory is back to normal."
        : b === "critical"
          ? "Memory is now very low."
          : a === "critical"
            ? "Memory improved but is still low."
            : "Memory is now running low.",
    );
  }
  if (old !== null && next !== null) {
    pieces.push(
      old === next
        ? "Processor use stayed at " + next + "%."
        : "Processor use " +
            (next > old ? "rose" : "fell") +
            " from " +
            old +
            "% to " +
            next +
            "%.",
    );
  }
  return pieces.join(" ");
}
