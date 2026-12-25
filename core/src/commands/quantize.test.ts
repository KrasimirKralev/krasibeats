// drums.quantize: hits onto the song's grid, never out of their clip, one undo step.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import type { DrumClip, DrumId } from '../model/types.ts';

type Hit = [beat: number, drum: DrumId, velocity: number];

let h: Harness;
let drums: string;
beforeEach(async () => {
  h = await startHarness();
  drums = h.core.song.tracks.find((t) => t.kind === 'drums')!.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const undoSteps = () => h.core.undo.history().undo.length;
const notes = (clipId: string) =>
  (h.core.song.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId) as DrumClip).notes;
const hits = (clipId: string): Hit[] =>
  notes(clipId)
    .map((n): Hit => [Math.round(n.beat * 1e6) / 1e6, n.drum, n.velocity])
    .sort((a, b) => a[0] - b[0]);
const beats = (clipId: string) => hits(clipId).map(([beat]) => beat);
const quantize = async (args: object) =>
  (await h.run<{ moved: number }>('drums.quantize', args)).moved;

/** A drum clip with these hits; answers its id and the ids of the hits in order. */
async function played(at: number, length: number, list: Hit[]) {
  const { clipId } = await h.run<{ clipId: string }>('drums.addClip', {
    trackId: drums,
    start: at,
    length,
  });
  const { noteIds } = await h.run<{ noteIds: string[] }>('drums.addNotes', {
    clipId,
    notes: list.map(([beat, drum, velocity]) => ({ beat, drum, velocity })),
  });
  return { clipId, noteIds };
}
const hats = (...list: number[]): Hit[] => list.map((beat) => [beat, 'hatClosed', 80]);

describe('drums.quantize', () => {
  it.each([
    ['1/4', [0, 1, 1]],
    ['1/8', [0, 0.5, 1]],
    ['1/8T', [0, 0.666667, 1.333333]],
    ['1/16', [0.25, 0.75, 1.25]],
    ['1/16T', [0.166667, 0.666667, 1.166667]],
    ['1/32', [0.125, 0.625, 1.125]],
  ])('%s: each hit goes to the nearest line', async (grid, want) => {
    // Three drums, so that two hits on one line stay two.
    const { clipId } = await played(4, 8, [
      [0.15, 'kick', 100],
      [0.66, 'snare', 90],
      [1.18, 'ride', 80],
    ]);
    expect(await quantize({ clipId, grid })).toBe(3);
    expect(beats(clipId)).toEqual(want);
    const loudness = Object.fromEntries(hits(clipId).map(([, drum, velocity]) => [drum, velocity]));
    expect(loudness).toEqual({ kick: 100, snare: 90, ride: 80 });
  });

  it('is one undo step; hits that sit on the grid already make none', async () => {
    const { clipId } = await played(0, 4, hats(0.02, 0.98, 2, 3.03));
    const steps = undoSteps();
    expect(await quantize({ clipId, grid: '1/8' })).toBe(3);
    expect(beats(clipId)).toEqual([0, 1, 2, 3]);
    expect(undoSteps()).toBe(steps + 1);
    expect(h.core.undo.undoLabel).toBe('Quantize');
    const { rev } = h.core;
    expect(await quantize({ clipId, grid: '1/8' })).toBe(0);
    expect(undoSteps()).toBe(steps + 1);
    expect(h.core.rev).toBe(rev);
    await h.run('undo');
    expect(beats(clipId)).toEqual([0.02, 0.98, 2, 3.03]);
  });

  it('strength moves the hits part of the way', async () => {
    const { clipId } = await played(0, 4, hats(0.1, 0.9));
    expect(await quantize({ clipId, grid: '1/4', strength: 0.5 })).toBe(2);
    expect(beats(clipId)).toEqual([0.05, 0.95]);
    expect(await quantize({ clipId, grid: '1/4', strength: 0 })).toBe(0);
  });

  it('noteIds moves only those', async () => {
    const { clipId, noteIds } = await played(0, 4, hats(0.1, 1.1, 2.1));
    expect(await quantize({ clipId, grid: '1/4', noteIds: [noteIds[1]] })).toBe(1);
    expect(beats(clipId)).toEqual([0.1, 1, 2.1]);
    expect(await quantize({ clipId, grid: '1/4', noteIds: [] })).toBe(0);
  });

  it('the grid is the song: a clip that starts between the lines has its hits put on them', async () => {
    const { clipId } = await played(4.3, 4, hats(0.6, 1.72));
    await quantize({ clipId, grid: '1/4' });
    // Beats 5 and 6 of the song.
    expect(beats(clipId)).toEqual([0.7, 1.7]);
  });

  it('two hits of one drum on one spot become the louder one; other drums stay', async () => {
    const { clipId, noteIds } = await played(0, 4, [
      [0.95, 'snare', 40],
      [1.04, 'snare', 110],
      [1.02, 'kick', 90],
      [2, 'snare', 100],
      [2.1, 'snare', 60],
    ]);
    expect(await quantize({ clipId, grid: '1/8' })).toBe(4);
    expect(hits(clipId)).toEqual([
      [1, 'kick', 90],
      [1, 'snare', 110],
      [2, 'snare', 100],
    ]);
    // The hit that stays is the louder one itself, so what is selected on it stays selected.
    expect(notes(clipId).map((n) => n.id)).toContain(noteIds[1]);
  });

  it('a hit whose line lies outside the clip stays where it was played', async () => {
    // 3.95 was played for the next bar's first beat; pulled back to 3.75 it would be wrong.
    const { clipId } = await played(4, 4, hats(1.1, 3.95));
    expect(await quantize({ clipId, grid: '1/16' })).toBe(1);
    expect(beats(clipId)).toEqual([1, 3.95]);
    const { clipId: late } = await played(12.1, 3.9, hats(0.05, 1));
    await quantize({ clipId: late, grid: '1/4' });
    expect(beats(late)).toEqual([0.05, 0.9]);
  });

  it('refuses in plain words', async () => {
    const { clipId } = await played(0, 4, hats(0.1));
    const bad = (args: object, why: RegExp | string) => expect(quantize(args)).rejects.toThrow(why);
    await bad({ clipId, grid: '1/5' }, /one of 1\/4, 1\/8, 1\/8T, 1\/16, 1\/16T, 1\/32/);
    await bad({ clipId, grid: '1/8', strength: 1.1 }, /between 0 and 1/);
    await bad({ clipId, grid: '1/8', noteIds: ['nope'] }, 'No note nope in clip DRUMS');
    const guitar = h.core.song.tracks[0]!.id;
    const file = await h.wav('riff.wav', 1);
    const { created } = await h.run<{ created: string[] }>('clip.paste', {
      trackId: guitar,
      at: 0,
      clips: [{ kind: 'audio', name: 'RIFF', start: 0, length: 2, takes: [{ file, offset: 0 }] }],
    });
    await bad({ clipId: created[0], grid: '1/8' }, /is not a drum clip/);
    vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    await bad({ clipId, grid: '1/8' }, /^Stop recording first$/);
    vi.restoreAllMocks();
    expect(beats(clipId)).toEqual([0.1]);
  });
});
