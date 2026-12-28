// The notes of a written bass against the clip that plays them. Pure, so the window's test double
// (tests/screen/mock-core.ts) does the core's own sums.
import type { BassNote, BassNotesFile } from '../audio/parts-types.ts';
import { EPS, secondsPerBeat } from '../model/time.ts';
import type { AudioClip, Beats } from '../model/types.ts';

export const clean = (v: number) => Math.round(v * 1e9) / 1e9 || 0;

/** bass.write takes notes from 1/64 beat (lengths here are cleaned): shorter ones are neither read
 * back nor stored, so a read-change-write round trip is never refused on a note nobody touched. */
const MIN_NOTE_BEATS = 1 / 64;
const playable = (length: Beats) => length >= MIN_NOTE_BEATS;

/**
 * What a clip plays of its bass: in the song's beats from the clip's start (a trimmed start or a
 * changed tempo moves them), only the notes that start inside the clip.
 */
export function notesInClip(
  file: Pick<BassNotesFile, 'notes' | 'tempo'>,
  clip: Pick<AudioClip, 'length' | 'takes' | 'activeTake'>,
  tempo: number,
): BassNote[] {
  const take = clip.takes[clip.activeTake]!;
  const perBeatNow = secondsPerBeat(tempo);
  const perBeatFile = secondsPerBeat(file.tempo);
  const notes: BassNote[] = [];
  for (const n of file.notes) {
    const at = (n.beat * perBeatFile - take.offset) / perBeatNow;
    const end = at + (n.length * perBeatFile) / perBeatNow;
    // A note that began before the clip (a split, a left trim) still sounds from beat 0.
    const beat = clean(Math.max(0, at));
    const length = clean(Math.min(end, clip.length) - beat);
    if (beat >= clip.length - EPS || !playable(length)) continue;
    notes.push({ ...n, beat, length });
  }
  return notes;
}

/**
 * What the WAV will play, which is what the notes file keeps: one voice, each note cut where the
 * next begins and at the clip end (a note on the same beat as the next one is dropped).
 */
export function fitted(notes: readonly BassNote[], length: Beats): BassNote[] {
  return notes
    .map((n, i) => {
      const next = notes[i + 1]?.beat ?? Infinity;
      return { ...n, length: clean(Math.min(n.length, next - n.beat, length - n.beat)) };
    })
    .filter((n) => playable(n.length));
}
