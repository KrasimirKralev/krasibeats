import { describe, expect, it } from 'vitest';
import { audioClip, drumClip, drums, guitar, songWith, vocals } from '../../test/song-builders.ts';
import {
  consolidatedJoin,
  copyClips,
  deleteClips,
  duplicateClips,
  mergeJoin,
  moveClips,
  pasteClips,
  planJoin,
  setClipFades,
  setTake,
  splitClips,
  trimClip,
} from './clip-ops.ts';
import { setTempo } from './track-ops.ts';
import type { AudioClip } from './types.ts';

const audio = (c: unknown) => c as AudioClip;

describe('clip offsets', () => {
  it('moving a clip keeps every take offset', () => {
    const c = audioClip(4, 8, [{ offset: 1 }, { offset: -0.5 }]);
    const song = songWith(c);
    moveClips(song, [c.id], 3);
    expect(c.start).toBe(7);
    expect(c.takes.map((t) => t.offset)).toEqual([1, -0.5]);
  });

  it('trimming the left edge by d beats adds d·60/tempo to every take offset', () => {
    const c = audioClip(4, 8, [{ offset: 1 }, { offset: 0 }]);
    const song = songWith(c);
    trimClip(song, c.id, 'start', 6);
    expect(c.start).toBe(6);
    expect(c.length).toBe(6);
    expect(c.takes.map((t) => t.offset)).toEqual([2, 1]);
    trimClip(song, c.id, 'start', 5);
    expect(c.takes.map((t) => t.offset)).toEqual([1.5, 0.5]);
  });

  it('trimming the right edge changes only the length', () => {
    const c = audioClip(4, 8, [{ offset: 1 }]);
    const song = songWith(c);
    trimClip(song, c.id, 'end', 10);
    expect([c.start, c.length, c.takes[0]!.offset]).toEqual([4, 6, 1]);
  });

  it('trims clamp at neighbours, at 0 and at one tick', () => {
    const a = audioClip(0, 4);
    const b = audioClip(6, 4);
    const song = songWith(a, b);
    trimClip(song, b.id, 'start', 2);
    expect(b.start).toBe(4);
    trimClip(song, a.id, 'end', 9);
    expect(a.length).toBe(4);
    trimClip(song, a.id, 'end', -3);
    expect(a.length).toBeCloseTo(1 / 960);
    trimClip(song, b.id, 'start', 100);
    expect(b.start + b.length).toBe(10);
    expect(b.length).toBeCloseTo(1 / 960);
  });

  it('trimming a clip already shorter than one tick never pushes it into its neighbours', () => {
    const a = audioClip(0, 10);
    const b = audioClip(10, 0.0005);
    const c = audioClip(10.0005, 4);
    const song = songWith(a, b, c);
    trimClip(song, b.id, 'start', 3);
    expect([b.start, b.length]).toEqual([10, 0.0005]);
    trimClip(song, b.id, 'end', 20);
    expect([b.start, b.length]).toEqual([10, 0.0005]);
  });

  it('split gives the right part offset + (at − start)·60/tempo', () => {
    const c = audioClip(4, 8, [{ offset: 1 }, { offset: 3 }], { fadeIn: 0.5, fadeOut: 0.5 });
    c.activeTake = 1;
    const song = songWith(c);
    const [rightId] = splitClips(song, 7);
    const right = audio(guitar(song).clips.find((x) => x.id === rightId));
    expect([c.start, c.length]).toEqual([4, 3]);
    expect([right.start, right.length]).toEqual([7, 5]);
    expect(right.takes.map((t) => t.offset)).toEqual([2.5, 4.5]);
    expect(right.activeTake).toBe(1);
    expect([c.fadeIn, c.fadeOut, right.fadeIn, right.fadeOut]).toEqual([0.5, 0, 0, 0.5]);
    expect(right.takes[0]!.id).not.toBe(c.takes[0]!.id);
  });

  it('split with nothing under the position is an error', () => {
    const song = songWith(audioClip(0, 4));
    expect(() => splitClips(song, 10)).toThrow(/No clip at beat 10/);
  });

  it('split on a drum clip moves the notes to the part they sound in', () => {
    const song = songWith();
    const d = drumClip(0, 8, [
      [1, 'kick'],
      [5, 'snare'],
    ]);
    drums(song).clips = [d];
    const [rightId] = splitClips(song, 4, undefined, [drums(song).id]);
    const right = drums(song).clips.find((x) => x.id === rightId)!;
    expect(d.kind === 'drums' && d.notes.map((n) => [n.beat, n.drum])).toEqual([[1, 'kick']]);
    expect(right.kind === 'drums' && right.notes.map((n) => [n.beat, n.drum])).toEqual([
      [1, 'snare'],
    ]);
  });

  it('duplicate lands right after the last clip, keeping spacing and offsets', () => {
    const a = audioClip(0, 2, [{ offset: 1 }]);
    const b = audioClip(3, 1, [{ offset: 5 }]);
    const song = songWith(a, b);
    const created = duplicateClips(song, [b.id, a.id]);
    const copies = created.map((cid) => audio(guitar(song).clips.find((x) => x.id === cid)));
    expect(copies.map((x) => [x.start, x.length, x.takes[0]!.offset])).toEqual([
      [4, 2, 1],
      [7, 1, 5],
    ]);
  });

  it('duplicate with count 3 repeats a clip end to end, overwriting what lies there', () => {
    const a = audioClip(2, 4, [{ offset: 1 }]);
    const inTheWay = audioClip(9, 2);
    const song = songWith(a, inTheWay);
    const created = duplicateClips(song, [a.id], 3);
    expect(created).toHaveLength(3);
    const copies = created.map((cid) => audio(guitar(song).clips.find((x) => x.id === cid)));
    expect(copies.map((x) => [x.start, x.length, x.takes[0]!.offset])).toEqual([
      [6, 4, 1],
      [10, 4, 1],
      [14, 4, 1],
    ]);
    // Exactly what one duplicate does with a clip under its copy: overwrite.
    expect(guitar(song).clips.map((c) => c.id)).toEqual([a.id, ...created]);
  });

  it('a repeated two-clip selection keeps its gap; ids come in timeline order', () => {
    const a = audioClip(0, 2);
    const b = audioClip(3, 1);
    const song = songWith(a, b);
    const created = duplicateClips(song, [b.id, a.id], 2);
    const starts = created.map((cid) => guitar(song).clips.find((x) => x.id === cid)!.start);
    expect(starts).toEqual([4, 7, 8, 11]);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 2],
      [3, 1],
      [4, 2],
      [7, 1],
      [8, 2],
      [11, 1],
    ]);
  });

  it('repeats a drum clip with its notes', () => {
    const song = songWith();
    const beat = drumClip(0, 4, [
      [0, 'kick'],
      [2, 'snare'],
    ]);
    drums(song).clips = [beat];
    const created = duplicateClips(song, [beat.id], 2);
    expect(drums(song).clips.map((c) => c.start)).toEqual([0, 4, 8]);
    for (const cid of created) {
      const c = drums(song).clips.find((x) => x.id === cid)!;
      expect(c.kind === 'drums' && c.notes.map((n) => [n.beat, n.drum])).toEqual([
        [0, 'kick'],
        [2, 'snare'],
      ]);
    }
  });

  it('moving onto another clip overwrites it; moving to another track checks the kind', () => {
    const a = audioClip(0, 4);
    const b = audioClip(4, 4, [{ offset: 0 }]);
    const song = songWith(a, b);
    moveClips(song, [a.id], 2);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [2, 4],
      [6, 2],
    ]);
    expect(audio(guitar(song).clips[1]).takes[0]!.offset).toBe(1);
    moveClips(song, [a.id], -100, vocals(song).id);
    expect(vocals(song).clips.map((c) => c.start)).toEqual([0]);
    expect(() => moveClips(song, [a.id], 0, drums(song).id)).toThrow(/audio clip/);
  });

  it('a move that would pass the song start stops at beat 0 and keeps the group shape', () => {
    const a = audioClip(2, 1);
    const b = audioClip(5, 1);
    const song = songWith(a, b);
    expect(moveClips(song, [a.id, b.id], -10)).toBe(-2);
    expect([a.start, b.start]).toEqual([0, 3]);
  });

  it('says how far the clips really moved: the asked delta, the clamped one, or 0 at the start', () => {
    const a = audioClip(0, 1);
    const b = audioClip(5, 1);
    const song = songWith(a, b);
    expect(moveClips(song, [b.id], 1.5)).toBe(1.5);
    expect(moveClips(song, [b.id], -2)).toBe(-2);
    expect(moveClips(song, [a.id], -3)).toBe(0);
    expect(a.start).toBe(0);
  });

  it('a group from several tracks changes tracks as one, and only where all of it fits', () => {
    const song = songWith(audioClip(0, 4), audioClip(8, 4));
    const [riff, late] = guitar(song).clips.map((c) => c.id);
    vocals(song).clips = [audioClip(2, 4)];
    const voice = vocals(song).clips[0]!.id;
    // GUITAR, VOCALS, DRUMS, DOUBLE, HARMONY
    for (const name of ['DOUBLE', 'HARMONY'])
      song.tracks.push({ ...structuredClone(guitar(song)), id: `trk-${name}`, name, clips: [] });
    const where = () =>
      song.tracks.map((t) => t.clips.map((c) => [c.id, c.start])).filter((row) => row.length > 0);

    const before = where();
    expect(() => moveClips(song, [riff!, voice], 1, undefined, 1)).toThrow(
      /audio clip cannot go on drums track DRUMS/,
    );
    expect(() => moveClips(song, [riff!, voice], 1, undefined, 4)).toThrow(
      /cannot go 4 tracks down: the song has no track there/,
    );
    expect(() => moveClips(song, [voice], 1, undefined, -2)).toThrow(/cannot go 2 tracks up/);
    expect(() => moveClips(song, [voice], 1, guitar(song).id, 1)).toThrow(/toTrackId or rows/);
    expect(where()).toEqual(before);

    expect(moveClips(song, [riff!, voice], 1, undefined, 3)).toBe(1);
    expect(where()).toEqual([[[late, 8]], [[riff, 1]], [[voice, 3]]]);
    // One row up, the upper clip gives its place to the lower one and is not cut by it.
    expect(moveClips(song, [riff!, voice], 0, undefined, 0)).toBe(0);
    song.tracks.splice(2, 1);
    moveClips(song, [riff!, voice], 0, undefined, -1);
    expect(song.tracks.map((t) => t.clips.map((c) => [c.id, c.start, c.length]))).toEqual([
      [[late, 8, 4]],
      [[riff, 1, 4]],
      [[voice, 3, 4]],
      [],
    ]);
  });

  it('copyClips leaves the clips where they are and puts copies there, with ids of their own', () => {
    const song = songWith(audioClip(0, 4, [{ offset: 1 }, { offset: 2 }]), audioClip(4, 2));
    const [a, b] = guitar(song).clips;
    const { moved, created } = copyClips(song, [a!.id, b!.id], 6);
    expect(moved).toBe(6);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 4],
      [4, 2],
      [6, 4],
      [10, 2],
    ]);
    expect(guitar(song).clips.map((c) => c.id)).toEqual([a!.id, b!.id, ...created]);
    const copy = audio(guitar(song).clips[2]);
    expect(copy.takes.map((t) => t.offset)).toEqual([1, 2]);
    expect(copy.takes[0]!.id).not.toBe(audio(a).takes[0]!.id);
    // Onto another track, held back by the song start as a move is.
    const over = copyClips(song, [b!.id], -10, vocals(song).id);
    expect(over.moved).toBe(-4);
    expect(vocals(song).clips.map((c) => [c.id, c.start])).toEqual([[over.created[0], 0]]);
    expect(b!.start).toBe(4);
    expect(() => copyClips(song, [a!.id], 0, drums(song).id)).toThrow(/audio clip/);
  });

  it('a copy that lands on its own clip lies over it, as every clip does', () => {
    const song = songWith(audioClip(0, 8));
    const { created } = copyClips(song, [guitar(song).clips[0]!.id], 4);
    expect(guitar(song).clips.map((c) => [c.id, c.start, c.length])).toEqual([
      [expect.any(String), 0, 4],
      [created[0], 4, 8],
    ]);
  });

  it('delete removes clips; unknown ids are errors', () => {
    const a = audioClip(0, 1);
    const song = songWith(a);
    expect(() => deleteClips(song, ['nope'])).toThrow(/No clip nope/);
    deleteClips(song, [a.id]);
    expect(guitar(song).clips).toEqual([]);
  });

  it('setTake picks an existing take only', () => {
    const c = audioClip(0, 4, [{}, {}]);
    const song = songWith(c);
    setTake(song, c.id, 1);
    expect(c.activeTake).toBe(1);
    expect(() => setTake(song, c.id, 2)).toThrow(/no take 3/);
  });

  it('fades are clamped to the clip', () => {
    const c = audioClip(0, 2);
    const song = songWith(c);
    setClipFades(song, c.id, 5, 5);
    expect([c.fadeIn, c.fadeOut]).toEqual([1, 0]);
  });

  it('paste lands clipboard clips at the position with fresh ids, refusing escapes', () => {
    const song = songWith();
    const created = pasteClips(
      song,
      [audioClip(1, 2, [{ file: 'audio/x.wav', offset: 3 }])],
      guitar(song).id,
      8,
    );
    expect(guitar(song).clips.map((c) => [c.id, c.start])).toEqual([[created[0], 9]]);
    expect(() =>
      pasteClips(song, [audioClip(0, 1, [{ file: '../../etc/passwd' }])], guitar(song).id, 0),
    ).toThrow(/plain file name inside audio/);
    expect(() => pasteClips(song, [drumClip(0, 4)], guitar(song).id, 0)).toThrow(/drum clip/);
  });

  it('tempo change keeps recorded audio in place in seconds', () => {
    const c = audioClip(8, 4, [{ offset: 2 }]);
    const song = songWith(c);
    setTempo(song, 60);
    expect([c.start, c.length, c.takes[0]!.offset]).toEqual([4, 2, 2]);
  });
});

describe('clip.join', () => {
  it('merges split pieces of one multi-take clip back without new audio', () => {
    const c = audioClip(0, 8, [{ offset: 0 }, { file: 'audio/b.wav', offset: 1 }]);
    const song = songWith(c);
    splitClips(song, 3);
    splitClips(song, 5);
    const ids = guitar(song).clips.map((x) => x.id);
    const plan = planJoin(song, ids);
    expect(mergeJoin(song, plan)).toBe(c.id);
    expect(guitar(song).clips).toHaveLength(1);
    expect([c.start, c.length]).toEqual([0, 8]);
    expect(c.takes.map((t) => [t.file, t.offset])).toEqual([
      ['audio/a.wav', 0],
      ['audio/b.wav', 1],
    ]);
  });

  it('keeps only the playing take when other takes are not contiguous', () => {
    const a = audioClip(0, 2, [{ offset: 0 }, { file: 'audio/z.wav', offset: 9 }]);
    const b = audioClip(2, 2, [{ offset: 1 }]);
    const song = songWith(a, b);
    expect(mergeJoin(song, planJoin(song, [a.id, b.id]))).toBe(a.id);
    expect(a.takes.map((t) => t.offset)).toEqual([0]);
    expect(a.length).toBe(4);
  });

  it('needs consolidation for a gap, another file, a different gain or inner fades', () => {
    const cases: [AudioClip, AudioClip][] = [
      [audioClip(0, 2), audioClip(3, 2, [{ offset: 1.5 }])],
      [audioClip(0, 2), audioClip(2, 2, [{ file: 'audio/b.wav', offset: 1 }])],
      [audioClip(0, 2), audioClip(2, 2, [{ offset: 1 }], { gain: -3 })],
      [audioClip(0, 2, [{}], { fadeOut: 0.1 }), audioClip(2, 2, [{ offset: 1 }])],
      [audioClip(0, 2), audioClip(2, 2, [{ offset: 0.9 }])],
    ];
    for (const [a, b] of cases) {
      const song = songWith(a, b);
      expect(mergeJoin(song, planJoin(song, [a.id, b.id]))).toBeNull();
      expect(guitar(song).clips).toHaveLength(2);
    }
  });

  it('a consolidated join is one clip with one take from the new file, outer fades kept', () => {
    const a = audioClip(1, 2, [{}], { fadeIn: 0.2, gain: -6 });
    const b = audioClip(4, 2, [{ file: 'audio/b.wav' }], { fadeOut: 0.3 });
    const song = songWith(a, b);
    const id = consolidatedJoin(song, planJoin(song, [b.id, a.id]), 'audio/guitar-joined.wav');
    expect(guitar(song).clips).toEqual([
      {
        id,
        kind: 'audio',
        name: 'Clip',
        start: 1,
        length: 5,
        gain: 0,
        fadeIn: 0.2,
        fadeOut: 0.3,
        takes: [{ id: expect.any(String), file: 'audio/guitar-joined.wav', offset: 0 }],
        activeTake: 0,
      },
    ]);
  });

  it('joins drum clips by moving the notes into the first', () => {
    const song = songWith();
    const a = drumClip(0, 4, [[1, 'kick']]);
    const b = drumClip(4, 4, [[0, 'snare']]);
    drums(song).clips = [a, b];
    expect(mergeJoin(song, planJoin(song, [a.id, b.id]))).toBe(a.id);
    expect(a.notes.map((n) => [n.beat, n.drum])).toEqual([
      [1, 'kick'],
      [4, 'snare'],
    ]);
    expect(a.length).toBe(8);
  });

  it('refuses to join over a clip that is not part of the join', () => {
    const a = audioClip(0, 2);
    const b = audioClip(2, 2, [{ file: 'audio/b.wav' }]);
    const c = audioClip(4, 2, [{ offset: 2 }]);
    const song = songWith(a, b, c);
    expect(() => planJoin(song, [a.id, c.id])).toThrow(/Another clip lies between/);
  });

  it('refuses one clip or clips on two tracks', () => {
    const a = audioClip(0, 2);
    const song = songWith(a);
    const v = audioClip(0, 2);
    vocals(song).clips = [v];
    expect(() => planJoin(song, [a.id])).toThrow(/at least two/);
    expect(() => planJoin(song, [a.id, v.id])).toThrow(/one track/);
  });
});
