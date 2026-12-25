// sync.check and sync.fix through Core.execute, on made recordings (8 kHz WAVs in the song).
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { freeNotes, pluck, riff, shifted, slower } from '../../test/sync-synth.ts';
import type { SynthNote } from '../../test/sync-synth.ts';
import type { SyncReading } from '../audio/parts-types.ts';
import { writeFloatWav } from '../audio/wav.ts';
import type { AudioClip, Song } from '../model/types.ts';
import { SYNC_COMMANDS } from './sync-defs.ts';

const RATE = 8000;
let h: Harness;
let n = 0;
const song = (): Song => h.core.song;
const guitar = () => song().tracks[0]!.id;
const vocals = () => song().tracks[1]!.id;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Sync' });
});

async function take(notes: SynthNote[], seconds: number, seed = 1): Promise<string> {
  await mkdir(join(h.core.songDir, 'audio'), { recursive: true });
  const file = `audio/made-${++n}.wav`;
  await writeFloatWav(join(h.core.songDir, file), [pluck(RATE, seconds, notes, { seed })], RATE);
  return file;
}

/** Every file in the song's audio folder with a hash of its bytes. */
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

const audioClip = (id: string) =>
  song()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id) as AudioClip;

/** Every clip except the ones named, as JSON (to prove nothing else moved). */
const others = (...ids: string[]) =>
  JSON.stringify(
    song()
      .tracks.flatMap((t) => t.clips)
      .filter((c) => !ids.includes(c.id)),
  );

/** What sync.fix says for every clip when asked to line up with the grid (it never does). */
const GRID_WHY =
  'a reading against the grid is rough, chords can read up to 30 ms late: fix it against ' +
  'another recording';
/** The same for drum notes (sync-timbre.test.ts: clean drop-C chords read 14.6 ms late). */
const DRUM_WHY =
  'a reading against drum notes is rough, chords can read up to 15 ms late: fix it against ' +
  'another recording';

interface Fix {
  moved: { clipId: string; ms: number }[];
  skipped: { clipId: string; why: string }[];
}

interface Check {
  reference: string;
  clips: SyncReading[];
  text: string;
}

describe('sync.check', () => {
  it('reads a take 37 ms late against another track, and changes nothing', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 7 });
    await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const late = await addAudioClip(h, vocals(), 0, 40, await take(shifted(notes, 37), 20, 2));
    const rev = h.core.rev;
    const r = await h.run<Check>('sync.check', { reference: guitar() });
    expect(r.reference).toBe(guitar());
    expect(r.clips).toHaveLength(1);
    expect(r.clips[0]).toMatchObject({ clipId: late, trackId: vocals(), verdict: 'late' });
    expect(Math.abs(r.clips[0]!.offsetMs - 37)).toBeLessThanOrEqual(2);
    expect(h.core.rev).toBe(rev);
    expect(h.core.undo.canUndo).toBe(true);
    expect(h.core.undo.undoLabel).not.toMatch(/sync/i);
  });

  it('defaults to the grid and to every audio clip; refuses bad arguments', async () => {
    const notes = riff({ tempo: 120, seconds: 10, seed: 8, shiftMs: 25 });
    await addAudioClip(h, guitar(), 0, 20, await take(notes, 10));
    const r = await h.run<Check>('sync.check', {});
    expect(r.reference).toBe('grid');
    expect(r.clips.map((c) => c.verdict)).toEqual(['late']);
    // Said once, in plain words: the grid reading is rough and FIX needs a track or the drums.
    expect(r.text.match(/rough/g)).toHaveLength(1);
    expect(r.text).toMatch(/up to 30 ms late/);
    expect(r.text).toMatch(/FIX works only against another recording/);
    await expect(h.run('sync.check', { reference: 'nope' })).rejects.toThrow(/No track nope/);
    await expect(h.run('sync.check', { refrence: 'grid' })).rejects.toThrow(/Unknown argument/);
    await expect(h.run('sync.check', { clipIds: [] })).rejects.toThrow(/at least 1/);
    const drums = song().tracks[2]!.id;
    await expect(h.run('sync.check', { trackIds: [drums] })).rejects.toThrow(/drum track/);
  });

  it('is refused while a take records', async () => {
    await addAudioClip(
      h,
      guitar(),
      0,
      20,
      await take(riff({ tempo: 120, seconds: 10, seed: 9 }), 10),
    );
    await h.run('track.arm', { trackId: vocals(), on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    try {
      await expect(h.run('sync.check', {})).rejects.toThrow(/Stop recording first/);
    } finally {
      await h.run('transport.stop');
    }
  });

  // The bound is a wall-clock one, and the whole suite runs many files at once at idle priority:
  // a busy machine once showed 65 ms here while the test alone stays under 50. A real stall (a
  // missing yield) is seconds long and fails every try; a scheduler hiccup passes on the next.
  it(
    'lets the event loop run while it measures three minutes against a track',
    { retry: 2 },
    async () => {
      const seconds = 180;
      const notes = riff({ tempo: 120, seconds, seed: 10 });
      await addAudioClip(h, guitar(), 0, 360, await take(notes, seconds));
      await addAudioClip(h, vocals(), 0, 360, await take(shifted(notes, 20), seconds, 2));
      let done = false;
      const check = h.run<Check>('sync.check', { reference: guitar() }).finally(() => {
        done = true;
      });
      let longest = 0;
      while (!done) {
        const before = performance.now();
        await new Promise((resolve) => setImmediate(resolve));
        longest = Math.max(longest, performance.now() - before);
      }
      const r = await check;
      expect(r.clips[0]!.verdict).toBe('late');
      // A stall this short goes unnoticed by the window's meters and by a landing take.
      console.log(`sync.check longest stall: ${longest.toFixed(1)} ms`);
      expect(longest).toBeLessThan(50);
    },
  );
});

describe('sync.fix', () => {
  it('moves a take 37 ms late at the song start, as one step, and nothing else', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 61 });
    const ref = await addAudioClip(h, guitar(), 0, 40, await take(notes, 20));
    const late = await addAudioClip(h, vocals(), 0, 40, await take(shifted(notes, 37), 20, 2));
    const files = await audioFolder();
    const before = others(late);
    const steps = h.core.undo.history().undo.length;
    const r = await h.run<Fix>('sync.fix', { clipIds: [late], reference: guitar() });
    expect(r.skipped).toEqual([]);
    expect(r.moved).toHaveLength(1);
    expect(r.moved[0]!.clipId).toBe(late);
    expect(Math.abs(r.moved[0]!.ms + 37)).toBeLessThanOrEqual(2);
    // The song start is in the way: the clip stays at 0 and its take starts 37 ms further in.
    const moved = audioClip(late);
    expect(moved.start).toBe(0);
    expect(Math.abs(moved.takes[0]!.offset - 0.037)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(moved.length - (40 - 0.074))).toBeLessThanOrEqual(0.004);
    expect(others(late)).toBe(before);
    expect(audioClip(ref).start).toBe(0);
    expect(await audioFolder()).toEqual(files);
    expect(h.core.undo.history().undo.length).toBe(steps + 1);
    expect(h.core.undo.undoLabel).toBe('Sync clip');
    const again = await h.run<Check>('sync.check', { clipIds: [late], reference: guitar() });
    expect(again.clips[0]!.verdict).toBe('in-sync');
    expect(Math.abs(again.clips[0]!.offsetMs)).toBeLessThanOrEqual(2);
    await h.run('undo');
    expect(audioClip(late)).toMatchObject({ start: 0, length: 40 });
    expect(audioClip(late).takes[0]!.offset).toBe(0);
  });

  it('moves a take 120 ms early between two touching clips without changing them', async () => {
    const notes = riff({ tempo: 120, seconds: 30, seed: 62 });
    await addAudioClip(h, guitar(), 0, 60, await take(notes, 30));
    const other = await take(riff({ tempo: 120, seconds: 30, seed: 63 }), 30, 3);
    const a = await addAudioClip(h, vocals(), 0, 8, other);
    const b = await addAudioClip(h, vocals(), 8, 40, await take(shifted(notes, -120), 30, 2), 4);
    const c = await addAudioClip(h, vocals(), 48, 8, other, 24);
    const files = await audioFolder();
    const before = others(b);
    const r = await h.run<Fix>('sync.fix', { clipIds: [b], reference: guitar() });
    expect(Math.abs(r.moved[0]!.ms - 120)).toBeLessThanOrEqual(2);
    // Later by 0.24 beat; its end stays at C's start, so C keeps every sample.
    const moved = audioClip(b);
    expect(Math.abs(moved.start - 8.24)).toBeLessThanOrEqual(0.004);
    expect(moved.start + moved.length).toBeCloseTo(48, 9);
    expect(moved.takes[0]!.offset).toBe(4);
    expect(others(b)).toBe(before);
    expect([a, c].map((id) => audioClip(id).start)).toEqual([0, 48]);
    expect(await audioFolder()).toEqual(files);
    const again = await h.run<Check>('sync.check', { clipIds: [b], reference: guitar() });
    expect(again.clips[0]!.verdict).toBe('in-sync');
  });

  it('keeps a late take off the clip before it: its own start stays and its audio moves', async () => {
    const notes = riff({ tempo: 120, seconds: 30, seed: 64 });
    await addAudioClip(h, guitar(), 0, 60, await take(notes, 30));
    const a = await addAudioClip(h, vocals(), 0, 8, await take(notes, 30, 3));
    const b = await addAudioClip(h, vocals(), 8, 40, await take(shifted(notes, 37), 30, 2), 4);
    const before = others(b);
    await h.run<Fix>('sync.fix', { clipIds: [b], reference: guitar() });
    expect(audioClip(b).start).toBe(8);
    expect(Math.abs(audioClip(b).takes[0]!.offset - 4.037)).toBeLessThanOrEqual(0.002);
    expect(audioClip(a)).toMatchObject({ start: 0, length: 8 });
    expect(others(b)).toBe(before);
  });

  it('never moves anything on a grid reading, and says why for every clip', async () => {
    const late = await addAudioClip(
      h,
      guitar(),
      0,
      40,
      await take(riff({ tempo: 120, seconds: 20, seed: 65, shiftMs: 25 }), 20),
    );
    const free = await addAudioClip(h, vocals(), 0, 60, await take(freeNotes(30, 68), 30, 2));
    const before = JSON.stringify(song().tracks);
    const rev = h.core.rev;
    const steps = h.core.undo.history().undo.length;
    for (const args of [{ clipIds: [late, free] }, { clipIds: [late, free], reference: 'grid' }]) {
      const r = await h.run<Fix>('sync.fix', args);
      expect(r.moved).toEqual([]);
      expect(r.skipped).toEqual([
        { clipId: late, why: GRID_WHY },
        { clipId: free, why: GRID_WHY },
      ]);
    }
    expect(JSON.stringify(song().tracks)).toBe(before);
    expect(h.core.rev).toBe(rev);
    expect(h.core.undo.history().undo.length).toBe(steps);
  });

  it('never moves anything on a drum-notes reading either', async () => {
    const drums = song().tracks[2]!.id;
    await h.run('drums.addClip', { trackId: drums, start: 0, length: 40 });
    const late = await addAudioClip(
      h,
      guitar(),
      0,
      40,
      await take(riff({ tempo: 120, seconds: 20, seed: 70, shiftMs: 25 }), 20),
    );
    const rev = h.core.rev;
    const r = await h.run<Fix>('sync.fix', { clipIds: [late], reference: drums });
    expect(r).toEqual({ moved: [], skipped: [{ clipId: late, why: DRUM_WHY }] });
    expect(h.core.rev).toBe(rev);
    await expect(h.run('sync.fix', { clipIds: [late], reference: 'nope' })).rejects.toThrow(
      /No track nope/,
    );
  });

  it('skips, with a plain reason, what it must not move, and then makes no undo step', async () => {
    const notes = riff({ tempo: 120, seconds: 40, seed: 66 });
    const ref = await addAudioClip(h, guitar(), 0, 80, await take(notes, 40));
    const inSync = await addAudioClip(h, vocals(), 0, 16, await take(notes, 40, 2));
    const free = await addAudioClip(h, vocals(), 16, 16, await take(freeNotes(40, 67), 40, 3), 8);
    // The same part 0.1 % slow: 16 ms late at the clip start, 40 ms at its end.
    const drifting = await addAudioClip(
      h,
      vocals(),
      32,
      48,
      await take(slower(notes, 1.001), 40, 4),
      16,
    );
    const rev = h.core.rev;
    const r = await h.run<Fix>('sync.fix', {
      clipIds: [ref, inSync, free, drifting],
      reference: guitar(),
    });
    expect(r.moved).toEqual([]);
    const why = Object.fromEntries(r.skipped.map((s) => [s.clipId, s.why]));
    expect(why[ref]).toMatch(/reference track/);
    expect(why[inSync]).toMatch(/^in sync/);
    expect(why[free]).toMatch(/^cannot tell/);
    expect(why[drifting]).toMatch(/drifts/);
    expect(h.core.rev).toBe(rev);
  });

  it('is refused while a take records, and refuses drum clips and unknown clips', async () => {
    const id = await addAudioClip(
      h,
      guitar(),
      0,
      20,
      await take(riff({ tempo: 120, seconds: 10, seed: 69, shiftMs: 25 }), 10),
    );
    const { clipId: drumClip } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: song().tracks[2]!.id,
      start: 0,
      length: 4,
    });
    await expect(h.run('sync.fix', { clipIds: [drumClip] })).rejects.toThrow(/drum clip/);
    await expect(h.run('sync.fix', { clipIds: ['nope'] })).rejects.toThrow(/No clip nope/);
    await expect(h.run('sync.fix', {})).rejects.toThrow(/clipIds is required/);
    await h.run('track.arm', { trackId: vocals(), on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    try {
      await expect(h.run('sync.fix', { clipIds: [id] })).rejects.toThrow(/Stop recording first/);
    } finally {
      await h.run('transport.stop');
    }
  });
});

describe('sync tool descriptions, the agent manual', () => {
  const def = (name: string) => SYNC_COMMANDS.find((c) => c.name === name)!;

  it('labels the check and tells the agent which reference to pass', () => {
    expect(def('sync.check').label).toBe('Check sync');
    expect(def('sync.check').description).toMatch(/another audio track's id as reference/);
    expect(def('sync.fix').description).toMatch(/only against another audio track/);
    expect(def('sync.fix').description).toMatch(/skips grid and drum-track readings/);
  });
});
