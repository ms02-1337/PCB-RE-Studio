// Generated record ids. A detached panel window (docs/decisions/0017) runs
// the same store mutators optimistically and forwards each call to the main
// window, which replays it on the authoritative document. Both sides must end
// up with the same ids, so a call records the ids it generated and the replay
// consumes them in order instead of minting fresh ones.

let counter = 0;
let recording: string[] | null = null;
let presets: string[] | null = null;

export function uid(prefix: string): string {
  if (presets && presets.length) return presets.shift()!;
  counter += 1;
  const id = `${prefix}-${counter}-${Math.random().toString(36).slice(2, 8)}`;
  recording?.push(id);
  return id;
}

/** Runs `run`, recording every id it generates, in call order. */
export function recordingIds<T>(run: () => T): { result: T; ids: string[] } {
  const outer = recording;
  const ids: string[] = [];
  recording = ids;
  try {
    return { result: run(), ids };
  } finally {
    recording = outer;
  }
}

/** Runs `run` with the ids of an earlier recording consumed in order: extra
 * calls mint fresh ids, unused presets are dropped. */
export function withPresetIds<T>(ids: readonly string[], run: () => T): T {
  const outer = presets;
  presets = [...ids];
  try {
    return run();
  } finally {
    presets = outer;
  }
}
