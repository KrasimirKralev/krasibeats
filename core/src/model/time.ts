// Beats are quarter notes from the song start; seconds only appear in take offsets and fades.
import type { Beats } from './types.ts';

/** Positions closer than this are the same place (float noise from repeated edits). */
export const EPS = 1e-6;
/** One tick at 960 PPQ: the shortest clip the core keeps. */
export const MIN_CLIP_BEATS = 1 / 960;

/** Grid steps in beats; T = triplet. */
export const GRIDS = {
  '1/4': 1,
  '1/8': 1 / 2,
  '1/8T': 1 / 3,
  '1/16': 1 / 4,
  '1/16T': 1 / 6,
  '1/32': 1 / 8,
} as const;
export type Grid = keyof typeof GRIDS;

export function secondsPerBeat(tempo: number): number {
  return 60 / tempo;
}

export function beatsToSeconds(beats: Beats, tempo: number): number {
  return (beats * 60) / tempo;
}

export function secondsToBeats(seconds: number, tempo: number): Beats {
  return (seconds * tempo) / 60;
}

export function beatsPerBar(timeSig: [number, number]): Beats {
  return (timeSig[0] * 4) / timeSig[1];
}

/** Bars count from 1 for humans. */
export function barToBeat(bar: number, timeSig: [number, number]): Beats {
  return (bar - 1) * beatsPerBar(timeSig);
}

/** 1-based bar and beat-in-bar (fractional) for a song beat. */
export function beatToBar(beat: Beats, timeSig: [number, number]): { bar: number; beat: number } {
  const perBar = beatsPerBar(timeSig);
  const bar = Math.floor(beat / perBar + EPS);
  const within = clean(beat - bar * perBar);
  return { bar: bar + 1, beat: clean(Math.max(0, within) / (4 / timeSig[1]) + 1) };
}

/** Rounds away float noise (1e-9) and turns -0 into 0, so values survive JSON unchanged. */
export function clean(value: number): number {
  return Math.round(value * 1e9) / 1e9 || 0;
}

/** Local `YYYYMMDD-HHMMSS`, used in take, version and export file names. */
export function fileStamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-` +
    `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

/** Inverse of `fileStamp`; NaN when the text is not a stamp. */
export function parseFileStamp(stamp: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  if (!m) return Number.NaN;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}
