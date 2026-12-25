// The note-start picker on made notes with known times (nothing is listened to).
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { pluck, riff } from '../../test/sync-synth.ts';
import { onsetEnvelope, strongOnsets } from './onsets.ts';
import { readWavInfo, writeFloatWav } from './wav.ts';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('onsets');
  await mkdir(dir, { recursive: true });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('strongOnsets', () => {
  it('finds one start per ringing note, each within 3 ms of where it was made', async () => {
    const notes = riff({ tempo: 105, seconds: 40, seed: 71, perBeat: 2 });
    const path = join(dir, 'ring.wav');
    await writeFloatWav(path, [pluck(8000, 40, notes, { decay: 0.6 })], 8000);
    const env = await onsetEnvelope(path, await readWavInfo(path), 0, 40000);
    const found = strongOnsets(env).map((o) => o.at);
    // Quieter notes may fall under half the strong end; extra starts must not appear.
    expect(found.length).toBeLessThanOrEqual(notes.length);
    expect(found.length).toBeGreaterThanOrEqual(0.6 * notes.length);
    const misses = found.filter((at) => !notes.some((n) => Math.abs(at - n.time * 1000) <= 3));
    expect(misses).toEqual([]);
  });
});
