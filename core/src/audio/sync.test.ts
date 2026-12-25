// sync.check's measurement against made ground truth: plucked notes at known times, shifted by
// known amounts. Pass marks: a copy is recovered within 2 ms (a fifth of the
// 10 ms in-sync limit); against the grid or drum notes within 3 ms (the detector reads the
// steepest part of a note's rise, which for a 3 ms pick-like rise lies ~2 ms after its start).
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLogSink } from '../log.ts';
import { createSong, makeTrack } from '../model/song-factory.ts';
import type { AudioClip, DrumClip, Song, Track } from '../model/types.ts';
import { makeTempDir } from '../../test/helpers.ts';
import { freeNotes, pluck, prng, riff, shifted, slower } from '../../test/sync-synth.ts';
import type { PluckOptions, SynthNote } from '../../test/sync-synth.ts';
import { checkSync, SYNC_LIMITS } from './sync.ts';
import { writeFloatWav } from './wav.ts';

const RATE = 8000;
let songDir: string;
let n = 0;

beforeAll(async () => {
  setLogSink(() => {});
  songDir = await makeTempDir('sync');
  await mkdir(join(songDir, 'audio'));
});
afterAll(async () => {
  await rm(songDir, { recursive: true, force: true });
  setLogSink(null);
});

async function wav(notes: SynthNote[], seconds: number, opts: PluckOptions = {}, rate = RATE) {
  const file = `audio/s${++n}.wav`;
  await writeFloatWav(join(songDir, file), [pluck(rate, seconds, notes, opts)], rate);
  return file;
}

function audio(file: string, start: number, length: number, offset = 0): AudioClip {
  return {
    id: `clip-${++n}`,
    kind: 'audio',
    name: `Clip ${n}`,
    start,
    length,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: `take-${n}`, file, offset }],
    activeTake: 0,
  };
}

function track(name: string, clips: AudioClip[]): Track {
  const t = makeTrack('audio', name, 'blue');
  t.clips = clips;
  return t;
}

function song(tempo: number, tracks: Track[]): Song {
  const s = createSong('Sync');
  s.tempo = tempo;
  s.tracks = tracks;
  return s;
}

const beats = (seconds: number, tempo: number) => (seconds * tempo) / 60;

/** A reference track playing `notes` and a second track playing `other` over the same span. */
async function pair(
  notes: SynthNote[],
  other: SynthNote[],
  {
    seconds = 20,
    tempo = 120,
    rate = RATE,
  }: { seconds?: number; tempo?: number; rate?: number } = {},
) {
  const ref = track('REF', [
    audio(await wav(notes, seconds, { seed: 1, hiss: 0.002 }), 0, beats(seconds, tempo)),
  ]);
  const take = await wav(other, seconds, { seed: 2, hiss: 0.003, decay: 0.3 }, rate);
  const moved = track('TAKE', [audio(take, 0, beats(seconds, tempo))]);
  return { s: song(tempo, [ref, moved]), ref, moved };
}

describe('sync.check against another track', () => {
  it('finds a copy 37 ms late within 2 ms, and says late', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 11 });
    const { s, ref, moved } = await pair(notes, shifted(notes, 37));
    const r = await checkSync({ song: s, songDir, reference: ref.id });
    expect(r.reference).toBe(ref.id);
    expect(r.clips).toHaveLength(1);
    const reading = r.clips[0]!;
    expect(reading.clipId).toBe(moved.clips[0]!.id);
    expect(Math.abs(reading.offsetMs - 37)).toBeLessThanOrEqual(2);
    expect(reading.verdict).toBe('late');
    expect(reading.confidence).toBeGreaterThanOrEqual(SYNC_LIMITS.minConfidence);
    expect(Math.abs(reading.driftMs)).toBeLessThan(SYNC_LIMITS.driftMs / 2);
    expect(r.text).toContain(
      `TAKE / ${moved.clips[0]!.name} (bars 1-11): ${reading.offsetMs.toFixed(1)} ms late`,
    );
  });

  it('finds a copy 120 ms early within 2 ms, and says early', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 12 });
    const { s, ref } = await pair(notes, shifted(notes, -120));
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(Math.abs(reading!.offsetMs + 120)).toBeLessThanOrEqual(2);
    expect(reading!.verdict).toBe('early');
  });

  it('calls a copy in time "in sync"', async () => {
    const notes = riff({ tempo: 97, seconds: 20, seed: 13 });
    const { s, ref } = await pair(notes, notes, { tempo: 97 });
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(Math.abs(reading!.offsetMs)).toBeLessThanOrEqual(2);
    expect(reading!.verdict).toBe('in-sync');
  });

  it('is unsure about two parts with nothing in common', async () => {
    const { s, ref } = await pair(freeNotes(20, 21), freeNotes(20, 22));
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(reading!.verdict).toBe('unsure');
    expect(reading!.confidence).toBeLessThan(SYNC_LIMITS.minConfidence);
  });

  it('says a copy played 0.1 % slow drifts (about 40 ms over 40 s)', async () => {
    const notes = riff({ tempo: 120, seconds: 40, seed: 14 });
    const { s, ref } = await pair(notes, slower(notes, 1.001), { seconds: 40 });
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(reading!.verdict).toBe('drifts');
    expect(Math.abs(reading!.driftMs - 40)).toBeLessThanOrEqual(6);
    expect(reading!.offsetMs).toBeGreaterThan(10);
    expect(reading!.offsetMs).toBeLessThan(30);
  });

  it('does not call two loose takes of one riff drifting from two pieces of 5 s', async () => {
    // Two performances of the same notes, each with its own 15 ms spread: 10 s give two pieces,
    // which cannot show their own scatter.
    const notes = riff({ tempo: 120, seconds: 10, seed: 18 });
    const spread = (seed: number) => {
      const rand = prng(seed);
      return notes.map((n) => ({ ...n, time: n.time + (rand() + rand() + rand() - 1.5) * 0.03 }));
    };
    const { s, ref } = await pair(spread(1), spread(2), { seconds: 10 });
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(reading!.verdict).not.toBe('drifts');
  });

  it('is unsure when a steady pattern repeats inside the search window', async () => {
    // Even sixteenths with one strength: 40 ms late looks the same as 85 ms early.
    const notes: SynthNote[] = [];
    for (let t = 0.25; t < 19.5; t += 0.125) notes.push({ time: t, midi: 45, amp: 0.6 });
    const { s, ref } = await pair(notes, shifted(notes, 40));
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(reading!.verdict).toBe('unsure');
  });

  it('is unsure when the best match lies at the edge of the search window', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 15 });
    const { s, ref } = await pair(notes, shifted(notes, 320));
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(reading!.verdict).toBe('unsure');
  });

  it('reads a take at 44.1 kHz against one at 8 kHz', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 16 });
    const { s, ref } = await pair(notes, shifted(notes, 37), { rate: 44100 });
    const [reading] = (await checkSync({ song: s, songDir, reference: ref.id })).clips;
    expect(Math.abs(reading!.offsetMs - 37)).toBeLessThanOrEqual(2);
  });

  it('measures only where the clip overlaps the reference, and not the reference itself', async () => {
    const notes = riff({ tempo: 120, seconds: 30, seed: 17 });
    const refFile = await wav(notes, 30, { seed: 1 });
    // The reference plays seconds 0-20 only; the take plays 10-30 of the same part, 25 ms late.
    const ref = track('REF', [audio(refFile, 0, 40)]);
    const takeFile = await wav(shifted(notes, 25), 30, { seed: 3 });
    const take = track('TAKE', [audio(takeFile, 20, 40, 10)]);
    const r = await checkSync({ song: song(120, [ref, take]), songDir, reference: ref.id });
    expect(r.clips.map((c) => c.trackId)).toEqual([take.id]);
    expect(Math.abs(r.clips[0]!.offsetMs - 25)).toBeLessThanOrEqual(2);
    expect(r.text).toMatch(/REF is the reference/);
  });
});

describe('sync.check against the grid', () => {
  for (const tempo of [120, 97]) {
    it(`finds a part 25 ms late at ${tempo} bpm within 3 ms`, async () => {
      const notes = riff({ tempo, seconds: 20, seed: tempo, shiftMs: 25 });
      const t = track('GTR', [audio(await wav(notes, 20, { hiss: 0.002 }), 0, beats(20, tempo))]);
      const r = await checkSync({ song: song(tempo, [t]), songDir });
      expect(r.reference).toBe('grid');
      const [reading] = r.clips;
      expect(Math.abs(reading!.offsetMs - 25)).toBeLessThanOrEqual(3);
      expect(reading!.verdict).toBe('late');
      expect(reading!.confidence).toBeGreaterThanOrEqual(SYNC_LIMITS.minConfidence);
    });
  }

  it('reads loose eighths played 50 ms early (a spread of 25 ms) at 105 bpm', async () => {
    const notes = riff({
      tempo: 105,
      seconds: 40,
      seed: 31,
      perBeat: 2,
      shiftMs: -50,
      jitterMs: 25,
    });
    const t = track('GTR', [audio(await wav(notes, 40), 0, beats(40, 105))]);
    const [reading] = (await checkSync({ song: song(105, [t]), songDir })).clips;
    expect(Math.abs(reading!.offsetMs + 50)).toBeLessThanOrEqual(8);
    expect(reading!.verdict).toBe('early');
  });

  it('reads a part played in eighth triplets 20 ms late', async () => {
    const notes = riff({ tempo: 100, seconds: 20, seed: 32, perBeat: 3, shiftMs: 20 });
    const t = track('GTR', [audio(await wav(notes, 20), 0, beats(20, 100))]);
    const r = await checkSync({ song: song(100, [t]), songDir });
    expect(Math.abs(r.clips[0]!.offsetMs - 20)).toBeLessThanOrEqual(3);
    expect(r.text).toMatch(/triplet/);
  });

  it('cannot tell for a part that does not follow the song grid at all', async () => {
    const t = track('FREE', [audio(await wav(freeNotes(30, 33), 30), 0, beats(30, 120))]);
    const r = await checkSync({ song: song(120, [t]), songDir });
    expect(r.clips[0]!.verdict).toBe('unsure');
    expect(r.clips[0]!.confidence).toBeLessThan(SYNC_LIMITS.minConfidence);
    expect(r.text).toMatch(/cannot tell/i);
  });

  it('says how far a slower rise moves the reading (attack bias)', async () => {
    const read = async (attackMs: number) => {
      const notes = riff({ tempo: 120, seconds: 20, seed: 34 });
      const t = track('GTR', [audio(await wav(notes, 20, { attackMs }), 0, 40)]);
      return (await checkSync({ song: song(120, [t]), songDir })).clips[0]!.offsetMs;
    };
    for (const attackMs of [1, 3, 8]) {
      const bias = await read(attackMs);
      expect(bias).toBeGreaterThanOrEqual(-1);
      expect(bias).toBeLessThanOrEqual(0.75 * attackMs + 1);
    }
  });
});

describe('sync.check against a drum track', () => {
  it('finds a part 30 ms behind the drum notes', async () => {
    const tempo = 110;
    const notes = riff({ tempo, seconds: 20, seed: 41 });
    const drums = makeTrack('drums', 'DRUMS', 'green');
    const clip: DrumClip = {
      id: 'clip-drums',
      kind: 'drums',
      name: 'Beat',
      start: 0,
      length: beats(20, tempo),
      notes: notes.map((note, i) => ({
        id: `note-${i}`,
        beat: beats(note.time, tempo),
        drum: i % 2 ? 'snare' : 'kick',
        velocity: 60 + Math.round(note.amp * 60),
      })),
    };
    drums.clips = [clip];
    const t = track('GTR', [audio(await wav(shifted(notes, 30), 20), 0, beats(20, tempo))]);
    const r = await checkSync({ song: song(tempo, [drums, t]), songDir, reference: drums.id });
    expect(Math.abs(r.clips[0]!.offsetMs - 30)).toBeLessThanOrEqual(3);
    expect(r.clips[0]!.verdict).toBe('late');
    expect(r.text).toMatch(/drum notes is rough.*FIX works only against another recording/);
  });
});

describe('sync.check on what it cannot measure', () => {
  it('is unsure about silence, and never says NaN', async () => {
    const t = track('QUIET', [audio(await wav([], 10), 0, 20)]);
    const r = await checkSync({ song: song(120, [t]), songDir });
    expect(r.clips[0]).toMatchObject({ verdict: 'unsure', confidence: 0, offsetMs: 0, driftMs: 0 });
    expect(JSON.stringify(r)).not.toMatch(/NaN|null/);
    expect(r.text).toMatch(/no clear notes/);
  });

  it('is unsure about a clip under 2 s and about a missing recording', async () => {
    const notes = riff({ tempo: 120, seconds: 20, seed: 51 });
    const file = await wav(notes, 20);
    const t = track('GTR', [audio(file, 0, 3), audio('audio/gone.wav', 8, 16)]);
    const r = await checkSync({ song: song(120, [t]), songDir });
    expect(r.clips.map((c) => c.verdict)).toEqual(['unsure', 'unsure']);
    expect(r.text).toMatch(/too short/);
    expect(r.text).toMatch(/audio\/gone\.wav cannot be read/);
  });

  it('refuses a drum clip, a drum track as target, and a reference with nothing in it', async () => {
    const drums = makeTrack('drums', 'DRUMS', 'green');
    drums.clips = [{ id: 'clip-d', kind: 'drums', name: 'Beat', start: 0, length: 4, notes: [] }];
    const empty = track('EMPTY', []);
    const t = track('GTR', [
      audio(await wav(riff({ tempo: 120, seconds: 5, seed: 52 }), 5), 0, 10),
    ]);
    const s = song(120, [drums, empty, t]);
    await expect(checkSync({ song: s, songDir, clipIds: ['clip-d'] })).rejects.toThrow(/drum clip/);
    await expect(checkSync({ song: s, songDir, trackIds: [drums.id] })).rejects.toThrow(
      /DRUMS is a drum track/,
    );
    await expect(checkSync({ song: s, songDir, reference: empty.id })).rejects.toThrow(
      /EMPTY has no audio/,
    );
    await expect(checkSync({ song: s, songDir, reference: drums.id })).rejects.toThrow(
      /DRUMS has no notes/,
    );
    await expect(checkSync({ song: s, songDir, reference: 'nope' })).rejects.toThrow(
      /No track nope/,
    );
  });
});
