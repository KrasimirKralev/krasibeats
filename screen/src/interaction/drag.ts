// Math for mouse gestures on the song: hit zones on a clip, move and trim previews, track reorder.
import type { Beats, Clip, Song, Track } from '../../../core/src/model/types.ts';
import { findClip } from './selection.ts';
import { floorToStep, snapBeat } from './snap.ts';

export const LANE_H = 85;
export const CLIP_INSET = 8;
export const EDGE_ZONE = 12;
export const DRAG_THRESHOLD = 4;
/** Shortest clip a trim may leave when snap is off (a 1/64 note). */
export const MIN_CLIP_BEATS = 1 / 16;

export type ClipZone = 'start' | 'end' | 'bar' | 'body';

/**
 * Which part of a clip the pointer is on. Edges are 12 px but never more than a third of the clip,
 * so a sliver of a clip can still be grabbed by its bar and moved.
 */
export function clipZone(xInClip: number, width: number, yInClip: number, barH: number): ClipZone {
  const edge = Math.min(EDGE_ZONE, width / 3);
  if (xInClip <= edge) return 'start';
  if (xInClip >= width - edge) return 'end';
  return yInClip <= barH ? 'bar' : 'body';
}

export function passedThreshold(dx: number, dy: number, threshold = DRAG_THRESHOLD): boolean {
  return Math.abs(dx) >= threshold || Math.abs(dy) >= threshold;
}

/** How far a drag went past the threshold, either way: nothing for a click with a shaking hand. */
export function pastThreshold(d: number, threshold = DRAG_THRESHOLD): number {
  return Math.sign(d) * Math.max(0, Math.abs(d) - threshold);
}

/**
 * Beats to move a group of clips: the grabbed clip's new start lands on the grid (when snap is on)
 * and no clip of the group goes before bar 1.
 */
export function moveDelta(
  grabbedStart: Beats,
  rawDelta: Beats,
  groupMinStart: Beats,
  step: Beats,
  snap: boolean,
): Beats {
  const target = snapBeat(grabbedStart + rawDelta, step, snap);
  return Math.max(target - grabbedStart, -groupMinStart);
}

/** New beat for the dragged edge, kept inside the clip's other edge and after bar 1. */
export function trimEdge(
  clip: Pick<Clip, 'start' | 'length'>,
  edge: 'start' | 'end',
  pointerBeat: Beats,
  step: Beats,
  snap: boolean,
): Beats {
  const end = clip.start + clip.length;
  const minLen = snap ? Math.min(step, clip.length) : MIN_CLIP_BEATS;
  const to = snapBeat(pointerBeat, step, snap);
  if (edge === 'start') return Math.min(Math.max(0, to), end - minLen);
  return Math.max(to, clip.start + minLen);
}

/** Clip as it will look after a trim to `to`. */
export function trimmedSpan(
  clip: Pick<Clip, 'start' | 'length'>,
  edge: 'start' | 'end',
  to: Beats,
): { start: Beats; length: Beats } {
  const end = clip.start + clip.length;
  return edge === 'start'
    ? { start: to, length: end - to }
    : { start: clip.start, length: to - clip.start };
}

/** A drag on the song: clips moved by `delta` (maybe to another track), or a clip edge moved. */
export type Preview =
  | {
      kind: 'move';
      clipIds: string[];
      delta: Beats;
      toTrackId: string | null;
      /** A group from several tracks that changes them: the new track of each clip. */
      tracks?: Record<string, string>;
      /** The clips stay: copies of them go there. */
      copy?: boolean;
    }
  | { kind: 'trim'; clipId: string; edge: 'start' | 'end'; to: Beats };

/** Where a clip shows: its span, the beat its audio and hits hang from, and its track. */
export interface Placement {
  start: Beats;
  length: Beats;
  anchor: Beats;
  trackId: string;
}

/**
 * Where a clip shows after the previews, in order: the drops still waiting for their song event,
 * then the drag in progress. A trim keeps the anchor, so the audio and the hits stay in place.
 */
export function placeClip(
  clipId: string,
  at: Placement,
  previews: readonly (Preview | null)[],
): Placement {
  let p = at;
  for (const pv of previews) {
    if (pv?.kind === 'move' && !pv.copy && pv.clipIds.includes(clipId)) {
      const trackId = pv.tracks?.[clipId] ?? pv.toTrackId ?? p.trackId;
      p = { start: p.start + pv.delta, length: p.length, anchor: p.anchor + pv.delta, trackId };
    } else if (pv?.kind === 'trim' && pv.clipId === clipId) {
      p = { ...p, ...trimmedSpan(p, pv.edge, pv.to) };
    }
  }
  return p;
}

/** Where a dropped drag leaves one of its clips. */
export interface Landing {
  clipId: string;
  start: Beats;
  length: Beats;
  trackId: string;
}

/**
 * Where a move or a trim leaves its clips, on top of the ones before it, so its song event is
 * known even before the reply. A clip that is gone is left out.
 */
export function landingOf(song: Song, before: readonly Preview[], preview: Preview): Landing[] {
  const clipIds = preview.kind === 'move' ? preview.clipIds : [preview.clipId];
  return clipIds.flatMap((clipId) => {
    const ref = findClip(song, clipId);
    if (!ref) return [];
    const { start, length } = ref.clip;
    const at = { start, length, anchor: start, trackId: ref.track.id };
    const to = placeClip(clipId, at, [...before, preview]);
    return [{ clipId, start: to.start, length: to.length, trackId: to.trackId }];
  });
}

/** True when the song shows every clip where the drop leaves it. */
export function hasLanded(song: Song, landing: readonly Landing[]): boolean {
  if (landing.length === 0) return false;
  return landing.every((l) => {
    const clip = song.tracks.find((t) => t.id === l.trackId)?.clips.find((c) => c.id === l.clipId);
    return (
      !!clip && Math.abs(clip.start - l.start) < 1e-6 && Math.abs(clip.length - l.length) < 1e-6
    );
  });
}

/** A dropped drag: where it leaves its clips, the song rev it was dropped on, its reply's rev. */
export interface Drop {
  landing: readonly Landing[];
  fromRev: number;
  untilRev: number;
}

/**
 * A dropped drag stops showing once its reply's rev has come, or once a song newer than the one
 * it was dropped on already shows it: the core sends the song event before the reply, and showing
 * the drop on top of a song that has it would move the clip twice.
 */
export function dropDone(drop: Drop, song: Song | null, rev: number): boolean {
  return (
    rev >= drop.untilRev || (song !== null && rev > drop.fromRev && hasLanded(song, drop.landing))
  );
}

/**
 * The drops still to show after a song event, oldest first. A drop whose clips an earlier drop
 * still showing also moves is judged by its reply's rev only: moved there, back and there again,
 * the first song event already looks like the third drop.
 */
export function dropsLeft<T extends Drop>(
  drops: readonly T[],
  song: Song | null,
  rev: number,
): T[] {
  const left: T[] = [];
  for (const drop of drops) {
    const ids = new Set(drop.landing.map((l) => l.clipId));
    const behind = left.some((e) => e.landing.some((l) => ids.has(l.clipId)));
    if (behind ? rev < drop.untilRev : !dropDone(drop, song, rev)) left.push(drop);
  }
  return left;
}

/**
 * Where a new clip goes on an empty spot: from the bar under the pointer, `length` long, but never
 * onto the clip before or after. Nobody pointed at those, and nobody would know they were cut.
 */
export function freeSpan(
  beat: Beats,
  clips: readonly { start: Beats; length: Beats }[],
  bar: Beats,
  length: Beats,
): { start: Beats; length: Beats } {
  let start = floorToStep(beat, bar);
  let end = start + length;
  for (const clip of clips) {
    if (clip.start > beat) end = Math.min(end, clip.start);
    else start = Math.max(start, clip.start + clip.length);
  }
  return { start, length: end - start };
}

/**
 * The track each clip of a group lands on when the hand goes `rows` tracks down (negative: up).
 * Null: they stay on their own, since one of them would leave the song or land on the other kind.
 */
export function hopTracks(
  tracks: readonly Pick<Track, 'id' | 'kind'>[],
  group: readonly { clipId: string; row: number }[],
  rows: number,
): Record<string, string> | null {
  if (rows === 0) return null;
  const to: Record<string, string> = {};
  for (const { clipId, row } of group) {
    const target = tracks[row + rows];
    if (!target || target.kind !== tracks[row]?.kind) return null;
    to[clipId] = target.id;
  }
  return to;
}

export function trackIndexAt(y: number, laneH: number, count: number): number {
  if (count <= 0) return -1;
  return Math.min(count - 1, Math.max(0, Math.floor(y / laneH)));
}

/** Insertion slot 0..count for a pointer at y over the track list (the line goes between rows). */
export function reorderSlot(y: number, laneH: number, count: number): number {
  return Math.min(count, Math.max(0, Math.round(y / laneH)));
}
