// The notes of a written bass on a grid: one row per semitone, time to the right. Pure.
import { BASS_SOUNDS, type BassNote, type BassSound } from '../../../core/src/audio/parts-types.ts';
import { isWrittenBassFile } from '../../../core/src/music/bass-name.ts';
import type { AudioClip, Beats, Clip, Song, Track } from '../../../core/src/model/types.ts';

/** The lowest and the highest note the bass takes (docs/api.md, `bass.write`). */
export const LOWEST = 21;
export const HIGHEST = 67;
/** Two starts, or two ends, this close (beats) are the same place. */
const EPS = 1e-6;

/** How the bass is made from the guitar: the ways the window offers, in this order. */
export const WAYS = [
  { style: 'bassist', label: 'BASS PLAYER', title: 'Your riff with a small change now and then' },
  { style: 'riff', label: 'SAME RIFF', title: 'Every note you play, an octave lower' },
  { style: 'roots', label: 'ROOTS', title: 'One long note on each chord' },
] as const;

export const FEELS = [
  { feel: 'player', label: 'WITH ME', title: 'Where you play, early and late notes too' },
  { feel: 'grid', label: 'ON THE GRID', title: "On the song's beats" },
] as const;

const SOUND_LABELS: Record<BassSound, string> = {
  both: 'FINGERS + PICK',
  finger: 'FINGERS',
  pick: 'PICK',
  dirt: 'DIRTY',
  pluck: 'SYNTH',
  fuzz: 'SYNTH FUZZ',
};

/** The sounds in the list; a computed one only where the bass has it already (an older song). */
export const soundChoices = (now: BassSound) =>
  BASS_SOUNDS.filter((s) => s === now || (s !== 'pluck' && s !== 'fuzz')).map((sound) => ({
    sound,
    label: SOUND_LABELS[sound],
  }));

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (midi: number) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
export const isSharp = (midi: number) => NAMES[midi % 12]!.length > 1;

/** The rows of the grid, highest first: the notes with room to move, and enough to fill it. */
export function rowsOf(notes: readonly BassNote[], fill: number): number[] {
  const midis = notes.map((n) => n.midi);
  let low = Math.max(LOWEST, Math.min(...midis, 40) - 2);
  let high = Math.min(HIGHEST, Math.max(...midis, 28) + 3);
  while (high - low + 1 < fill && (low > LOWEST || high < HIGHEST)) {
    if (high < HIGHEST) high++;
    if (high - low + 1 < fill && low > LOWEST) low--;
  }
  return Array.from({ length: high - low + 1 }, (_, i) => high - i);
}

/**
 * How far down (px) the rows are scrolled at first: the notes in the middle of the view. When they
 * do not all fit, the lowest ones show, where most of a bass line lies.
 */
export function firstScroll(
  notes: readonly BassNote[],
  highest: number,
  rowH: number,
  height: number,
): number {
  if (notes.length === 0) return 0;
  const midis = notes.map((n) => n.midi);
  const top = (highest - Math.max(...midis)) * rowH;
  const bottom = (highest - Math.min(...midis) + 1) * rowH;
  return Math.max(0, bottom - top > height ? bottom - height : (top + bottom - height) / 2);
}

/**
 * The chosen notes moved together, as far as the lowest, the highest, the first and the last of
 * them can go inside the bass and the clip; `chosen` says where they are in the new list.
 * On the beat of another note the moved one comes last: a bass plays one note at a time, and the
 * core keeps the last.
 */
export function moved(
  notes: readonly BassNote[],
  chosen: readonly number[],
  beats: Beats,
  semitones: number,
  length: Beats,
): { notes: BassNote[]; chosen: number[] } {
  const picked = chosen.map((i) => notes[i]).filter((n) => n !== undefined);
  if (picked.length === 0) return { notes: [...notes], chosen: [...chosen] };
  const midis = picked.map((n) => n.midi);
  const starts = picked.map((n) => n.beat);
  const up = Math.min(
    HIGHEST - Math.max(...midis),
    Math.max(LOWEST - Math.min(...midis), semitones),
  );
  // The last one keeps a sixteenth of its own before the end of the clip.
  const room = Math.max(0, length - 0.25 - Math.max(...starts));
  const by = Math.min(room, Math.max(-Math.min(...starts), beats));
  // Nothing moves: then the order stays too, and with it which of two notes on a beat is heard.
  if (up === 0 && by === 0) return { notes: [...notes], chosen: [...chosen] };
  const now = picked.map((n) => ({ ...n, beat: tidy(n.beat + by), midi: n.midi + up }));
  const mine = new Set(picked);
  const list = [...notes.filter((n) => !mine.has(n)), ...now].sort((a, b) => a.beat - b.beat);
  const there = new Set(now);
  return { notes: list, chosen: list.flatMap((n, i) => (there.has(n) ? [i] : [])) };
}

/** The chosen notes an octave up or down: all of them the whole way, or none (a clipped octave is a wrong note). */
export function octave(
  notes: readonly BassNote[],
  chosen: readonly number[],
  way: 1 | -1,
  length: Beats,
): { notes: BassNote[]; chosen: number[] } {
  const fits = chosen.every((i) => {
    const midi = (notes[i]?.midi ?? LOWEST + 12) + 12 * way;
    return midi >= LOWEST && midi <= HIGHEST;
  });
  return moved(notes, chosen, 0, fits ? 12 * way : 0, length);
}

const tidy = (beat: Beats) => Math.round(beat * 1e6) / 1e6;

export function without(notes: readonly BassNote[], chosen: readonly number[]): BassNote[] {
  const gone = new Set(chosen);
  return notes.filter((_, i) => !gone.has(i));
}

/** The note that is chosen when `gone` are taken out: the one that comes after them, or the last. */
export const nextChosen = (gone: readonly number[], left: number): number[] =>
  left === 0 ? [] : [Math.min(left - 1, Math.min(...gone))];

/**
 * What a press on a note chooses: that one, with Ctrl it joins or leaves the others, with Shift
 * everything from the first chosen one to it.
 */
export function chosenBy(
  chosen: readonly number[],
  at: number,
  how: { add: boolean; range: boolean },
): number[] {
  if (how.range && chosen.length > 0) {
    const from = Math.min(chosen[0]!, at);
    const to = Math.max(chosen[0]!, at);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }
  if (how.add)
    return chosen.includes(at)
      ? chosen.filter((i) => i !== at)
      : [...chosen, at].sort((a, b) => a - b);
  return chosen.includes(at) ? [...chosen] : [at];
}

/** One voice: how long a note is heard, as the core cuts it where the next one begins. */
export const heardLength = (notes: readonly BassNote[], i: number): Beats =>
  Math.min(notes[i]!.length, (notes[i + 1]?.beat ?? Infinity) - notes[i]!.beat);

export const sameNotes = (a: readonly BassNote[], b: readonly BassNote[]) =>
  a.length === b.length &&
  a.every((n, i) => n.midi === b[i]!.midi && Math.abs(n.beat - b[i]!.beat) < EPS);

// ---- which bass belongs to which recording --------------------------------------------------

const clipEnd = (clip: Clip): Beats => clip.start + clip.length;

const plays = (clip: AudioClip) => clip.takes[clip.activeTake]?.file ?? '';

export const isWrittenBass = (clip: Clip): clip is AudioClip =>
  clip.kind === 'audio' && isWrittenBassFile(plays(clip));

const recordings = (track: Track): Clip[] =>
  track.clips
    .filter((c) => c.kind === 'audio' && !isWrittenBassFile(plays(c)))
    .sort((a, b) => a.start - b.start);

/** Has something of the player's own that a bass can be read from. */
export const hasRecording = (track: Track) =>
  track.kind === 'audio' && recordings(track).length > 0;

/**
 * What the button on a track's head is about: its own notes when there is a written bass on it,
 * else the bass to what was recorded there. The BASS track is where a bass goes, never what one
 * is read from.
 */
export function bassButton(track: Track): 'notes' | 'bass' | null {
  if (track.clips.some(isWrittenBass)) return 'notes';
  if (track.name.trim().toUpperCase() === 'BASS') return null;
  return hasRecording(track) ? 'bass' : null;
}

/** The one of these that is opened: the bass at the cursor, else the next, else the last. */
export function bassAt(basses: readonly Clip[], cursor: Beats): AudioClip | undefined {
  const written = basses.filter(isWrittenBass).sort((a, b) => a.start - b.start);
  return written.find((c) => clipEnd(c) > cursor + EPS) ?? written.at(-1);
}

/** The written basses on other tracks between the start and the end of this recording. */
export function bassesOver(song: Song, source: Track): AudioClip[] {
  const recorded = recordings(source);
  const start = Math.min(...recorded.map((c) => c.start));
  const end = Math.max(...recorded.map(clipEnd));
  return song.tracks
    .filter((t) => t.id !== source.id)
    .flatMap((t) => t.clips.filter(isWrittenBass))
    .filter((c) => c.start < end - EPS && clipEnd(c) > start + EPS);
}

/** A bass that only reaches into a clip (it was moved a little) is not that clip's bass. */
const liesOver = (bass: Clip, clip: Clip) =>
  Math.min(clipEnd(bass), clipEnd(clip)) - Math.max(bass.start, clip.start) >=
  Math.min(1, clip.length / 2) - EPS;

/**
 * The first part of a recording that none of its basses lies over, from clip to clip: what was
 * recorded since. Null when every clip has a bass.
 */
export function withoutBass(
  source: Track,
  basses: readonly Clip[],
): { start: Beats; end: Beats } | null {
  const clips = recordings(source);
  const bare = clips.map((c) => !basses.some((b) => liesOver(b, c)));
  const first = bare.indexOf(true);
  if (first < 0) return null;
  const covered = bare.indexOf(false, first);
  const run = clips.slice(first, covered < 0 ? undefined : covered);
  return { start: run[0]!.start, end: Math.max(...run.map(clipEnd)) };
}

/** Where notes that are not written yet are, now that the clip plays something else. */
export function leftBehind(track: string, clip: AudioClip, file: string): string {
  const at = clip.takes.findIndex((t) => t.file === file);
  if (at < 0)
    return `The notes you moved are in a take of ${track} that is gone. Undo or redo brings it back`;
  return at === clip.activeTake
    ? `The notes you moved belong to ${track} as it was before. Undo goes back there`
    : `${track} plays another take now. The notes you moved are in take ${at + 1}`;
}
