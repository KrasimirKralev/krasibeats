// "CONSOLIDATE CLIPS" on a track = clip.join with every clip of that track. What it does with gaps,
// several takes, one clip and a missing recording, through Core.execute.
import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { readWavFrames, readWavInfo } from '../audio/wav.ts';
import { takesLostByJoin } from '../model/clip-ops.ts';
import type { AudioClip, Song } from '../model/types.ts';

let h: Harness;
const song = (): Song => h.core.song;
const guitar = () => song().tracks[0]!;
const clipsOf = () => guitar().clips as AudioClip[];
/** What the window sends for CONSOLIDATE CLIPS. */
const consolidate = () =>
  h.run<{ clipId: string; droppedTakes: number }>('clip.join', {
    clipIds: clipsOf().map((c) => c.id),
  });

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Consolidate' });
});

async function audioFolder(): Promise<Record<string, string>> {
  const dir = join(h.core.songDir, 'audio');
  const out: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    out[name] = createHash('sha256')
      .update(await readFile(join(dir, name)))
      .digest('hex');
  }
  return out;
}

/** Samples of a take file at the song's seconds `at` (48 kHz files from the harness). */
async function sampleAt(file: string, seconds: number[]): Promise<number[]> {
  const path = join(h.core.songDir, file);
  const info = await readWavInfo(path);
  return Promise.all(
    seconds.map(async (s) => (await readWavFrames(path, info, Math.round(s * 48000), 1))[0]![0]!),
  );
}

describe('CONSOLIDATE CLIPS (clip.join on every clip of a track)', () => {
  it('joins clips with gaps into one clip that plays silence in the gaps', async () => {
    const a = await h.wav('a.wav', 2, 0.5);
    const b = await h.wav('b.wav', 2, 0.25);
    await addAudioClip(h, guitar().id, 0, 4, a);
    await addAudioClip(h, guitar().id, 8, 4, b);
    const before = await audioFolder();
    const { clipId, droppedTakes } = await consolidate();
    expect(droppedTakes).toBe(0);
    expect(clipsOf()).toHaveLength(1);
    const joined = clipsOf()[0]!;
    expect(joined).toMatchObject({ id: clipId, start: 0, length: 12, activeTake: 0 });
    expect(joined.takes).toHaveLength(1);
    // 120 bpm: A plays 0-2 s, the gap 2-4 s, B 4-6 s.
    expect(await sampleAt(joined.takes[0]!.file, [0.5, 1.9, 2.5, 3.9, 4.5, 5.9])).toEqual([
      0.5, 0.5, 0, 0, 0.25, 0.25,
    ]);
    // The old recordings stay as they were; one new file appears.
    const after = await audioFolder();
    for (const [name, hash] of Object.entries(before)) expect(after[name]).toBe(hash);
    expect(Object.keys(after).length).toBe(Object.keys(before).length + 1);
    expect(h.core.undo.undoLabel).toBe('Join');
    await h.run('undo');
    expect(clipsOf().map((c) => [c.start, c.length])).toEqual([
      [0, 4],
      [8, 4],
    ]);
  });

  it('keeps only the playing take of a clip with several takes, and says so', async () => {
    const one = await h.wav('take1.wav', 2, 0.5);
    const two = await h.wav('take2.wav', 2, 0.125);
    const b = await h.wav('b.wav', 2, 0.25);
    const { created } = await h.run<{ created: string[] }>('clip.paste', {
      trackId: guitar().id,
      at: 0,
      clips: [
        {
          kind: 'audio',
          name: 'Riff',
          start: 0,
          length: 4,
          takes: [
            { id: 'x', file: one, offset: 0 },
            { id: 'y', file: two, offset: 0 },
          ],
          activeTake: 1,
        },
      ],
    });
    await addAudioClip(h, guitar().id, 6, 4, b);
    const ids = clipsOf().map((c) => c.id);
    expect(takesLostByJoin(song(), ids)).toEqual([{ clipId: created[0], name: 'Riff', lost: 1 }]);
    const { droppedTakes } = await consolidate();
    expect(droppedTakes).toBe(1);
    const joined = clipsOf()[0]!;
    expect(joined.takes).toHaveLength(1);
    // The playing take (take 2) is what the new file holds; take 1's file stays on disk.
    expect(await sampleAt(joined.takes[0]!.file, [1])).toEqual([0.125]);
    expect(Object.keys(await audioFolder())).toContain('take1.wav');
    await h.run('undo');
    expect(clipsOf()[0]!.takes.map((t) => t.file)).toEqual([one, two]);
  });

  it('keeps every take when the clips are pieces of one multi-take clip', async () => {
    const one = await h.wav('take1.wav', 4, 0.5);
    const two = await h.wav('take2.wav', 4, 0.125);
    const { created } = await h.run<{ created: string[] }>('clip.paste', {
      trackId: guitar().id,
      at: 0,
      clips: [
        {
          kind: 'audio',
          name: 'Riff',
          start: 0,
          length: 8,
          takes: [
            { id: 'x', file: one, offset: 0 },
            { id: 'y', file: two, offset: 0 },
          ],
          activeTake: 0,
        },
      ],
    });
    await h.run('clip.split', { at: 4, clipIds: [created[0]!] });
    expect(
      takesLostByJoin(
        song(),
        clipsOf().map((c) => c.id),
      ),
    ).toEqual([]);
    const { droppedTakes } = await consolidate();
    expect(droppedTakes).toBe(0);
    expect(clipsOf()[0]!.takes.map((t) => t.file)).toEqual([one, two]);
  });

  it('refuses a track with one clip (there is nothing to join)', async () => {
    await addAudioClip(h, guitar().id, 0, 4, await h.wav('a.wav', 2));
    await expect(consolidate()).rejects.toThrow(/at least 2/);
  });

  it('refuses, changing nothing, when a recording it would render is missing', async () => {
    const a = await h.wav('a.wav', 2, 0.5);
    const gone = await h.wav('gone.wav', 2, 0.25);
    await addAudioClip(h, guitar().id, 0, 4, a);
    await addAudioClip(h, guitar().id, 8, 4, gone);
    await rm(join(h.core.songDir, gone));
    const before = await audioFolder();
    const rev = h.core.rev;
    await expect(consolidate()).rejects.toThrow(
      /audio\/gone\.wav .*missing or cannot be read.*Nothing was joined/,
    );
    expect(h.core.rev).toBe(rev);
    expect(clipsOf()).toHaveLength(2);
    expect(await audioFolder()).toEqual(before);
  });

  it('still merges pieces of one missing file: nothing is rendered, the file stays named', async () => {
    const gone = await h.wav('gone.wav', 4, 0.25);
    const id = await addAudioClip(h, guitar().id, 0, 8, gone);
    await h.run('clip.split', { at: 4, clipIds: [id] });
    await rm(join(h.core.songDir, gone));
    await consolidate();
    expect(clipsOf()).toHaveLength(1);
    expect(clipsOf()[0]!.takes.map((t) => t.file)).toEqual([gone]);
  });
});
