// What a change did to a song: which beats it touched (the agent's PLAY IT focus), and the clip it
// took away.
import { clipEnd } from './lookup.ts';
import type { Clip, Song } from './types.ts';

export interface Span {
  start: number;
  end: number;
}

function clipsById(song: Song): Map<string, Clip> {
  const map = new Map<string, Clip>();
  for (const track of song.tracks) for (const clip of track.clips) map.set(clip.id, clip);
  return map;
}

/** A clip that is whole gone: deleted, joined, or covered by another one from end to end. */
export function goneClip(before: Song, after: Song): Clip | undefined {
  const left = clipsById(after);
  return before.tracks.flatMap((track) => track.clips).find((clip) => !left.has(clip.id));
}

export function touchedSpan(before: Song, after: Song): Span | null {
  let start = Infinity;
  let end = -Infinity;
  const add = (from: number, to: number) => {
    start = Math.min(start, from);
    end = Math.max(end, to);
  };
  const a = clipsById(before);
  const b = clipsById(after);
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id);
    const y = b.get(id);
    if (x && y && JSON.stringify(x) === JSON.stringify(y)) continue;
    if (x) add(x.start, clipEnd(x));
    if (y) add(y.start, clipEnd(y));
  }
  const ma = new Map(before.markers.map((m) => [m.id, m]));
  const mb = new Map(after.markers.map((m) => [m.id, m]));
  for (const id of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(id);
    const y = mb.get(id);
    if (x && y && x.beat === y.beat && x.name === y.name) continue;
    if (x) add(x.beat, x.beat);
    if (y) add(y.beat, y.beat);
  }
  return Number.isFinite(start) ? { start, end } : null;
}

export function mergeSpans(a: Span | undefined, b: Span | null): Span | undefined {
  if (!b) return a;
  if (!a) return b;
  return { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) };
}
