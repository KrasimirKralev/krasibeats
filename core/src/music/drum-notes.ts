// Many drum hits at once (drums.addNotes / drums.setNotes): each hit goes through drums.addNote's
// own function, so the checks and the "same drum on the same beat" rule stay one piece of code.
import { UserError } from '../errors.ts';
import { addNote } from '../model/drum-ops.ts';
import { findDrumClip } from '../model/lookup.ts';
import { DRUM_IDS } from '../model/types.ts';
import type { DrumId, DrumNote, Song } from '../model/types.ts';

export interface DrumHitInput {
  /** Beats from the clip start. */
  beat: number;
  drum: DrumId;
  /** 1..127, default 100. */
  velocity?: number;
}

/** Adds the hits in order; returns one id per hit (a repeated hit returns the id it merged into). */
export function addDrumNotes(song: Song, clipId: string, notes: DrumHitInput[]): string[] {
  return notes.map((n) => addNote(song, clipId, n.beat, n.drum, n.velocity ?? 100));
}

/** Replaces every hit of the clip with `notes` (an empty list clears it). */
export function setDrumNotes(song: Song, clipId: string, notes: DrumHitInput[]): string[] {
  findDrumClip(song, clipId).clip.notes = [];
  return addDrumNotes(song, clipId, notes);
}

/**
 * The hits of a drum clip with their ids and exact velocities, by beat (drums.notes), from
 * `start` up to but not at `end` (clip beats). The song summary folds a long clip into bars, so
 * this is how the agent edits one hit of a played part without rewriting the clip.
 */
export function drumNotes(song: Song, clipId: string, start = 0, end = Infinity): DrumNote[] {
  if (end <= start) throw new UserError('end must be after start');
  const { clip } = findDrumClip(song, clipId);
  return clip.notes
    .filter((n) => n.beat >= start && n.beat < end)
    .map((n) => ({ id: n.id, beat: n.beat, drum: n.drum, velocity: n.velocity }))
    .sort((a, b) => a.beat - b.beat || DRUM_IDS.indexOf(a.drum) - DRUM_IDS.indexOf(b.drum));
}
