// Fader and meter scales. The fader curve is the mockup's: ((6 - dB) / 66) ^ 0.6 from the top.
import { SILENT_DB } from '../../../core/src/model/types.ts';

export const FADER_MAX_DB = 6;
export const FADER_MIN_DB = SILENT_DB;
const SPAN = FADER_MAX_DB - FADER_MIN_DB;
const CURVE = 0.6;

/** 0 = top (+6 dB) .. 1 = bottom (-60 dB). */
export function faderPos(db: number): number {
  const v = Math.min(FADER_MAX_DB, Math.max(FADER_MIN_DB, db));
  return Math.min(1, Math.max(0, Math.pow((FADER_MAX_DB - v) / SPAN, CURVE)));
}

export function faderDb(pos: number): number {
  const p = Math.min(1, Math.max(0, pos));
  const db = FADER_MAX_DB - SPAN * Math.pow(p, 1 / CURVE);
  return Math.round(Math.max(FADER_MIN_DB, Math.min(FADER_MAX_DB, db)) * 10) / 10;
}

export const FADER_MARKS = [6, 0, -6, -12, -24, -48] as const;

/** Meter fill 0..1 for a peak in dBFS (a 60 dB window, 0 dBFS = full). */
export function meterLevel(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

/** Colour band of segment i of n when lit, as in the mockup's segs(). */
export function segmentBand(i: number, n: number): 'hi' | 'mid' | 'lo' {
  const f = (i + 1) / n;
  return f > 0.86 ? 'hi' : f > 0.68 ? 'mid' : 'lo';
}

/** Lit segments for a level (segment i lights when (i + 1) / n <= level). */
export function litSegments(level: number, n: number): number {
  return Math.max(0, Math.min(n, Math.floor(level * n + 1e-9)));
}

/** Peak meters fall at this rate between engine updates. */
export const METER_FALL_DB_PER_S = 36;

export function decayed(shown: number, incoming: number, dtSeconds: number): number {
  const fallen = shown - METER_FALL_DB_PER_S * dtSeconds;
  return Math.max(incoming, fallen, FADER_MIN_DB);
}
