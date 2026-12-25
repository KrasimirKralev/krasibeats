// QUANTIZE in the drum grid: its grids in the window's words, and what became of the hits.
import { EPS, GRIDS, type Grid } from '../../../core/src/model/time.ts';
import type { DrumClip } from '../../../core/src/model/types.ts';

/** Every grid the core knows, in its order: the type asks for a new one's words. */
export const GRID_WORDS: Record<Grid, string> = {
  '1/4': '1/4',
  '1/8': '1/8',
  '1/8T': '1/8 TRIPLET',
  '1/16': '1/16',
  '1/16T': '1/16 TRIPLET',
  '1/32': '1/32',
};

/**
 * How many hits the core leaves as they were played: the nearest line of one played just before
 * the end is the first of what comes next, and there is no hit beyond the clip.
 */
export function staysAtEnd(clip: Pick<DrumClip, 'start' | 'length' | 'notes'>, grid: Grid): number {
  const step = GRIDS[grid];
  const end = clip.start + clip.length - EPS;
  return clip.notes.filter((n) => Math.round((clip.start + n.beat) / step) * step >= end).length;
}

/** `dropped`: of two hits of one drum on one line the core keeps the louder. `stay`: staysAtEnd. */
export function quantizeText(grid: Grid, moved: number, dropped: number, stay = 0): string {
  const late = `${stay} just before the end ${stay === 1 ? 'stays' : 'stay'}`;
  if (moved === 0)
    return stay > 0
      ? `No hit moved: ${late}`
      : `Every hit is on the ${GRID_WORDS[grid]} grid already`;
  const what = `${moved} ${moved === 1 ? 'hit' : 'hits'} moved`;
  const met = dropped > 0 ? `, ${dropped} dropped where two met` : '';
  const left = stay > 0 ? `, ${late}` : '';
  return `Quantized to ${GRID_WORDS[grid]}: ${what}${met}${left} · CTRL+Z undoes it`;
}
