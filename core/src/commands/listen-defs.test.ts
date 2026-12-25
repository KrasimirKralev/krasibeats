// analysis.listen through Core.execute: the agent's way to hear a track (docs/api.md).
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { hearingsInLine } from '../audio/listen.ts';
import { synthGuitar, writeFloatWav } from '../audio/listen-synth.ts';
import { eighths } from '../audio/listen-testkit.ts';
import type { ListenResult } from '../audio/listen-types.ts';
import { COMMANDS } from './registry.ts';

let h: Harness;
const guitar = () => h.core.song.tracks[0]!.id;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Hear' });
});

async function riffClip(start: number): Promise<string> {
  const sound = synthGuitar({ tempo: 120, notes: eighths(40, 0, 16), beats: 16, drive: 7 });
  await writeFloatWav(join(h.core.songDir, 'audio', 'riff.wav'), [sound], 48000);
  return addAudioClip(h, guitar(), start, 16, 'audio/riff.wav');
}

describe('analysis.listen', () => {
  it('is read-only, unqueued and offered to the agent', () => {
    const def = COMMANDS.get('analysis.listen')!;
    expect(def.undo).toBe('none');
    expect(def.unqueued).toBe(true);
    expect(def.tool).not.toBe(false);
  });

  it('hears a track and a clip, and changes nothing', async () => {
    const clipId = await riffClip(4);
    const rev = h.core.rev;
    const byTrack = await h.run<ListenResult>('analysis.listen', { trackId: guitar() });
    expect(byTrack.data.start).toBe(4);
    expect(byTrack.data.bars[0]!.root).toBe(40);
    expect(byTrack.text).toMatch(/^Heard track GUITAR/);
    const byClip = await h.run<ListenResult>('analysis.listen', { clipId, start: 8, end: 12 });
    expect([byClip.data.start, byClip.data.end]).toEqual([8, 12]);
    expect(h.core.rev).toBe(rev);
  });

  it('the agent gets only the text; the window and the writers keep the data', async () => {
    await riffClip(0);
    const forAgent = await h.run<Record<string, unknown>>(
      'analysis.listen',
      { trackId: guitar() },
      'turn-1',
    );
    expect(Object.keys(forAgent)).toEqual(['text']);
    expect(forAgent.text).toMatch(/^Heard track GUITAR/);
    const forWindow = await h.run<ListenResult>('analysis.listen', { trackId: guitar() });
    expect(Object.keys(forWindow).sort()).toEqual(['data', 'text']);
    expect(forWindow.text).toBe(forAgent.text);
  });

  it('refuses bad arguments with plain words', async () => {
    await riffClip(0);
    const bad = (args: unknown, re: RegExp) =>
      expect(h.run('analysis.listen', args)).rejects.toThrow(re);
    await bad({}, /exactly one of trackId or clipId/);
    await bad({ trackId: 'nope' }, /No track nope/);
    await bad({ clipId: 'nope' }, /No clip nope/);
    await bad({ trackId: guitar(), start: -1 }, /between 0 and/);
    await bad({ trackId: guitar(), loud: true }, /Unknown argument/);
  });

  it('refuses during a take', async () => {
    await riffClip(0);
    await h.run('track.arm', { trackId: h.core.song.tracks[1]!.id, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 20 });
    try {
      await expect(h.run('analysis.listen', { trackId: guitar() })).rejects.toThrow(
        /^Stop recording first$/,
      );
    } finally {
      await new Promise((r) => setTimeout(r, 100));
      await h.run('transport.stop');
    }
  });
});

describe('closing the core', () => {
  it('stops a hearing that is running instead of leaving its worker on', async () => {
    const own = await startHarness();
    let closed = false;
    try {
      const sound = synthGuitar({ tempo: 120, notes: eighths(40, 0, 240), beats: 240, drive: 6 });
      await writeFloatWav(join(own.core.songDir, 'audio', 'long.wav'), [sound], 48000);
      const clipId = await addAudioClip(own, own.core.song.tracks[0]!.id, 0, 240, 'audio/long.wav');
      const heard = own.run('analysis.listen', { clipId });
      const ended = expect(heard).rejects.toThrow('The hearing was stopped');
      for (let i = 0; i < 200 && hearingsInLine().running === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(hearingsInLine().running).toBe(1);
      closed = true;
      await own.close();
      await ended;
      expect(hearingsInLine()).toEqual({ running: 0, waiting: 0 });
    } finally {
      if (!closed) await own.close();
    }
  });
});
