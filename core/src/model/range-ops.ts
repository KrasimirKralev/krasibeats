// Time-selection commands: split, delete (no ripple), duplicate and copy over chosen tracks.
import { UserError } from '../errors.ts';
import {
  canSplitAt,
  copyClip,
  cutRange,
  placeClip,
  setClipEnd,
  setClipStart,
  splitClipAt,
} from './clip-core.ts';
import { clipEnd, findTrack } from './lookup.ts';
import { EPS, MIN_CLIP_BEATS } from './time.ts';
import type { Clip, Song, Track } from './types.ts';

function rangeTracks(song: Song, trackIds: string[], start: number, end: number): Track[] {
  if (end - start < MIN_CLIP_BEATS) throw new UserError('The selection is empty');
  return [...new Set(trackIds)].map((id) => findTrack(song, id));
}

export function rangeSplit(song: Song, trackIds: string[], start: number, end: number): string[] {
  const created: string[] = [];
  for (const track of rangeTracks(song, trackIds, start, end)) {
    for (const at of [start, end]) {
      for (const clip of [...track.clips]) {
        if (!canSplitAt(clip, at)) continue;
        const right = splitClipAt(clip, at, song.tempo);
        track.clips.push(right);
        created.push(right.id);
      }
      track.clips.sort((a, b) => a.start - b.start);
    }
  }
  return created;
}

export function rangeDelete(song: Song, trackIds: string[], start: number, end: number): void {
  for (const track of rangeTracks(song, trackIds, start, end)) {
    cutRange(track, start, end, song.tempo);
  }
}

/** The parts of clips inside [start, end), with starts relative to `start` (the clipboard). */
export function rangeCopy(
  song: Song,
  trackIds: string[],
  start: number,
  end: number,
): { trackId: string; clips: Clip[] }[] {
  return rangeTracks(song, trackIds, start, end).map((track) => ({
    trackId: track.id,
    clips: track.clips
      .filter((c) => c.start < end - EPS && clipEnd(c) > start + EPS)
      .map((c) => {
        const piece = structuredClone(c);
        if (piece.start < start) setClipStart(piece, start, song.tempo);
        if (clipEnd(piece) > end) setClipEnd(piece, end, song.tempo);
        piece.start -= start;
        return piece;
      })
      .filter((c) => c.length >= MIN_CLIP_BEATS - EPS),
  }));
}

/** Copies the selection and lands it at `end`, overwriting what is there. */
export function rangeDuplicate(
  song: Song,
  trackIds: string[],
  start: number,
  end: number,
): string[] {
  const copied = rangeCopy(song, trackIds, start, end);
  const created: string[] = [];
  for (const { trackId, clips } of copied) {
    const track = findTrack(song, trackId);
    for (const piece of clips) {
      const copy = copyClip(piece);
      copy.start = piece.start + end;
      placeClip(track, copy, song.tempo);
      created.push(copy.id);
    }
  }
  return created;
}
