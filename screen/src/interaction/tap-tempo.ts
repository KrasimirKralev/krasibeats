// Tap tempo (T, the TAP button): the beat a hand taps, in beats per minute.
import { isTempo, TEMPO } from '../../../core/src/model/limits.ts';

/** Fewer taps say too little about a pace. */
const TAPS_NEEDED = 4;
/** A pause this long ends the tapping at any pace: the slowest tempo is a tap every 1.5 s. */
const PAUSE_MS = 2000;
const SHORTEST_REST_MS = 600;
/** One gap this much longer or shorter than the ones before it is no loose tap: another pace. */
const OTHER_PACE = 1.5;

const gap = (taps: readonly number[]) => (taps.at(-1)! - taps[0]!) / (taps.length - 1);

/** The taps so far and one more, at `now` ms; a pause or another pace begins them anew. */
export function tapped(taps: readonly number[], now: number): number[] {
  const last = taps.at(-1);
  if (last === undefined || now - last > PAUSE_MS) return [now];
  if (taps.length > 1) {
    const pace = (now - last) / gap(taps);
    if (pace > OTHER_PACE || pace < 1 / OTHER_PACE) return [last, now];
  }
  return [...taps, now];
}

/**
 * The tempo of four taps or more, to a tenth. The line that fits all of them best, so that one
 * loose tap, the last one above all, does not count for more than the others.
 */
export function tapBpm(taps: readonly number[]): number | null {
  const n = taps.length;
  if (n < TAPS_NEEDED) return null;
  const middle = (n - 1) / 2;
  const mean = taps.reduce((sum, t) => sum + t, 0) / n;
  const along = taps.reduce((sum, t, i) => sum + (i - middle) * (t - mean), 0);
  const across = taps.reduce((sum, _, i) => sum + (i - middle) ** 2, 0);
  return Math.round(600_000 / (along / across)) / 10;
}

/** How long after the last tap the hand is taken to rest: the next beat has clearly not come. */
export function restMs(taps: readonly number[]): number {
  if (taps.length < 2) return PAUSE_MS;
  return Math.min(PAUSE_MS, Math.max(SHORTEST_REST_MS, OTHER_PACE * gap(taps)));
}

/** What the window says to the last tap. */
export function tapText(count: number, bpm: number | null): string {
  if (bpm === null) return `Tap the beat: ${TAPS_NEEDED - count} more`;
  if (isTempo(bpm)) return `Tempo ${bpm}: tap on, or stop to set it`;
  const wrong = bpm < TEMPO.min ? 'slow' : 'fast';
  return `${bpm} is too ${wrong}: a tempo is ${TEMPO.min} to ${TEMPO.max}`;
}
