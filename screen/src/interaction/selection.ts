// Time selection (drag across lanes) and clip selection (click, Shift adds).
import type { Beats, Clip, Song, Track } from '../../../core/src/model/types.ts';
import { snapBeat } from './snap.ts';

export interface TimeSelection {
  start: Beats;
  end: Beats;
  trackIds: string[];
}

/** Selection between two drag points, spanning every track between the two rows. */
export function rangeSelection(
  beatA: Beats,
  beatB: Beats,
  rowA: number,
  rowB: number,
  trackIds: readonly string[],
  step: Beats,
  snap: boolean,
): TimeSelection {
  const a = Math.max(0, snapBeat(beatA, step, snap));
  const b = Math.max(0, snapBeat(beatB, step, snap));
  const lo = Math.max(0, Math.min(rowA, rowB));
  const hi = Math.min(trackIds.length - 1, Math.max(rowA, rowB));
  return { start: Math.min(a, b), end: Math.max(a, b), trackIds: trackIds.slice(lo, hi + 1) };
}

export function isRange(sel: TimeSelection | null): sel is TimeSelection {
  return sel !== null && sel.end - sel.start > 1e-9 && sel.trackIds.length > 0;
}

/** Click toggles with Shift, replaces without. */
export function toggleClip(
  selected: readonly string[],
  clipId: string,
  additive: boolean,
): string[] {
  if (!additive) return [clipId];
  return selected.includes(clipId) ? selected.filter((id) => id !== clipId) : [...selected, clipId];
}

export interface ClipRef {
  clip: Clip;
  track: Track;
  trackIndex: number;
}

export function findClip(song: Song, clipId: string): ClipRef | null {
  for (let i = 0; i < song.tracks.length; i++) {
    const track = song.tracks[i];
    const clip = track?.clips.find((c) => c.id === clipId);
    if (track && clip) return { clip, track, trackIndex: i };
  }
  return null;
}

export function clipRefs(song: Song, clipIds: readonly string[]): ClipRef[] {
  return clipIds.map((id) => findClip(song, id)).filter((r): r is ClipRef => r !== null);
}

/** Start and end of a group of clips. */
export function spanOf(refs: readonly ClipRef[]): { start: Beats; end: Beats } | null {
  if (refs.length === 0) return null;
  let start = Infinity;
  let end = -Infinity;
  for (const { clip } of refs) {
    start = Math.min(start, clip.start);
    end = Math.max(end, clip.start + clip.length);
  }
  return { start, end };
}

/** Selected clip ids that still exist (after an undo or a delete). */
export function pruneSelection(song: Song, clipIds: readonly string[]): string[] {
  const all = new Set(song.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  return clipIds.filter((id) => all.has(id));
}
