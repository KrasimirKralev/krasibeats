// The notes of a written bass in the window: what a drag, a key and a press make of them, and
// which bass belongs to which guitar. No page here: tests/screen/bass.spec.ts has the panel.
import { describe, expect, it } from 'vitest';
import type { BassNote } from '../../../core/src/audio/parts-types.ts';
import type { AudioClip, Song, Track } from '../../../core/src/model/types.ts';
import {
  HIGHEST,
  LOWEST,
  WAYS,
  bassAt,
  bassButton,
  bassesOver,
  chosenBy,
  firstScroll,
  hasRecording,
  heardLength,
  isSharp,
  isWrittenBass,
  leftBehind,
  moved,
  octave,
  nextChosen,
  noteName,
  rowsOf,
  sameNotes,
  soundChoices,
  without,
  withoutBass,
} from './bass-roll.ts';

const note = (beat: number, midi: number, length = 0.5): BassNote => ({ beat, midi, length });
const LINE = [note(0, 28), note(1, 31), note(2, 33), note(3, 40)];
const beats = (notes: readonly BassNote[]) => notes.map((n) => n.beat);
const midis = (notes: readonly BassNote[]) => notes.map((n) => n.midi);

describe('the rows of the grid', () => {
  it('names notes as the core does', () => {
    expect([21, 28, 40, 60].map(noteName)).toEqual(['A0', 'E1', 'E2', 'C4']);
    expect([28, 30].map(isSharp)).toEqual([false, true]);
  });

  it('goes from the highest note down, with room above and below to move one', () => {
    const rows = rowsOf(LINE, 0);
    expect(rows[0]).toBeGreaterThanOrEqual(42);
    expect(rows.at(-1)).toBeLessThanOrEqual(26);
    expect(rows).toEqual([...rows].sort((a, b) => b - a));
  });

  it('fills the height it is given, and never leaves the bass', () => {
    expect(rowsOf(LINE, 25)).toHaveLength(25);
    const all = rowsOf(LINE, 500);
    expect([all[0], all.at(-1)]).toEqual([HIGHEST, LOWEST]);
    expect(rowsOf([], 12)).toHaveLength(Math.max(12, rowsOf([], 0).length));
  });
});

describe('what is seen first', () => {
  // Rows of 10 px, the highest is 50: LINE lies from 100 px (40) to 230 px (28).
  it('all the notes, in the middle of the view', () => {
    expect(firstScroll(LINE, 50, 10, 200)).toBe(65);
    expect(firstScroll(LINE, 50, 10, 130)).toBe(100);
  });

  it('the lowest ones when there is no room for all', () => {
    expect(firstScroll(LINE, 50, 10, 100)).toBe(130);
  });

  it('the top when everything shows, or there is nothing', () => {
    expect(firstScroll(LINE, 41, 10, 400)).toBe(0);
    expect(firstScroll([], 50, 10, 100)).toBe(0);
  });
});

describe('moving notes', () => {
  it('moves the chosen ones together and leaves the others', () => {
    const { notes, chosen } = moved(LINE, [1, 2], 0.25, 2, 8);
    expect(beats(notes)).toEqual([0, 1.25, 2.25, 3]);
    expect(midis(notes)).toEqual([28, 33, 35, 40]);
    expect(chosen).toEqual([1, 2]);
    expect(LINE[1]).toEqual(note(1, 31));
  });

  it('keeps them in time order, and says where the chosen one went', () => {
    const { notes, chosen } = moved(LINE, [0], 2.5, 0, 8);
    expect(beats(notes)).toEqual([1, 2, 2.5, 3]);
    expect(chosen).toEqual([2]);
  });

  it('on the beat of another note the moved one is last: that is the one the core keeps', () => {
    // E1 goes onto the beat of A1, a higher note, and stays the one that is heard.
    const onto = moved(LINE, [0], 2, 0, 8);
    expect(onto.notes.slice(1, 3)).toEqual([note(2, 33), note(2, 28)]);
    expect(onto.chosen).toEqual([2]);
    const down = moved(LINE, [3], -1, 0, 8);
    expect(down.notes.slice(2)).toEqual([note(2, 33), note(2, 40)]);
    expect(down.chosen).toEqual([3]);
  });

  it('stops all of them where the first or the last of them has to stop', () => {
    const left = moved(LINE, [1, 2], -5, 0, 8);
    expect(beats(left.notes)).toEqual([0, 0, 1, 3]);
    // The last one keeps a sixteenth before the end of the clip.
    expect(beats(moved(LINE, [2, 3], 100, 0, 8).notes)).toEqual([0, 1, 6.75, 7.75]);
    expect(midis(moved(LINE, [0, 3], 0, 100, 8).notes)).toEqual([55, 31, 33, HIGHEST]);
    expect(midis(moved(LINE, [0, 3], 0, -100, 8).notes)).toEqual([LOWEST, 31, 33, 33]);
  });

  it('a note played near the end of the clip can still change its pitch', () => {
    const late = [note(7.9, 28, 0.1)];
    const { notes } = moved(late, [0], 1, 2, 8);
    expect(notes).toEqual([note(7.9, 30, 0.1)]);
  });

  it('nothing chosen: nothing moves', () => {
    expect(moved(LINE, [], 1, 1, 8).notes).toEqual(LINE);
    expect(moved(LINE, [9], 1, 1, 8).notes).toEqual(LINE);
  });

  it('an octave is a whole one, for all of them, or nothing moves', () => {
    expect(midis(octave(LINE, [0, 1], 1, 8).notes)).toEqual([40, 43, 33, 40]);
    expect(midis(octave(LINE, [3], -1, 8).notes)).toEqual([28, 31, 33, 28]);
    // E1 has no octave under it on this bass: A0 instead would be a wrong note.
    expect(midis(octave(LINE, [0, 3], -1, 8).notes)).toEqual([28, 31, 33, 40]);
    expect(octave(LINE, [0, 3], -1, 8).chosen).toEqual([0, 3]);
    expect(midis(octave([note(0, 60)], [0], 1, 8).notes)).toEqual([60]);
  });

  it('a move that cannot be made leaves the order alone: of two on a beat the last is heard', () => {
    const line = [note(0, 40), note(0, 28), note(2, 33)];
    const stays = octave(line, [1], -1, 8);
    expect(stays).toEqual({ notes: line, chosen: [1] });
    expect(octave([note(0, 28), note(0, 40)], [0], -1, 8).notes).toEqual([
      note(0, 28),
      note(0, 40),
    ]);
  });

  it('there and back is the same line again', () => {
    const there = moved(LINE, [1], 0.1, 3, 8);
    const back = moved(there.notes, there.chosen, -0.1, -3, 8);
    expect(sameNotes(back.notes, LINE)).toBe(true);
    expect(sameNotes(there.notes, LINE)).toBe(false);
  });
});

describe('choosing and taking out', () => {
  it('a press chooses one, Ctrl adds or lets go, Shift takes everything up to it', () => {
    const plain = { add: false, range: false };
    expect(chosenBy([], 2, plain)).toEqual([2]);
    expect(chosenBy([0], 2, plain)).toEqual([2]);
    // One of several: they stay chosen, so all of them can be dragged.
    expect(chosenBy([0, 2], 2, plain)).toEqual([0, 2]);
    expect(chosenBy([3], 1, { add: true, range: false })).toEqual([1, 3]);
    expect(chosenBy([1, 3], 1, { add: true, range: false })).toEqual([3]);
    expect(chosenBy([1], 3, { add: false, range: true })).toEqual([1, 2, 3]);
    expect(chosenBy([3], 1, { add: false, range: true })).toEqual([1, 2, 3]);
    expect(chosenBy([], 1, { add: false, range: true })).toEqual([1]);
  });

  it('after taking notes out the next one is chosen, so Delete can be pressed again', () => {
    expect(beats(without(LINE, [1, 2]))).toEqual([0, 3]);
    expect(nextChosen([1, 2], 2)).toEqual([1]);
    expect(nextChosen([3], 3)).toEqual([2]);
    expect(nextChosen([0], 0)).toEqual([]);
  });

  it('one voice: a note is heard until the next one begins', () => {
    const line = [note(0, 28, 2), note(1, 31, 0.5), note(3, 33, 9)];
    expect(line.map((_, i) => heardLength(line, i))).toEqual([1, 0.5, 9]);
  });
});

describe('ways and sounds', () => {
  it('offers the sampled sounds, a computed one only where the bass has it', () => {
    expect(soundChoices('both').map((s) => s.sound)).toEqual(['both', 'finger', 'pick', 'dirt']);
    expect(soundChoices('fuzz').map((s) => s.sound)).toContain('fuzz');
    expect(soundChoices('fuzz').map((s) => s.sound)).not.toContain('pluck');
  });

  it('the first way is the one the BASS button uses', () => {
    expect(WAYS[0].style).toBe('bassist');
  });
});

describe('which bass belongs to which guitar', () => {
  const clip = (id: string, file: string, start: number, length: number) =>
    ({
      ...{ id, kind: 'audio', name: id, start, length, gain: 0, fadeIn: 0, fadeOut: 0 },
      takes: [{ file, offset: 0 }],
      activeTake: 0,
    }) as unknown as AudioClip;
  const track = (id: string, clips: AudioClip[]) =>
    ({ id, kind: 'audio', name: id, clips }) as unknown as Track;
  const written = (id: string, start: number, length: number) =>
    clip(id, 'audio/bass-20261228-020000.wav', start, length);

  const guitar = track('guitar', [
    clip('a', 'audio/guitar-1.wav', 4, 8),
    clip('b', 'audio/guitar-2.wav', 16, 8),
  ]);
  const bass = track('bass', [written('x', 4, 20), written('y', 40, 8)]);
  const song = { tracks: [guitar, bass] } as unknown as Song;

  it('knows a written bass from a recording by its file', () => {
    expect(isWrittenBass(bass.clips[0]!)).toBe(true);
    expect(isWrittenBass(guitar.clips[0]!)).toBe(false);
    expect([guitar, bass].map(hasRecording)).toEqual([true, false]);
    // A bass played by hand and named like one is a recording.
    expect(isWrittenBass(clip('p', 'audio/bass-guitar-take-1.wav', 0, 4))).toBe(false);
  });

  it('finds every bass between its first clip and the end of its last, a trimmed one too', () => {
    expect(bassesOver(song, guitar).map((c) => c.id)).toEqual(['x']);
    const cut = track('bass', [written('x', 8, 4), written('z', 12, 16), written('y', 24, 8)]);
    const other = { tracks: [guitar, cut] } as unknown as Song;
    expect(bassesOver(other, guitar).map((c) => c.id)).toEqual(['x', 'z']);
    expect(bassesOver({ tracks: [guitar] } as unknown as Song, guitar)).toEqual([]);
  });

  it('opens the one at the cursor, else the next one, else the last', () => {
    expect(bassAt(bass.clips, 0)?.id).toBe('x');
    expect(bassAt(bass.clips, 10)?.id).toBe('x');
    expect(bassAt(bass.clips, 24)?.id).toBe('y');
    expect(bassAt(bass.clips, 100)?.id).toBe('y');
    expect(bassAt(guitar.clips, 0)).toBeUndefined();
  });

  it('knows what was recorded since: the first clips that no bass lies over', () => {
    const more = track('guitar', [
      ...guitar.clips,
      clip('c', 'audio/guitar-3.wav', 24, 8),
      clip('d', 'audio/guitar-4.wav', 36, 4),
      clip('e', 'audio/guitar-5.wav', 48, 4),
    ] as AudioClip[]);
    expect(withoutBass(guitar, [written('x', 4, 20)])).toBeNull();
    // One bar shorter than the guitar: still that clip's bass.
    expect(withoutBass(guitar, [written('x', 8, 16)])).toBeNull();
    expect(withoutBass(more, [written('x', 4, 20)])).toEqual({ start: 24, end: 52 });
    expect(withoutBass(more, [written('x', 4, 20), written('y', 36, 4)])).toEqual({
      start: 24,
      end: 32,
    });
    // Moved a sixteenth late, the bass reaches into the next clip and is not its bass.
    expect(withoutBass(more, [written('x', 4.25, 20)])).toEqual({ start: 24, end: 52 });
    expect(withoutBass(more, [])).toEqual({ start: 4, end: 52 });
  });

  it('the button of a track: its own notes first, and no bass to the bass itself', () => {
    expect(bassButton(guitar)).toBe('bass');
    expect(bassButton(bass)).toBe('notes');
    // A bass played by hand beside the written one, or two of its pieces joined.
    const take = clip('t', 'audio/bass-take-1.wav', 40, 4);
    expect(bassButton({ ...bass, clips: [...bass.clips, take] })).toBe('notes');
    expect(bassButton({ ...bass, name: ' Bass ', clips: [take] })).toBeNull();
    expect(bassButton(track('empty', []))).toBeNull();
  });
});

describe('moved notes that the clip does not play any more', () => {
  const take = (n: number) => `audio/bass-20261228-02000${n}.wav`;
  const clip = (files: string[], activeTake: number) =>
    ({ takes: files.map((file) => ({ file, offset: 0 })), activeTake }) as unknown as AudioClip;

  it('says where they are: in which take, or how to get back to it', () => {
    expect(leftBehind('BASS', clip([take(1), take(2)], 1), take(1))).toBe(
      'BASS plays another take now. The notes you moved are in take 1',
    );
    // Cut, or at another tempo: the same take, not the same notes.
    expect(leftBehind('BASS', clip([take(1)], 0), take(1))).toBe(
      'The notes you moved belong to BASS as it was before. Undo goes back there',
    );
    expect(leftBehind('BASS', clip([take(1)], 0), take(2))).toBe(
      'The notes you moved are in a take of BASS that is gone. Undo or redo brings it back',
    );
  });
});
