// Drum clips and hits, plus merging recorded MIDI (GM notes) into the drum track.
import { UserError } from '../errors.ts';
import { placeClip } from './clip-core.ts';
import { newId } from './ids.ts';
import { isBeat } from './limits.ts';
import { clipEnd, findDrumClip, findTrack } from './lookup.ts';
import { beatsPerBar, EPS, GRIDS, type Grid } from './time.ts';
import type { DrumClip, DrumId, DrumNote, Song, Track } from './types.ts';

/** General MIDI drum notes → the nine kit pieces. */
export const GM_TO_DRUM: Record<number, DrumId> = {
  35: 'kick',
  36: 'kick',
  37: 'snare',
  38: 'snare',
  40: 'snare',
  42: 'hatClosed',
  44: 'hatClosed',
  46: 'hatOpen',
  48: 'tomHigh',
  50: 'tomHigh',
  45: 'tomMid',
  47: 'tomMid',
  41: 'tomFloor',
  43: 'tomFloor',
  49: 'crash',
  52: 'crash',
  55: 'crash',
  57: 'crash',
  51: 'ride',
  53: 'ride',
  59: 'ride',
};

function drumTrack(song: Song, trackId: string): Track {
  const track = findTrack(song, trackId);
  if (track.kind !== 'drums') throw new UserError(`Track ${track.name} is not a drum track`);
  return track;
}

function makeDrumClip(start: number, length: number, name: string): DrumClip {
  return { id: newId('clip'), kind: 'drums', name, start, length, notes: [] };
}

export function addDrumClip(song: Song, trackId: string, start: number, length: number): string {
  const track = drumTrack(song, trackId);
  const clip = makeDrumClip(start, length, track.name);
  placeClip(track, clip, song.tempo);
  return clip.id;
}

/** Adds a hit; a hit of the same drum already on that beat just takes the new velocity. */
export function addNote(
  song: Song,
  clipId: string,
  beat: number,
  drum: DrumId,
  velocity = 100,
): string {
  const { clip } = findDrumClip(song, clipId);
  if (beat < 0 || beat >= clip.length) {
    throw new UserError(`Beat ${beat} is outside the clip (0 to ${clip.length})`);
  }
  const same = clip.notes.find((n) => n.drum === drum && Math.abs(n.beat - beat) < EPS);
  if (same) {
    same.velocity = velocity;
    return same.id;
  }
  const note: DrumNote = { id: newId('note'), beat, drum, velocity };
  clip.notes.push(note);
  clip.notes.sort((a, b) => a.beat - b.beat);
  return note.id;
}

function findNote(song: Song, clipId: string, noteId: string): { clip: DrumClip; note: DrumNote } {
  const { clip } = findDrumClip(song, clipId);
  const note = clip.notes.find((n) => n.id === noteId);
  if (!note) throw new UserError(`No note ${noteId} in clip ${clip.name}`);
  return { clip, note };
}

export function removeNote(song: Song, clipId: string, noteId: string): void {
  const { clip, note } = findNote(song, clipId, noteId);
  clip.notes = clip.notes.filter((n) => n !== note);
}

export function setVelocity(song: Song, clipId: string, noteId: string, velocity: number): void {
  findNote(song, clipId, noteId).note.velocity = velocity;
}

/**
 * Moves hits (all, or `noteIds`) toward the nearest grid line of the song; `strength` 1 = onto
 * it. A hit whose line lies outside the clip stays: one played early for the next bar would else
 * land a whole step too soon. Returns how many hits moved.
 */
export function quantizeDrums(
  song: Song,
  clipId: string,
  grid: Grid,
  strength = 1,
  noteIds?: string[],
): number {
  const { clip } = findDrumClip(song, clipId);
  const chosen = noteIds ? noteIds.map((id) => findNote(song, clipId, id).note) : clip.notes;
  const step = GRIDS[grid];
  let moved = 0;
  for (const note of new Set(chosen)) {
    const line = Math.round((clip.start + note.beat) / step) * step - clip.start;
    if (line < -EPS || line >= clip.length - EPS) continue;
    const beat = Math.max(0, note.beat + (line - note.beat) * strength);
    if (Math.abs(beat - note.beat) < EPS) continue;
    note.beat = beat;
    moved += 1;
  }
  if (moved > 0) clip.notes = keepLouder(clip.notes);
  return moved;
}

/** One hit per drum and beat: of two on one spot the louder one stays. */
function keepLouder(notes: DrumNote[]): DrumNote[] {
  const kept: DrumNote[] = [];
  for (const note of [...notes].sort((a, b) => b.velocity - a.velocity)) {
    if (kept.some((n) => n.drum === note.drum && Math.abs(n.beat - note.beat) < EPS)) continue;
    kept.push(note);
  }
  return kept.sort((a, b) => a.beat - b.beat);
}

export interface RecordedNote {
  /** Absolute song beat. */
  beat: number;
  note: number;
  velocity: number;
}

/**
 * Hits inside an existing drum clip join it; the rest become new clips spanning whole bars
 * (kept out of the existing clips). Returns the ids of every clip that got hits.
 */
export function mergeRecordedMidi(
  song: Song,
  trackId: string,
  notes: RecordedNote[],
  from = 0,
): string[] {
  const track = drumTrack(song, trackId);
  const touched = new Set<string>();
  const loose: { beat: number; drum: DrumId; velocity: number }[] = [];
  for (const raw of notes) {
    const drum = GM_TO_DRUM[raw.note];
    const beat = Math.max(0, raw.beat);
    if (!drum || !isBeat(beat) || raw.beat < from - EPS) continue;
    const velocity = Math.min(127, Math.max(1, Math.round(raw.velocity)));
    const hit = { beat, drum, velocity };
    const home = track.clips.find(
      (c): c is DrumClip =>
        c.kind === 'drums' && hit.beat >= c.start - EPS && hit.beat < clipEnd(c) - EPS,
    );
    if (home) {
      addHit(home, hit.beat - home.start, drum, velocity);
      touched.add(home.id);
    } else {
      loose.push(hit);
    }
  }
  const perBar = beatsPerBar(song.timeSig);
  const bars = [...new Set(loose.map((h) => Math.floor(h.beat / perBar + EPS)))].sort(
    (a, b) => a - b,
  );
  // Consecutive bars with hits make one clip.
  const runs: [number, number][] = [];
  for (const bar of bars) {
    const last = runs[runs.length - 1];
    if (last && last[1] === bar) last[1] = bar + 1;
    else runs.push([bar, bar + 1]);
  }
  // A clip between two hits of a run splits it: the new clips go in the gaps around it.
  const groups: { firstBar: number; endBar: number; hits: typeof loose }[] = [];
  for (const [firstBar, endBar] of runs) {
    const inRun = loose
      .filter((h) => h.beat >= firstBar * perBar - EPS && h.beat < endBar * perBar - EPS)
      .sort((a, b) => a.beat - b.beat);
    let hits: typeof loose = [];
    for (const h of inRun) {
      const prev = hits[hits.length - 1];
      if (prev && track.clips.some((c) => c.start > prev.beat && c.start < h.beat)) {
        groups.push({ firstBar, endBar, hits });
        hits = [];
      }
      hits.push(h);
    }
    groups.push({ firstBar, endBar, hits });
  }
  for (const { firstBar, endBar, hits } of groups) {
    let start = firstBar * perBar;
    let end = endBar * perBar;
    // Stay out of clips that cover part of these bars (none of these hits is inside one).
    const minHit = Math.min(...hits.map((h) => h.beat));
    const maxHit = Math.max(...hits.map((h) => h.beat));
    for (const c of track.clips) {
      if (clipEnd(c) <= minHit + EPS && clipEnd(c) > start) start = clipEnd(c);
      if (c.start > maxHit + EPS && c.start < end) end = c.start;
    }
    const clip = makeDrumClip(start, end - start, track.name);
    for (const h of hits) addHit(clip, h.beat - start, h.drum, h.velocity);
    placeClip(track, clip, song.tempo);
    touched.add(clip.id);
  }
  return [...touched];
}

function addHit(clip: DrumClip, beat: number, drum: DrumId, velocity: number): void {
  if (clip.notes.some((n) => n.drum === drum && Math.abs(n.beat - beat) < EPS)) return;
  clip.notes.push({ id: newId('note'), beat, drum, velocity });
  clip.notes.sort((a, b) => a.beat - b.beat);
}
