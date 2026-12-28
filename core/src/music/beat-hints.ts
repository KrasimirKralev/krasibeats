// What a second network (audio/dsp/beat-net.ts) hears in a few pieces of a record: where beats and
// where bars begin. The drums alone say well where the beats are, but not which one is the first of
// the bar or whether every second one was meant; melody and chords do, and that network listens to
// them. Here a count of the beats is held against what it heard. Pure.

/** Frames a second. */
export const HINTS_A_SECOND = 50;

export interface BeatHints {
  /** Seconds of its first frame. */
  start: number;
  /** `[2 * frame]` the log-odds of a beat there, `[2 * frame + 1]` of the first beat of a bar. */
  said: Float32Array;
}

/** At its two ends a piece was heard with nothing around it (frames). */
const EDGE = 6;
/** A beat lies this close to the one that was heard (s), and is looked for in so many frames. */
const NEAR = 0.07;
const AROUND = 2;
/** Fewer than this say nothing about the tempo. */
const ENOUGH = 4;

/** The logarithm of how likely it is, from the log-odds. */
const likely = (odds: number) => -Math.log1p(Math.exp(-odds));

/** The moments (s) at which one of the two was heard, the highest frame of each. */
function peaks({ start, said }: BeatHints, kind: 0 | 1): { time: number; odds: number }[] {
  const found: { time: number; odds: number }[] = [];
  const frames = said.length / 2;
  const at = (i: number) => said[2 * i + kind] ?? -Infinity;
  for (let i = EDGE; i < frames - EDGE; i++) {
    const odds = at(i);
    if (odds <= 0) continue;
    let top = true;
    for (let j = i - 3; j <= i + 3; j++) if (at(j) > odds || (at(j) === odds && j < i)) top = false;
    if (top) found.push({ time: start + i / HINTS_A_SECOND, odds });
  }
  return found;
}

/** How well a count goes together with what was heard: 0 at best, else below. */
export type Agreement = (beats: readonly number[], firsts: readonly number[]) => number;

/**
 * Compares counts with the pieces: a beat where none was heard speaks against a count, and so does
 * one that was heard and is not counted, each as much as the network was sure. The same for the
 * first beats of the bars. Null when the network heard next to nothing.
 */
export function agreementWith(pieces: readonly BeatHints[]): Agreement | null {
  const kinds = ([0, 1] as const).map((kind) => {
    const heard = pieces.flatMap((piece) => peaks(piece, kind));
    return { kind, heard };
  });
  const used = kinds.filter(({ heard }) => heard.length >= ENOUGH);
  if (used.length === 0) return null;
  const against = (
    kind: 0 | 1,
    heard: { time: number; odds: number }[],
    times: readonly number[],
  ) => {
    let sum = 0;
    for (const { start, said } of pieces) {
      const last = said.length / 2 - EDGE;
      for (const time of times) {
        const frame = Math.round((time - start) * HINTS_A_SECOND);
        if (frame < EDGE || frame >= last) continue;
        let odds = -Infinity;
        for (let i = frame - AROUND; i <= frame + AROUND; i++)
          odds = Math.max(odds, said[2 * i + kind]!);
        sum += likely(odds);
      }
    }
    let next = 0;
    for (const { time, odds } of heard) {
      while (next < times.length && times[next]! < time - NEAR) next++;
      if (!(times[next]! <= time + NEAR)) sum += likely(-odds);
    }
    return sum / heard.length;
  };
  return (beats, firsts) =>
    used.reduce((sum, { kind, heard }) => sum + against(kind, heard, kind ? firsts : beats), 0);
}
