import { describe, expect, it } from 'vitest';
import { drumClip, drums, songWith } from '../../test/song-builders.ts';
import { addDrumClip, addNote, mergeRecordedMidi, removeNote, setVelocity } from './drum-ops.ts';
import type { DrumClip } from './types.ts';

describe('drum ops', () => {
  it('adds clips on drum tracks only and hits inside the clip only', () => {
    const song = songWith();
    const clipId = addDrumClip(song, drums(song).id, 0, 4);
    expect(() => addDrumClip(song, song.tracks[0]!.id, 0, 4)).toThrow(/not a drum track/);
    const noteId = addNote(song, clipId, 1, 'snare');
    expect(addNote(song, clipId, 1, 'snare', 50)).toBe(noteId);
    const clip = drums(song).clips[0] as DrumClip;
    expect(clip.notes).toEqual([{ id: noteId, beat: 1, drum: 'snare', velocity: 50 }]);
    expect(() => addNote(song, clipId, 4, 'kick')).toThrow(/outside the clip/);
    setVelocity(song, clipId, noteId, 127);
    expect(clip.notes[0]!.velocity).toBe(127);
    removeNote(song, clipId, noteId);
    expect(clip.notes).toEqual([]);
  });

  it('merges recorded GM notes into the overlapping drum clip', () => {
    const song = songWith();
    const clip = drumClip(0, 8, [[0, 'kick']]);
    drums(song).clips = [clip];
    const touched = mergeRecordedMidi(song, drums(song).id, [
      { beat: 0, note: 36, velocity: 90 },
      { beat: 1, note: 38, velocity: 300 },
      { beat: 2.5, note: 42, velocity: 64 },
      { beat: 3, note: 99, velocity: 64 },
    ]);
    expect(touched).toEqual([clip.id]);
    expect(clip.notes.map((n) => [n.beat, n.drum, n.velocity])).toEqual([
      [0, 'kick', 100],
      [1, 'snare', 127],
      [2.5, 'hatClosed', 64],
    ]);
  });

  it('makes whole-bar clips for hits outside clips, kept out of existing clips', () => {
    const song = songWith();
    const existing = drumClip(4, 2);
    drums(song).clips = [existing];
    const touched = mergeRecordedMidi(song, drums(song).id, [
      { beat: 6.5, note: 36, velocity: 100 },
      { beat: 9, note: 46, velocity: 100 },
      { beat: 17, note: 49, velocity: 100 },
      { beat: -1, note: 36, velocity: 100 },
    ]);
    expect(touched).toHaveLength(2);
    expect(drums(song).clips.map((c) => [c.start, c.length])).toEqual([
      [4, 2],
      [6, 6],
      [16, 4],
    ]);
    const second = drums(song).clips[1] as DrumClip;
    expect(second.notes.map((n) => [n.beat, n.drum])).toEqual([
      [0.5, 'kick'],
      [3, 'hatOpen'],
    ]);
  });

  it('leaves out hits past the end of a song and hits at no time at all', () => {
    const song = songWith();
    const touched = mergeRecordedMidi(song, drums(song).id, [
      { beat: 99_999, note: 36, velocity: 100 },
      { beat: 100_050, note: 36, velocity: 100 },
      { beat: Number.NaN, note: 36, velocity: 100 },
      { beat: Infinity, note: 36, velocity: 100 },
    ]);
    expect(touched).toHaveLength(1);
    expect(drums(song).clips.map((c) => [c.start, c.length])).toEqual([[99_996, 4]]);
  });

  it('never overwrites a clip that sits between recorded hits: they fill the gaps', () => {
    const song = songWith();
    const fill = drumClip(5, 2, [
      [0, 'snare'],
      [1, 'snare'],
    ]);
    drums(song).clips = [fill];
    const touched = mergeRecordedMidi(song, drums(song).id, [
      { beat: 4.5, note: 36, velocity: 100 },
      { beat: 7.5, note: 36, velocity: 100 },
    ]);
    expect(drums(song).clips.map((c) => [c.start, c.length])).toEqual([
      [4, 1],
      [5, 2],
      [7, 1],
    ]);
    expect(touched).toHaveLength(2);
    expect(drums(song).clips[1]).toBe(fill);
    expect(fill.notes.map((n) => [n.beat, n.drum])).toEqual([
      [0, 'snare'],
      [1, 'snare'],
    ]);
    const kicks = drums(song).clips.filter((c) => c !== fill) as DrumClip[];
    expect(kicks.map((c) => c.notes.map((n) => [n.beat, n.drum]))).toEqual([
      [[0.5, 'kick']],
      [[0.5, 'kick']],
    ]);
  });

  it('drops hits from the count-in before `from`', () => {
    const song = songWith();
    mergeRecordedMidi(song, drums(song).id, [{ beat: 3.5, note: 36, velocity: 100 }], 4);
    expect(drums(song).clips).toEqual([]);
  });
});
