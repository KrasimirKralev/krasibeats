// Markers on the ruler: the name a new one gets, where it lands, and how much of a name shows.
import type { Beats, Marker } from '../../../core/src/model/types.ts';
import { snapBeat } from './snap.ts';

/** MARKER 1, MARKER 2, …: the first number that is free. */
export function nextMarkerName(markers: readonly Pick<Marker, 'name'>[]): string {
  const taken = new Set(markers.map((m) => m.name.trim().toUpperCase()));
  let n = 1;
  while (taken.has(`MARKER ${n}`)) n++;
  return `MARKER ${n}`;
}

/** The marker on this very beat: a second one there would only hide it. */
export function markerAt(markers: readonly Marker[], beat: Beats): Marker | null {
  return markers.find((m) => Math.abs(m.beat - beat) < 1e-6) ?? null;
}

/**
 * Where K puts a marker. Standing still that is the cursor, which was placed there; while the song
 * runs it is the grid line nearest to the play line (with SNAP on), since a key is pressed a
 * little early or late.
 */
export function markerBeat(at: Beats, rolling: boolean, step: Beats, snap: boolean): Beats {
  return Math.max(0, rolling ? snapBeat(at, step, snap) : at);
}

/** Between two names, and the least of a marker that can still be taken hold of, px. */
const GAP = 2;
const LEAST = 12;

/** The width each marker may take, for markers at these places from left to right. */
export function markerRooms(xs: readonly number[]): number[] {
  return xs.map((x, i) => {
    const next = xs[i + 1];
    return next === undefined ? Infinity : Math.max(LEAST, next - x - GAP);
  });
}
