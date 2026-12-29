// Primitives every edit is built from: trim an edge, split, cut a time range out of a track,
// place a clip (overwriting what is under it). Take offsets are those of docs/song-format.md.
import { newId } from './ids.ts';
import { clipEnd } from './lookup.ts';
import { EPS, MIN_CLIP_BEATS, secondsPerBeat } from './time.ts';
import type { AudioClip, Clip, Track } from './types.ts';

/** Seconds of a clip at the song tempo. */
export function clipSeconds(clip: Clip, tempo: number): number {
  return clip.length * secondsPerBeat(tempo);
}

function clampFades(clip: Clip, tempo: number): void {
  if (clip.kind !== 'audio') return;
  const total = clipSeconds(clip, tempo);
  clip.fadeIn = Math.min(Math.max(0, clip.fadeIn), total);
  clip.fadeOut = Math.min(Math.max(0, clip.fadeOut), total - clip.fadeIn);
}

/** Moves the left edge to `start`; audio stays where it was in time (offsets shift). */
export function setClipStart(clip: Clip, start: number, tempo: number): void {
  const d = start - clip.start;
  clip.start = start;
  clip.length -= d;
  if (clip.kind === 'audio') {
    for (const take of clip.takes) take.offset += d * secondsPerBeat(tempo);
  } else {
    clip.notes = clip.notes
      .map((n) => ({ ...n, beat: n.beat - d }))
      .filter((n) => n.beat >= -EPS && n.beat < clip.length - EPS);
  }
  clampFades(clip, tempo);
}

/** Moves the right edge to `end`. */
export function setClipEnd(clip: Clip, end: number, tempo: number): void {
  clip.length = end - clip.start;
  if (clip.kind === 'drums') clip.notes = clip.notes.filter((n) => n.beat < clip.length - EPS);
  clampFades(clip, tempo);
}

/** A copy with fresh ids for the clip, its takes and its notes. */
export function copyClip(clip: Clip): Clip {
  const copy = structuredClone(clip);
  copy.id = newId('clip');
  if (copy.kind === 'audio') for (const take of copy.takes) take.id = newId('take');
  else for (const note of copy.notes) note.id = newId('note');
  return copy;
}

/** Splits at `at` (strictly inside); the left part keeps the id, the right part is returned. */
export function splitClipAt(clip: Clip, at: number, tempo: number): Clip {
  const right = copyClip(clip);
  if (clip.kind === 'drums' && right.kind === 'drums') {
    // Notes move to the part they sound in, keeping their ids.
    right.notes = clip.notes.map((n) => ({ ...n }));
  }
  if (clip.kind === 'audio' && right.kind === 'audio') {
    right.fadeIn = 0;
    clip.fadeOut = 0;
  }
  setClipEnd(clip, at, tempo);
  setClipStart(right, at, tempo);
  return right;
}

/** How long each side fades where a take meets the old one. */
const SEAM_SECONDS = 0.0015;

/**
 * The two are cut at any point of their waves, and the step between them clicks: each fades for a
 * moment. A long fade that was cut through ends there: carried on, the old one would begin from
 * silence right behind the take.
 */
function fadeSeam(left: AudioClip, right: AudioClip, tempo: number): void {
  const seam = Math.min(SEAM_SECONDS, clipSeconds(left, tempo), clipSeconds(right, tempo));
  left.fadeIn = Math.min(left.fadeIn, clipSeconds(left, tempo) - seam);
  left.fadeOut = seam;
  right.fadeIn = seam;
  clampFades(right, tempo);
}

/** Splits at `at` for a take that meets the old one there. */
export function cutForTake(clip: AudioClip, at: number, tempo: number): AudioClip {
  const right = splitClipAt(clip, at, tempo) as AudioClip;
  fadeSeam(clip, right, tempo);
  return right;
}

export function canSplitAt(clip: Clip, at: number): boolean {
  return at > clip.start + MIN_CLIP_BEATS - EPS && at < clipEnd(clip) - MIN_CLIP_BEATS + EPS;
}

export interface CutResult {
  /** Right-hand pieces created by splitting a clip that spanned the range. */
  created: Clip[];
  removed: string[];
}

/** Removes [start, end) from every clip on the track (pieces under one tick are dropped). */
export function cutRange(track: Track, start: number, end: number, tempo: number): CutResult {
  const created: Clip[] = [];
  const removed: string[] = [];
  const kept: Clip[] = [];
  for (const clip of track.clips) {
    const cs = clip.start;
    const ce = clipEnd(clip);
    if (ce <= start + EPS || cs >= end - EPS) {
      kept.push(clip);
      continue;
    }
    const keepLeft = cs < start - EPS && start - cs >= MIN_CLIP_BEATS - EPS;
    const keepRight = ce > end + EPS && ce - end >= MIN_CLIP_BEATS - EPS;
    if (keepLeft && keepRight) {
      const right = splitClipAt(clip, end, tempo);
      setClipEnd(clip, start, tempo);
      kept.push(clip, right);
      created.push(right);
    } else if (keepLeft) {
      setClipEnd(clip, start, tempo);
      kept.push(clip);
    } else if (keepRight) {
      setClipStart(clip, end, tempo);
      kept.push(clip);
    } else {
      removed.push(clip.id);
    }
  }
  track.clips = kept.sort((a, b) => a.start - b.start);
  return { created, removed };
}

/** Puts a clip on a track; whatever was under it is trimmed, split or removed (overwrite). */
export function placeClip(track: Track, clip: Clip, tempo: number): CutResult {
  const result = cutRange(track, clip.start, clipEnd(clip), tempo);
  track.clips.push(clip);
  track.clips.sort((a, b) => a.start - b.start);
  return result;
}

/** Puts a take on its track, over what is there; where it cuts into a clip both fade. */
export function placeTake(track: Track, take: AudioClip, tempo: number): void {
  const cutAt = (beat: number) =>
    track.clips.find((c): c is AudioClip => c.kind === 'audio' && canSplitAt(c, beat));
  const before = cutAt(take.start);
  const after = cutAt(clipEnd(take));
  placeClip(track, take, tempo);
  if (before) fadeSeam(before, take, tempo);
  if (after) fadeSeam(take, after, tempo);
}

/** Neighbours of a clip on its track (by position). */
export function neighbours(track: Track, clip: Clip): { prev?: Clip; next?: Clip } {
  const others = track.clips.filter((c) => c !== clip);
  let prev: Clip | undefined;
  let next: Clip | undefined;
  for (const other of others) {
    if (clipEnd(other) <= clip.start + EPS && (!prev || clipEnd(other) > clipEnd(prev)))
      prev = other;
    if (other.start >= clipEnd(clip) - EPS && (!next || other.start < next.start)) next = other;
  }
  return { prev, next };
}
