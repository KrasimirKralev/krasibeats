// Fast-changing values (play position, meters) live outside React and are painted by one
// requestAnimationFrame loop, so 30 Hz events never re-render the song.
import type { Beats } from '../../../core/src/model/types.ts';
import { SILENT_DB } from '../../../core/src/model/types.ts';
import type { MetersEvent, TransportEvent } from './types.ts';

export interface LiveTransport extends TransportEvent {
  /** performance.now() when the event arrived. */
  at: number;
}

export interface LoopRange {
  on: boolean;
  start: Beats;
  end: Beats;
}

/** Longest stretch the play line runs on its own without hearing from the engine. */
export const MAX_EXTRAPOLATION_MS = 250;

/** Play position now, running on by tempo between the 30 Hz transport events. */
export function interpolateBeat(
  t: LiveTransport,
  tempo: number,
  loop: LoopRange,
  now: number,
): Beats {
  if (!t.playing && !t.recording) return t.beat;
  const dt = Math.min(Math.max(0, now - t.at), MAX_EXTRAPOLATION_MS) / 1000;
  const beat = t.beat + (dt * tempo) / 60;
  const len = loop.end - loop.start;
  if (t.looping && loop.on && len > 0 && t.beat < loop.end && beat >= loop.end) {
    return loop.start + ((beat - loop.end) % len);
  }
  return beat;
}

/**
 * The play position as the play line, the ruler flag and the readout draw it: the cursor when
 * stopped, the song's position while rolling, never left of bar 1 (a count-in at bar 1 runs
 * through negative beats, where nothing of the song plays).
 */
export function shownBeat(
  t: LiveTransport,
  tempo: number,
  loop: LoopRange,
  now: number,
  cursor: Beats,
): Beats {
  if (!t.playing && !t.recording) return cursor;
  return Math.max(0, interpolateBeat(t, tempo, loop, now));
}

const silent = (): MetersEvent => ({
  inputs: [SILENT_DB, SILENT_DB],
  tracks: {},
  reverb: [SILENT_DB, SILENT_DB],
  master: [SILENT_DB, SILENT_DB],
});

export const live = {
  transport: {
    playing: false,
    recording: false,
    countIn: false,
    looping: false,
    beat: 0,
    at: 0,
  } as LiveTransport,
  tempo: 120,
  timeSig: [4, 4] as readonly [number, number],
  countInBars: 1,
  loop: { on: false, start: 0, end: 0 } as LoopRange,
  meters: silent(),
  metersAt: 0,
};

export function setTransport(ev: TransportEvent, now: number): void {
  live.transport = { ...ev, at: now };
}

export function setMeters(ev: MetersEvent, now: number): void {
  live.meters = ev;
  live.metersAt = now;
}

/** Meters older than this are treated as silence (engine gone quiet). */
const METERS_STALE_MS = 400;

export function meterDb(read: (m: MetersEvent) => number | undefined, now: number): number {
  if (now - live.metersAt > METERS_STALE_MS) return SILENT_DB;
  const v = read(live.meters);
  return typeof v === 'number' && Number.isFinite(v) ? v : SILENT_DB;
}

type Painter = (now: number) => void;
const painters = new Set<Painter>();
let frame = 0;

function loop(now: number): void {
  for (const p of painters) p(now);
  frame = painters.size > 0 ? requestAnimationFrame(loop) : 0;
}

/** Registers a per-frame painter; returns the function that removes it. */
export function addPainter(p: Painter): () => void {
  painters.add(p);
  if (!frame && typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(loop);
  return () => {
    painters.delete(p);
  };
}
