// Grid sizes (Ctrl+1 finer, Ctrl+2 coarser) and snapping (Ctrl+4).
import type { Beats } from '../../../core/src/model/types.ts';
import { beatsPerBar } from './format.ts';

export const GRID_LABELS = ['1/32', '1/16', '1/8', '1/4', '1/2', '1 BAR'] as const;
export const DEFAULT_GRID = 1;

/** Grid step in quarter-note beats; the last entry is a whole bar of the signature. */
export function gridStep(index: number, timeSig: readonly [number, number]): Beats {
  const steps = [0.125, 0.25, 0.5, 1, 2];
  const i = clampGrid(index);
  return i < steps.length ? (steps[i] ?? 0.25) : beatsPerBar(timeSig);
}

export function clampGrid(index: number): number {
  return Math.min(GRID_LABELS.length - 1, Math.max(0, Math.round(index)));
}

export function finer(index: number): number {
  return clampGrid(index - 1);
}

export function coarser(index: number): number {
  return clampGrid(index + 1);
}

export function snapBeat(beat: Beats, step: Beats, on: boolean): Beats {
  if (!on || step <= 0) return beat;
  return Math.round(beat / step) * step;
}

export function floorToStep(beat: Beats, step: Beats): Beats {
  return Math.floor(beat / step + 1e-9) * step;
}
