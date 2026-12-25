// With both hands on the guitar the player cannot watch the input meters, so an input that
// goes over lights a CLIP that stays until it is cleared, and a take that went over says so when
// it stops. The `meters` event's `inputs` are the true sample peak since the last report.
import type { Song } from '../../../core/src/model/types.ts';
import { formatDb } from './format.ts';

/** A peak at or over this dBFS lights CLIP: 0.5 dB short of full scale, like a hardware over. */
export const CLIP_DB = -0.5;

/** The highest peak each input reached since it was last cleared, null while it is dark. */
export type ClipPeaks = readonly [number | null, number | null];
export const NO_CLIP: ClipPeaks = [null, null];

const over = (db: number | undefined): db is number => Number.isFinite(db) && db! >= CLIP_DB;

/** Latches a new over and raises a lit peak; the same object back when nothing changes. */
export function latchClips(lit: ClipPeaks, inputs: readonly (number | undefined)[]): ClipPeaks {
  const latch = (i: 0 | 1) => {
    const db = inputs[i];
    const was = lit[i];
    return over(db) && (was === null || db > was) ? db : was;
  };
  const in1 = latch(0);
  const in2 = latch(1);
  return in1 === lit[0] && in2 === lit[1] ? lit : [in1, in2];
}

export function clearClip(lit: ClipPeaks, input: 0 | 1): ClipPeaks {
  if (lit[input] === null) return lit;
  return input === 0 ? [null, lit[1]] : [lit[0], null];
}

/**
 * What a recording that went over keeps for its toast: per input, the peak and the track. One
 * recording is one take number: loop passes are takes inside that one clip, never new numbers.
 */
export interface TakeClips {
  readonly peaks: ClipPeaks;
  readonly names: readonly [string | null, string | null];
  readonly take: number | null;
}
export const NO_TAKE_CLIPS: TakeClips = { peaks: NO_CLIP, names: [null, null], take: null };

/** The take's track on IN 1 and on IN 2, as the core records them (an old `in12` is IN 1). */
export function takeInputNames(
  song: Song,
  trackIds: readonly string[],
): [string | null, string | null] {
  const on = (input: 'in1' | 'in2') =>
    song.tracks.find((t) => {
      const s = song.session.tracks[t.id];
      return (
        trackIds.includes(t.id) && (s?.input === input || (input === 'in1' && s?.input === 'in12'))
      );
    })?.name ?? null;
  return [on('in1'), on('in2')];
}

/** Adds one meters report to the take's account; inputs the take does not record are left out. */
export function noteTakeClips(
  acc: TakeClips,
  inputs: readonly number[],
  names: readonly [string | null, string | null],
  takeNumber: number,
): TakeClips {
  const peaks = latchClips(
    acc.peaks,
    [0, 1].map((i) => (names[i] === null ? undefined : inputs[i])),
  );
  if (peaks === acc.peaks) return acc;
  return {
    peaks,
    names: [
      peaks[0] === null ? null : (acc.names[0] ?? names[0]),
      peaks[1] === null ? null : (acc.names[1] ?? names[1]),
    ],
    take: acc.take ?? takeNumber,
  };
}

/** The toast when a recording that went over stops, or null for a clean one. */
export function takeClipText(acc: TakeClips): string | null {
  if (acc.take === null) return null;
  const said = ([0, 1] as const).flatMap((i) => {
    const db = acc.peaks[i];
    return db === null ? [] : [{ who: `${acc.names[i]} (IN ${i + 1})`, db: formatDb(db) }];
  });
  // The first input says "peaked at", a second one only "at": one sentence, not two.
  const what = said.map((s, n) => `${s.who} ${n === 0 ? 'peaked at' : 'at'} ${s.db} dB`).join(', ');
  return `Take ${acc.take} may be clipped: ${what}`;
}
