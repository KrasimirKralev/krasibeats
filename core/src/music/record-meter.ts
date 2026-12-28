// The time signature of a record, told by its kicks and snares alone: they come back a bar later.
// That finds out when a record in 7/8 was counted in 4/4. Pure.
import type { Bars } from './drum-bars.ts';
import { beatLine } from './drum-beats.ts';
import type { Count, HeardHit } from './drum-beats.ts';

export type TimeSig = Count['timeSig'];

/** The time signatures a record is tried in when it does not fit the one of the song. */
export const METERS: readonly TimeSig[] = [
  [4, 4],
  [3, 4],
  [5, 4],
  [7, 8],
];

/** Kick and snare; hats come back after every beat, so they say nothing about the bar. */
const TELLING = [0, 1];
/** A hit is there again when one of the same drum falls this near (s). */
const NEAR = 0.035;
/** Fewer hits of a drum say nothing. */
const ENOUGH = 16;

/** Whether one of `times`, in order, is near `time`. */
function isNear(times: readonly number[], time: number): boolean {
  let [low, high] = [0, times.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! < time - NEAR) low = middle + 1;
    else high = middle;
  }
  return (times[low] ?? Infinity) <= time + NEAR;
}

/**
 * How many of the kicks and snares are there again one bar later: 1 for all of them, 0 for as many
 * as by chance; null when there are too few of them.
 */
export function comingBack(hits: readonly HeardHit[], { times, perBar }: Bars): number | null {
  const { place, moment } = beatLine(times);
  const shares = TELLING.flatMap((curve) => {
    const own = hits.filter((h) => h.curve === curve).map((h) => h.time);
    const [first = 0, last = 0] = [own[0], own.at(-1)];
    const later = own.map((time) => moment(place(time) + perBar)).filter((time) => time <= last);
    if (later.length < ENOUGH) return [];
    const back = later.filter((time) => isNear(own, time)).length / later.length;
    const chance = Math.min(0.9, (2 * NEAR * own.length) / (last - first));
    return [(back - chance) / (1 - chance)];
  });
  return shares.length ? shares.reduce((a, share) => a + share, 0) / shares.length : null;
}

/** When fewer come back, the bar that was counted is none of the record. */
const RARELY = 0.3;
/** When this many come back, a bar is one. */
const OFTEN = 0.45;

/** Whether the drums do not come back bar by bar as they were counted. */
export const isDoubtful = (hits: readonly HeardHit[], bars: Bars): boolean =>
  (comingBack(hits, bars) ?? 1) < RARELY;

/** The time signature whose bars the drums come back after, of those they were counted in. */
export function meterOfRecord(
  hits: readonly HeardHit[],
  counted: readonly { timeSig: TimeSig; bars: Bars | null }[],
): TimeSig | null {
  let [best, most]: [TimeSig | null, number] = [null, OFTEN];
  for (const { timeSig, bars } of counted) {
    const back = bars ? (comingBack(hits, bars) ?? 0) : 0;
    if (back >= most) [best, most] = [timeSig, back];
  }
  return best;
}
