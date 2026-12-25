// Text for positions, times, levels and parameter values, the way the mockup prints them.
import type { ParamSpec } from '../../../core/src/model/effects.ts';
import type { Beats } from '../../../core/src/model/types.ts';

/** "1 track", "5 tracks". */
export function counted(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/** Quarter notes per bar for a time signature such as [6, 8]. */
export function beatsPerBar(timeSig: readonly [number, number]): number {
  return (timeSig[0] * 4) / timeSig[1];
}

/** 1-based bar, beat (of the signature's unit) and sixteenth. */
export function barBeatSixteenth(
  beat: Beats,
  timeSig: readonly [number, number],
): [number, number, number] {
  const perBar = beatsPerBar(timeSig);
  const unit = 4 / timeSig[1];
  // A hair of tolerance so 95.99999 from float math still reads as bar 25.
  const b = Math.max(0, beat) + 1e-6;
  const bar = Math.floor(b / perBar);
  const inBar = b - bar * perBar;
  const beatIndex = Math.floor(inBar / unit);
  const sixteenth = Math.floor((inBar - beatIndex * unit) / 0.25);
  return [bar + 1, beatIndex + 1, sixteenth + 1];
}

export function formatBarBeat(beat: Beats, timeSig: readonly [number, number]): string {
  return barBeatSixteenth(beat, timeSig).join('.');
}

export function barNumber(beat: Beats, timeSig: readonly [number, number]): number {
  return Math.floor(Math.max(0, beat) / beatsPerBar(timeSig) + 1e-6) + 1;
}

/**
 * The bars a stretch lies in: "bar 5", "bars 5–9". It stops at `end`, so the bar that starts there
 * is not in it.
 */
export function barSpan(start: Beats, end: Beats, timeSig: readonly [number, number]): string {
  const first = barNumber(start, timeSig);
  const last = barNumber(Math.max(start, end - 1e-3), timeSig);
  return first === last ? `bar ${first}` : `bars ${first}–${last}`;
}

export function beatsToSeconds(beats: Beats, tempo: number): number {
  return (beats * 60) / tempo;
}

/** mm:ss.mmm (h:mm:ss.mmm past an hour). */
export function formatTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rest = ms % 1000;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  const mmm = String(rest).padStart(3, '0');
  return h > 0 ? `${h}:${mm}:${ss}.${mmm}` : `${mm}:${ss}.${mmm}`;
}

export function formatDb(db: number): string {
  if (db <= -60) return '-INF';
  return (Math.round(db * 10) / 10).toFixed(1);
}

export function formatPan(pan: number): string {
  const p = Math.round(pan * 100);
  if (p === 0) return 'C';
  return p < 0 ? `L${-p}` : `R${p}`;
}

export function formatParam(value: number, spec: ParamSpec): string {
  switch (spec.unit) {
    case 'Hz':
      return value >= 1000
        ? `${(value / 1000).toFixed(value >= 10_000 ? 1 : 2)} kHz`
        : `${Math.round(value)} Hz`;
    case 'dB':
      return `${(Math.round(value * 10) / 10).toFixed(1)} dB`;
    case 'ms':
      return value < 10 ? `${value.toFixed(1)} ms` : `${Math.round(value)} ms`;
    case '%':
      return `${Math.round(value)}%`;
    case ':1':
      return `${value.toFixed(1)}:1`;
    case 'q':
      return value.toFixed(2);
    default:
      return String(Math.round(value * 100) / 100);
  }
}
