// Alt+← and Alt+→: the chosen clips a little earlier or later. What one press adds, where the song
// stops it, and the words for how far the clips have gone and what they cover.
import type { Beats } from '../../../core/src/model/types.ts';
import type { Landing } from './drag.ts';

/** What Alt+Shift+← and Alt+Shift+→ move by. */
const FINE_SECONDS = 0.01;
/** Less than this is no move: what adding and taking away floats leaves behind. */
const NOTHING = 1e-6;

/** What one press moves the clips by: a step of the grid, or 10 ms at the song's tempo. */
export function nudgeStep(dir: -1 | 1, fine: boolean, grid: Beats, tempo: number): Beats {
  return dir * (fine ? (FINE_SECONDS * tempo) / 60 : grid);
}

/** The distance after one more press; the earliest clip of the group stops at bar 1. */
export function nudged(delta: Beats, step: Beats, earliest: Beats): Beats {
  const to = Math.max(delta + step, -earliest);
  return Math.abs(to) < NOTHING ? 0 : to;
}

/** A clip that is not chosen, and which part of it comes to lie under the nudged ones. */
export interface Covered {
  clipId: string;
  part: 'start' | 'end' | 'middle' | 'all';
}

/**
 * What the chosen clips, `delta` beats from their places, lie on: the core cuts that away, as it
 * does under a dragged clip.
 */
export function coveredBy(
  places: readonly Landing[],
  clipIds: readonly string[],
  delta: Beats,
): Covered[] {
  const moved = places.filter((p) => clipIds.includes(p.clipId));
  return places.flatMap((p) => {
    if (clipIds.includes(p.clipId)) return [];
    const end = p.start + p.length;
    const over = moved
      .map((m) => ({ ...m, start: m.start + delta, end: m.start + delta + m.length }))
      .filter((m) => m.trackId === p.trackId)
      .filter((m) => m.start < end - NOTHING && m.end > p.start + NOTHING);
    if (over.length === 0) return [];
    const start = over.some((m) => m.start <= p.start + NOTHING);
    const rest = over.some((m) => m.end >= end - NOTHING);
    const part = start && rest ? 'all' : start ? 'start' : rest ? 'end' : 'middle';
    return [{ clipId: p.clipId, part }];
  });
}

const PART = { start: 'the start of ', end: 'the end of ', middle: 'a part of ', all: '' };

/** "covers the end of LEAD TAKE 1", "cover parts of 2 clips"; empty: nothing is covered. */
export function coverText(
  covered: readonly Covered[],
  nameOf: (clipId: string) => string,
  one: boolean,
): string {
  const [first] = covered;
  if (!first) return '';
  const covers = one ? 'covers' : 'cover';
  if (covered.length === 1) return `${covers} ${PART[first.part]}${nameOf(first.clipId)}`;
  const whole = covered.every((c) => c.part === 'all');
  return `${covers} ${whole ? '' : 'parts of '}${covered.length} clips`;
}

/** "3 × 1/16 later", "1 bar earlier", "20 ms later". Not a whole step: in milliseconds. */
export function shiftText(
  delta: Beats,
  grid: { step: Beats; label: string },
  tempo: number,
  fine: boolean,
): string {
  const way = delta < 0 ? 'earlier' : 'later';
  const steps = Math.abs(delta) / grid.step;
  const n = Math.round(steps);
  if (fine || n === 0 || Math.abs(steps - n) > NOTHING)
    return `${Math.round((Math.abs(delta) * 60_000) / tempo)} ms ${way}`;
  if (grid.label === '1 BAR') return `${n} ${n === 1 ? 'bar' : 'bars'} ${way}`;
  return `${n === 1 ? '' : `${n} × `}${grid.label} ${way}`;
}
