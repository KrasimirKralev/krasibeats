// drums.addNotes / drums.setNotes: many hits in one call and one undo step, the same checks as
// drums.addNote per hit (docs/api.md).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import type { DrumClip } from '../model/types.ts';

let h: Harness;
let clipId: string;

const notesOf = (id: string) =>
  (h.core.song.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as DrumClip).notes;
const shape = (id: string) => notesOf(id).map((n) => [n.beat, n.drum, n.velocity]);
const undoDepth = () => h.core.undo.history().undo.length;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Parts drums' });
  const drums = h.core.song.tracks.find((t) => t.kind === 'drums')!.id;
  ({ clipId } = await h.run<{ clipId: string }>('drums.addClip', {
    trackId: drums,
    start: 4,
    length: 8,
  }));
});

describe('drums.addNotes', () => {
  it('adds every hit in one undo step, velocity 100 by default', async () => {
    const before = undoDepth();
    const { noteIds } = await h.run<{ noteIds: string[] }>('drums.addNotes', {
      clipId,
      notes: [
        { beat: 0, drum: 'kick' },
        { beat: 1, drum: 'snare', velocity: 90 },
        { beat: 0.5, drum: 'hatClosed', velocity: 60 },
      ],
    });
    expect(noteIds).toHaveLength(3);
    expect(new Set(noteIds).size).toBe(3);
    expect(shape(clipId)).toEqual([
      [0, 'kick', 100],
      [0.5, 'hatClosed', 60],
      [1, 'snare', 90],
    ]);
    expect(undoDepth()).toBe(before + 1);
    expect(h.core.undo.undoLabel).toBe('Add hits');
    await h.run('undo');
    expect(notesOf(clipId)).toEqual([]);
  });

  it('a hit of the same drum on the same beat takes the new velocity, as drums.addNote does', async () => {
    const { noteId } = await h.run<{ noteId: string }>('drums.addNote', {
      clipId,
      beat: 2,
      drum: 'snare',
    });
    const { noteIds } = await h.run<{ noteIds: string[] }>('drums.addNotes', {
      clipId,
      notes: [
        { beat: 2, drum: 'snare', velocity: 40 },
        { beat: 2, drum: 'kick', velocity: 70 },
      ],
    });
    expect(noteIds[0]).toBe(noteId);
    expect(shape(clipId)).toEqual([
      [2, 'kick', 70],
      [2, 'snare', 40],
    ]);
  });

  it('refuses the whole call when one hit is outside the clip, an unknown drum or a bad velocity', async () => {
    const rev = h.core.rev;
    await expect(
      h.run('drums.addNotes', {
        clipId,
        notes: [
          { beat: 0, drum: 'kick' },
          { beat: 8, drum: 'snare' },
        ],
      }),
    ).rejects.toThrow(/Beat 8 is outside the clip \(0 to 8\)/);
    expect(notesOf(clipId)).toEqual([]);
    expect(h.core.rev).toBe(rev);
    await expect(
      h.run('drums.addNotes', { clipId, notes: [{ beat: 0, drum: 'cowbell' }] }),
    ).rejects.toThrow(/args\.notes\[0\]\.drum must be one of kick/);
    await expect(
      h.run('drums.addNotes', { clipId, notes: [{ beat: 0, drum: 'kick', velocity: 128 }] }),
    ).rejects.toThrow(/args\.notes\[0\]\.velocity must be between 1 and 127/);
    await expect(h.run('drums.addNotes', { clipId, notes: [] })).rejects.toThrow(/at least 1/);
    await expect(
      h.run('drums.addNotes', { clipId: 'nope', notes: [{ beat: 0, drum: 'kick' }] }),
    ).rejects.toThrow(/No clip nope/);
    const audio = h.core.song.tracks[0]!.id;
    await h.wav('g.wav', 2);
    const pasted = await h.run<{ created: string[] }>('clip.paste', {
      trackId: audio,
      at: 0,
      clips: [
        {
          kind: 'audio',
          start: 0,
          length: 4,
          takes: [{ file: 'audio/g.wav', offset: 0 }],
        },
      ],
    });
    await expect(
      h.run('drums.addNotes', { clipId: pasted.created[0], notes: [{ beat: 0, drum: 'kick' }] }),
    ).rejects.toThrow(/not a drum clip/);
  });

  it('takes 2000 hits and refuses 2001', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ beat: (i % 32) / 4, drum: 'ride' }));
    // 32 distinct beats: the rest fold onto them (same drum, same beat).
    await h.run('drums.addNotes', { clipId, notes: many });
    expect(notesOf(clipId)).toHaveLength(32);
    await expect(
      h.run('drums.addNotes', { clipId, notes: [...many, { beat: 0, drum: 'kick' }] }),
    ).rejects.toThrow(/more than 2000 items/);
  });
});

describe('drums.setNotes', () => {
  it('replaces every hit of the clip in one undo step', async () => {
    await h.run('drums.addNotes', {
      clipId,
      notes: [
        { beat: 0, drum: 'kick' },
        { beat: 1, drum: 'snare' },
      ],
    });
    const before = undoDepth();
    const { noteIds } = await h.run<{ noteIds: string[] }>('drums.setNotes', {
      clipId,
      notes: [
        { beat: 3, drum: 'crash', velocity: 120 },
        { beat: 2, drum: 'tomFloor' },
      ],
    });
    expect(noteIds).toHaveLength(2);
    expect(shape(clipId)).toEqual([
      [2, 'tomFloor', 100],
      [3, 'crash', 120],
    ]);
    expect(undoDepth()).toBe(before + 1);
    expect(h.core.undo.undoLabel).toBe('Replace hits');
    await h.run('undo');
    expect(shape(clipId)).toEqual([
      [0, 'kick', 100],
      [1, 'snare', 100],
    ]);
  });

  it('an empty list clears the clip; a bad hit changes nothing', async () => {
    await h.run('drums.addNotes', { clipId, notes: [{ beat: 0, drum: 'kick' }] });
    await expect(
      h.run('drums.setNotes', {
        clipId,
        notes: [
          { beat: 1, drum: 'snare' },
          { beat: -1, drum: 'snare' },
        ],
      }),
    ).rejects.toThrow(/args\.notes\[1\]\.beat must be between 0 and 100000/);
    await expect(
      h.run('drums.setNotes', { clipId, notes: [{ beat: 9, drum: 'snare' }] }),
    ).rejects.toThrow(/Beat 9 is outside the clip/);
    expect(shape(clipId)).toEqual([[0, 'kick', 100]]);
    const { noteIds } = await h.run<{ noteIds: string[] }>('drums.setNotes', { clipId, notes: [] });
    expect(noteIds).toEqual([]);
    expect(notesOf(clipId)).toEqual([]);
  });
});

describe('drums.notes', () => {
  type Hit = { id: string; beat: number; drum: string; velocity: number };
  const played = [
    { beat: 3.5, drum: 'crash', velocity: 117 },
    { beat: 0, drum: 'snare', velocity: 64 },
    { beat: 0, drum: 'kick', velocity: 101 },
    { beat: 4.003, drum: 'hatClosed', velocity: 57 },
    { beat: 7.75, drum: 'tomFloor', velocity: 93 },
  ];

  it('gives every hit with its id and exact velocity, by beat, without an undo step', async () => {
    const { noteIds } = await h.run<{ noteIds: string[] }>('drums.addNotes', {
      clipId,
      notes: played,
    });
    const song = JSON.stringify(h.core.song);
    const before = undoDepth();
    const { notes } = await h.run<{ notes: Hit[] }>('drums.notes', { clipId });
    expect(notes).toEqual([
      { id: noteIds[2], beat: 0, drum: 'kick', velocity: 101 },
      { id: noteIds[1], beat: 0, drum: 'snare', velocity: 64 },
      { id: noteIds[0], beat: 3.5, drum: 'crash', velocity: 117 },
      { id: noteIds[3], beat: 4.003, drum: 'hatClosed', velocity: 57 },
      { id: noteIds[4], beat: 7.75, drum: 'tomFloor', velocity: 93 },
    ]);
    expect(undoDepth()).toBe(before);
    expect(JSON.stringify(h.core.song)).toBe(song);
  });

  it('start and end (clip beats) give one stretch: from start, up to but not at end', async () => {
    await h.run('drums.addNotes', { clipId, notes: played });
    const beats = async (args: object) =>
      (await h.run<{ notes: Hit[] }>('drums.notes', { clipId, ...args })).notes.map((n) => n.beat);
    expect(await beats({ start: 3.5, end: 7.75 })).toEqual([3.5, 4.003]);
    expect(await beats({ start: 4 })).toEqual([4.003, 7.75]);
    expect(await beats({ end: 0.001 })).toEqual([0, 0]);
    expect(await beats({ start: 5, end: 7 })).toEqual([]);
    await expect(h.run('drums.notes', { clipId, start: 4, end: 4 })).rejects.toThrow(
      'end must be after start',
    );
  });

  it('a clip that is not a drum clip is refused in plain words', async () => {
    const guitar = h.core.song.tracks.find((t) => t.name === 'GUITAR')!.id;
    const file = await h.wav('g.wav', 2);
    const { created } = await h.run<{ created: string[] }>('clip.paste', {
      trackId: guitar,
      at: 0,
      clips: [
        {
          kind: 'audio',
          name: 'Clip',
          start: 0,
          length: 4,
          gain: 0,
          fadeIn: 0,
          fadeOut: 0,
          takes: [{ id: 'x', file, offset: 0 }],
          activeTake: 0,
        },
      ],
    });
    await expect(h.run('drums.notes', { clipId: created[0] })).rejects.toThrow(
      `Clip ${created[0]} is not a drum clip`,
    );
    await expect(h.run('drums.notes', { clipId: 'clip-none' })).rejects.toThrow(
      'No clip clip-none',
    );
  });
});
