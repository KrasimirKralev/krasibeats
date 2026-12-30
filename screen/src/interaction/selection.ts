// Time selection (drag across lanes) and clip selection (click, Shift or Ctrl adds).
import type { Beats, Clip, Song, Track } from '../../../core/src/model/types.ts';
import { rowOf, songRows } from './rows.ts';
import { snapBeat } from './snap.ts';

export interface TimeSelection {
  start: Beats;
  end: Beats;
  trackIds: string[];
}

/** Selection between two drag points, on the tracks between them (`tracksBetween`). */
export function rangeSelection(
  beatA: Beats,
  beatB: Beats,
  trackIds: string[],
  step: Beats,
  snap: boolean,
): TimeSelection {
  const a = Math.max(0, snapBeat(beatA, step, snap));
  const b = Math.max(0, snapBeat(beatB, step, snap));
  return { start: Math.min(a, b), end: Math.max(a, b), trackIds };
}

export function isRange(sel: TimeSelection | null): sel is TimeSelection {
  return sel !== null && sel.end - sel.start > 1e-9 && sel.trackIds.length > 0;
}

/** Click toggles with Shift or Ctrl, replaces without. */
export function toggleClip(
  selected: readonly string[],
  clipId: string,
  additive: boolean,
): string[] {
  if (!additive) return [clipId];
  return selected.includes(clipId) ? selected.filter((id) => id !== clipId) : [...selected, clipId];
}

/**
 * The clips a stretch of time is about, in time order: those it covers by half or more, and a long
 * one it lies in. One it only brushes is not meant.
 */
export function sweptClips(
  sel: TimeSelection | null,
  clipsOn: (trackId: string) => readonly { clip: { id: string }; start: Beats; length: Beats }[],
): string[] {
  if (!isRange(sel)) return [];
  return sel.trackIds
    .flatMap((id) => [...clipsOn(id)])
    .filter(({ start, length }) => {
      const over = Math.min(sel.end, start + length) - Math.max(sel.start, start);
      return over > 0 && over >= Math.min(sel.end - sel.start, length) / 2 - 1e-9;
    })
    .sort((a, b) => a.start - b.start)
    .map(({ clip }) => clip.id);
}

/** A drag that begins on a clip, and what was chosen before it. */
export interface ClipGrab {
  clipId: string;
  /** It begins on the clip's top bar. */
  bar: boolean;
  shift: boolean;
  ctrl: boolean;
  selected: readonly string[];
  /** The clips picked one by one, with Shift or Ctrl; null after any other choice. */
  picked: readonly string[] | null;
  /** The clips the time selection is about. */
  swept: readonly string[];
}

/**
 * The clips a drag takes along; null when it selects time instead. The top bar, Shift and Ctrl take
 * hold of a clip, and of all that is chosen with it. So does the body of clips picked one by one:
 * whoever collects them wants to move them. Pasted or all chosen at once (Ctrl+A), a clip's body
 * goes on selecting time, which is what the next drag there is for.
 */
export function dragGroup(grab: ClipGrab): string[] | null {
  const { clipId, selected, picked, swept } = grab;
  const held = grab.bar || grab.shift || grab.ctrl;
  const byHand = picked !== null && selected.every((id) => picked.includes(id));
  if (selected.includes(clipId))
    return held || (byHand && selected.length > 1) ? [...selected] : null;
  if (!held) return null;
  if (swept.includes(clipId)) return [...swept];
  // A click on a clip chooses it too, just to look: Ctrl does not copy that one along.
  if (grab.shift || (grab.ctrl && byHand)) return [...selected, clipId];
  return [clipId];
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

interface Chosen {
  selection: TimeSelection | null;
  selectedClips: string[];
}

/** The tracks in closed groups: they have no row of their own. */
const outOfSight = (song: Song): string[] =>
  songRows(song).list.flatMap((row) => (row.open === false ? row.trackIds : []));

/**
 * What stays chosen when the song changes: no clip that is gone, and nothing on a track that goes
 * out of sight in a closed group, whoever closed it: Delete would take it unseen. A stretch of time
 * over all tracks of a closed group is to be seen, on the row of the group.
 */
export function chosenAfter(was: Song | null, now: Song, chosen: Chosen): Chosen {
  const before = was ? outOfSight(was) : [];
  const went = outOfSight(now).filter((id) => !before.includes(id));
  const unseen = now.tracks
    .filter((t) => went.includes(t.id))
    .flatMap((t) => t.clips.map((c) => c.id));
  const { selection } = chosen;
  const swept = (id: string) => selection?.trackIds.includes(id);
  const rows = songRows(now);
  const shows = selection?.trackIds.every((id) => rowOf(rows, id)?.trackIds.every(swept) ?? true);
  return {
    selectedClips: pruneSelection(now, chosen.selectedClips).filter((id) => !unseen.includes(id)),
    selection: shows ? selection : null,
  };
}
