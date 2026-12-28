// mix.balance through Core.execute, on made sounds: steady tones, one in each band of the EQ, so
// that their loudness and tone are known. ffmpeg is the real one; no sound engine is involved.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { runFfmpeg } from '../audio/ffmpeg.ts';
import { writeFloatWav } from '../audio/wav.ts';
import { measureLoudness } from '../export/loudness.ts';
import { findExecutable } from '../locations.ts';
import type { Effect, Song, Track } from '../model/types.ts';

const RATE = 48000;
let ffmpeg: string;
let h: Harness;
let made = 0;
let one: string;
let two: string;

beforeAll(async () => {
  ffmpeg = (await findExecutable('ffmpeg'))!;
  expect(ffmpeg, 'ffmpeg must be installed').toBeTruthy();
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Balance' });
  one = await audioTrack('RHYTHM 1');
  two = await audioTrack('RHYTHM 2');
});

const song = (): Song => h.core.song;
const track = (id: string): Track => song().tracks.find((t) => t.id === id)!;
const audioTrack = async (name: string) =>
  (await h.run<{ trackId: string }>('track.add', { kind: 'audio', name })).trackId;
const steps = () => h.core.undo.history().undo.length;

/** Levels in dB of a tone at 80, 300, 1100 and 6000 Hz: one in the middle of each band. */
type Mix = [low: number, body: number, middle: number, bite: number];
const EVEN: Mix = [-24, -24, -24, -24];
const HZ = [80, 300, 1100, 6000];

function sound(seconds: number, mix: Mix, rate = RATE): Float32Array {
  const parts = mix.map((db, i) => ({ amp: 10 ** (db / 20), w: (2 * Math.PI * HZ[i]!) / rate }));
  return Float32Array.from({ length: Math.round(seconds * rate) }, (_, n) =>
    parts.reduce((sum, { amp, w }) => sum + amp * Math.sin(w * n), 0),
  );
}
const louder = (mix: Mix, db: number) => mix.map((level) => level + db) as Mix;

async function take(channels: Float32Array[], rate = RATE): Promise<string> {
  await mkdir(join(h.core.songDir, 'audio'), { recursive: true });
  const file = `audio/made-${++made}.wav`;
  await writeFloatWav(join(h.core.songDir, file), channels, rate);
  return file;
}
/** 8 s of a sound at beat 0 (16 beats at 120 bpm); returns its file. */
async function play(trackId: string, mix: Mix): Promise<string> {
  const file = await take([sound(8, mix)]);
  await addAudioClip(h, trackId, 0, 16, file);
  return file;
}

interface Balance {
  tracks: {
    trackId: string;
    lufs: number;
    volume: number;
    eq?: { lowGain: number; mid1Gain: number; mid2Gain: number; highGain: number };
  }[];
  text: string;
}
const balance = (args: object = {}) =>
  h.run<Balance>('mix.balance', { trackIds: [one, two], ...args });
const energy = (...levels: number[]) => levels.reduce((sum, db) => sum + 10 ** (db / 10), 0);

describe('the loudness', () => {
  it('a track 6 dB softer: both faders meet, and together they are as loud as before', async () => {
    await play(one, EVEN);
    await play(two, louder(EVEN, -6));
    const before = JSON.stringify(song().tracks);
    const was = steps();
    const r = await balance();
    const [a, b] = [track(one).volume, track(two).volume];
    expect(b - a).toBeCloseTo(6, 1);
    expect(energy(a, b - 6)).toBeCloseTo(energy(0, -6), 1);
    expect(r.tracks).toEqual([
      { trackId: one, lufs: expect.any(Number), volume: a },
      { trackId: two, lufs: expect.any(Number), volume: b },
    ]);
    expect(Math.abs(r.tracks[0]!.lufs - r.tracks[1]!.lufs)).toBeLessThanOrEqual(0.1);
    expect(r.text).toBe('RHYTHM 1 was much louder than RHYTHM 2, now they are equally loud.');
    expect(track(one).effects).toEqual([]);
    expect(steps()).toBe(was + 1);
    expect(h.core.undo.undoLabel).toBe('Balance tracks');
    await h.run('undo');
    expect(JSON.stringify(song().tracks)).toBe(before);
  });

  it('the gain of a clip and the fader count as they play', async () => {
    const file = await play(one, EVEN);
    const id = await addAudioClip(h, two, 0, 16, file);
    await h.run('clip.setGain', { clipId: id, db: -4 });
    await h.run('track.setVolume', { trackId: two, db: 1 });
    const r = await balance();
    // As recorded they are the same, so gain and fader together end equal.
    expect(track(one).volume).toBeCloseTo(track(two).volume - 4, 1);
    expect(r.text).toMatch(/^RHYTHM 1 was louder than RHYTHM 2/);
  });

  it('under half a dB nothing moves, and there is no undo step', async () => {
    await play(one, EVEN);
    await play(two, louder(EVEN, -0.4));
    await h.run('track.setVolume', { trackId: one, db: -3 });
    await h.run('track.setVolume', { trackId: two, db: -3 });
    const was = steps();
    const r = await balance();
    expect([track(one).volume, track(two).volume]).toEqual([-3, -3]);
    expect(r.text).toBe('They were equally loud and alike in tone: nothing to change.');
    expect(steps()).toBe(was);
  });

  it('only what sounds while all of them play counts', async () => {
    // The first is alone and loud for 8 s, then both play the same for 8 s.
    const loudThenEven = [...sound(8, louder(EVEN, 18)), ...sound(8, EVEN)];
    await addAudioClip(h, one, 0, 32, await take([Float32Array.from(loudThenEven)]));
    const evenThenLoud = [...sound(8, EVEN), ...sound(8, louder(EVEN, 18))];
    await addAudioClip(h, two, 16, 32, await take([Float32Array.from(evenThenLoud)]));
    expect((await balance()).text).toMatch(/nothing to change/);
  });

  it('90 s of music are enough: what comes later does not count', async () => {
    const rate = 16000;
    const x = [...sound(90, EVEN, rate), ...sound(20, louder(EVEN, 18), rate)];
    await addAudioClip(h, one, 0, 220, await take([Float32Array.from(x)], rate));
    await addAudioClip(h, two, 0, 220, await take([sound(110, EVEN, rate)], rate));
    expect((await balance()).text).toMatch(/nothing to change/);
  });

  it('a track in pieces is one track, and a mono take is as loud as the same in stereo', async () => {
    const x = sound(16, EVEN);
    await addAudioClip(h, one, 0, 32, await take([x]));
    const stereo = await take([x, x]);
    // Four pieces of 2 s with their own gains, a hole, and one silent piece.
    for (const [i, db] of [0, -6, 0, -6].entries()) {
      const id = await addAudioClip(h, two, i * 4, 4, stereo, i * 2);
      await h.run('clip.setGain', { clipId: id, db });
    }
    await addAudioClip(h, two, 20, 8, await take([new Float32Array(4 * RATE)]));
    await balance({ tone: false });
    // Half of it at 0 dB, half at -6: 2 dB softer than the whole.
    const softer = 10 * Math.log10((1 + 10 ** -0.6) / 2);
    expect(track(two).volume - track(one).volume).toBeCloseTo(-softer, 1);
  });

  it('a recording cut into short pieces measures like the whole one', async () => {
    const file = await play(one, EVEN);
    await play(two, louder(EVEN, -6));
    const whole = await balance();
    await h.run('undo');
    // A quarter of a second each: the meter could not read one of them alone.
    const [clip] = track(one).clips;
    await h.run('clip.delete', { clipIds: [clip!.id] });
    for (let i = 0; i < 32; i++) await addAudioClip(h, one, i / 2, 0.5, file, i / 4);
    const pieces = await balance();
    expect(pieces.text).toBe(whole.text);
    pieces.tracks.forEach((t, i) => expect(t.volume).toBeCloseTo(whole.tracks[i]!.volume, 1));
  });

  it('a fader at its top: the others come down to it', async () => {
    await play(one, EVEN);
    await play(two, louder(EVEN, -14));
    const r = await balance();
    expect(track(two).volume).toBe(6);
    expect(track(one).volume).toBeCloseTo(-8, 1);
    expect(r.text).toContain('RHYTHM 2 is at the top of its fader, so the rest came down.');
  });

  it('three tracks end equally loud', async () => {
    const three = await audioTrack('RHYTHM 3');
    await play(one, EVEN);
    await play(two, louder(EVEN, -3));
    await play(three, louder(EVEN, 3));
    const r = await h.run<Balance>('mix.balance', { trackIds: [one, two, three] });
    const volumes = [one, two, three].map((id) => track(id).volume);
    expect(volumes[1]! - volumes[0]!).toBeCloseTo(3, 1);
    expect(volumes[2]! - volumes[0]!).toBeCloseTo(-3, 1);
    expect(r.text).toMatch(/^RHYTHM 3 was the loudest and RHYTHM 2 the softest/);
  });
});

/** The Q of the engine's shelves is 0.5; ffmpeg calls the very same curve this. */
const SHELF_Q = 0.5 / Math.SQRT2;
/** What the engine's EQ does, through ffmpeg's filters of the same kind. */
const eqFilters = ({ params: p }: Effect) =>
  [
    `bass=f=${p.lowFreq}:t=q:w=${SHELF_Q}:g=${p.lowGain}`,
    `equalizer=f=${p.mid1Freq}:t=q:w=${p.mid1Q}:g=${p.mid1Gain}`,
    `equalizer=f=${p.mid2Freq}:t=q:w=${p.mid2Q}:g=${p.mid2Gain}`,
    `treble=f=${p.highFreq}:t=q:w=${SHELF_Q}:g=${p.highGain}`,
  ].join(',');

/** The file as its track plays it: through its EQs and its fader. */
async function played(trackId: string, file: string): Promise<string> {
  const { effects, volume } = track(trackId);
  const out = join(h.core.songDir, `audio/played-${++made}.wav`);
  const filters = [...effects.map(eqFilters), `volume=${volume}dB`].join(',');
  await runFfmpeg(ffmpeg, [
    ...['-i', join(h.core.songDir, file), '-af', filters],
    ...['-c:a', 'pcm_f32le', out],
  ]);
  return out;
}
const loudnessPlayed = async (trackId: string, file: string) =>
  (await measureLoudness(ffmpeg, await played(trackId, file))).lufs;
/** The level of what lies between two frequencies. */
async function bandPlayed(trackId: string, file: string, from: number, to: number) {
  const out = join(h.core.songDir, `audio/band-${++made}.wav`);
  const cut = `highpass=f=${from},highpass=f=${from},lowpass=f=${to},lowpass=f=${to}`;
  await runFfmpeg(ffmpeg, [
    ...['-i', await played(trackId, file), '-af', cut],
    ...['-c:a', 'pcm_f32le', out],
  ]);
  return (await measureLoudness(ffmpeg, out)).peakDb;
}

describe('the tone', () => {
  const DARK: Mix = [-20, -24, -24, -30];
  const BRIGHT: Mix = [-25, -24, -24, -26];
  const AT = {
    lowFreq: 150,
    mid1Freq: 300,
    mid1Q: 0.8,
    mid2Freq: 1100,
    mid2Q: 0.7,
    highFreq: 3000,
  };

  it('a dark and a bright guitar: a small EQ at the end of both, half the way each', async () => {
    const dark = await play(one, DARK);
    const bright = await play(two, BRIGHT);
    await h.run('effect.add', { target: one, type: 'delay' });
    const delay = track(one).effects[0]!.id;
    await h.run('effect.toggle', { target: one, effectId: delay, on: false });
    const r = await balance();
    const [first, second] = [track(one).effects, track(two).effects];
    expect(first.map((e) => [e.type, e.on])).toEqual([
      ['delay', false],
      ['eq', true],
    ]);
    expect(second.map((e) => e.type)).toEqual(['eq']);
    const [a, b] = [first[1]!.params, second[0]!.params];
    expect(a).toMatchObject(AT);
    expect(b).toMatchObject(AT);
    // 5 dB more low end would be 2.5 each, but 2 is the most; 4 dB less bite is 2 each.
    expect([a.lowGain, a.highGain]).toEqual([-2, 2]);
    for (const gain of ['lowGain', 'mid1Gain', 'mid2Gain', 'highGain']) {
      expect(Math.abs(a[gain]!), gain).toBeLessThanOrEqual(2);
      expect(a[gain]! + b[gain]!, gain).toBe(0);
    }
    const { lowGain, mid1Gain, mid2Gain, highGain } = a;
    expect(r.tracks[0]!.eq).toEqual({ lowGain, mid1Gain, mid2Gain, highGain });
    expect(r.text).toMatch(/RHYTHM 1 had more low end/);
    expect(r.text).toMatch(/less bite, so both got a small EQ and are more alike now\.$/);

    // As they play now, measured through the same EQ and faders: equally loud, and closer.
    await h.run('effect.remove', { target: one, effectId: delay });
    const loud = [await loudnessPlayed(one, dark), await loudnessPlayed(two, bright)];
    expect(Math.abs(loud[0]! - loud[1]!)).toBeLessThan(0.15);
    expect(Math.abs(r.tracks[0]!.lufs - loud[0]!)).toBeLessThan(0.15);
    const apart = async (from: number, to: number) =>
      (await bandPlayed(one, dark, from, to)) - (await bandPlayed(two, bright, from, to));
    const low = await apart(40, 120);
    const bite = await apart(3000, 12000);
    console.log(`low end apart 5 -> ${low.toFixed(1)} dB, bite -4 -> ${bite.toFixed(1)} dB`);
    expect(Math.abs(low)).toBeLessThan(2.5);
    expect(Math.abs(bite)).toBeLessThan(1.5);
  });

  it('a second balance adds nothing: the same EQ, the same faders, no undo step', async () => {
    await play(one, DARK);
    await play(two, BRIGHT);
    const first = await balance();
    const after = JSON.stringify(song().tracks);
    const was = steps();
    const again = await balance();
    expect(again.tracks).toEqual(first.tracks);
    expect(again.text).toBe('They are balanced already: nothing to change.');
    expect(JSON.stringify(song().tracks)).toBe(after);
    expect(steps()).toBe(was);
  });

  it('its own EQ is found again when it was turned or switched off, and set as it should be', async () => {
    await play(one, DARK);
    await play(two, BRIGHT);
    const first = await balance();
    const [a, b] = [track(one).effects[0]!, track(two).effects[0]!];
    await h.run('effect.set', { target: one, effectId: a.id, params: { lowGain: 9 } });
    await h.run('effect.toggle', { target: two, effectId: b.id, on: false });
    const r = await balance();
    expect(r.tracks).toEqual(first.tracks);
    expect(track(one).effects).toHaveLength(1);
    expect(track(two).effects).toHaveLength(1);
    expect(track(two).effects[0]!.on).toBe(true);
    expect(r.text).toMatch(/so their small EQ was set again and they are more alike now\.$/);
  });

  it('recorded again and alike by now: the EQ goes flat instead of staying as it was', async () => {
    await play(one, DARK);
    await play(two, BRIGHT);
    await balance();
    await play(two, DARK);
    const r = await balance();
    const flat = { lowGain: 0, mid1Gain: 0, mid2Gain: 0, highGain: 0 };
    expect(r.tracks.map((t) => t.eq)).toEqual([flat, flat]);
    expect(track(one).effects).toHaveLength(1);
    expect(r.text).toContain('They are alike in tone, so their small EQ does nothing now.');
  });

  it('an EQ of the player is left alone, and the text says what was not in the measuring', async () => {
    await h.run('effect.add', { target: one, type: 'eq' });
    const own = track(one).effects[0]!;
    await h.run('effect.set', { target: one, effectId: own.id, params: { lowGain: -3 } });
    const before = structuredClone(track(one).effects[0]!);
    await play(one, DARK);
    await play(two, BRIGHT);
    const r = await balance();
    expect(track(one).effects[0]).toEqual(before);
    expect(track(one).effects).toHaveLength(2);
    expect(r.text).toMatch(/ RHYTHM 1 was measured before its effects\.$/);
  });

  it('tone: false sets the faders alone, also over the EQ of an earlier balance', async () => {
    await play(one, DARK);
    await play(two, louder(BRIGHT, -5));
    const r = await balance({ tone: false });
    expect(track(one).effects).toEqual([]);
    expect(r.text).not.toMatch(/EQ|tone/);
    const { tracks: even } = await balance();
    const eqs = JSON.stringify([track(one).effects, track(two).effects]);
    await h.run('track.setVolume', { trackId: one, db: even[0]!.volume - 9 });
    const again = await balance({ tone: false });
    expect(JSON.stringify([track(one).effects, track(two).effects])).toBe(eqs);
    // As loud together as they were just now, the EQs included.
    const [a, b] = even.map((t) => t.lufs) as [number, number];
    const each = 10 * Math.log10(energy(a - 9, b) / 2);
    for (const { lufs } of again.tracks) expect(Math.abs(lufs - each)).toBeLessThanOrEqual(0.11);
  });

  it('the hiss between the riffs is no bite', async () => {
    // The same guitar; the second rests half of the time over an audible hiss.
    let seed = 1;
    const hiss = Float32Array.from({ length: 4 * RATE }, () => {
      seed = (seed * 16807) % 2147483647;
      return ((seed / 2147483647) * 2 - 1) * 10 ** (-52 / 20);
    });
    const QUIET_BITE: Mix = [-20, -20, -26, -58];
    await addAudioClip(h, one, 0, 16, await take([sound(8, QUIET_BITE)]));
    const riff = [...sound(4, QUIET_BITE), ...hiss];
    await addAudioClip(h, two, 0, 16, await take([Float32Array.from(riff)]));
    await balance();
    expect(track(two).effects).toEqual([]);
  });
});

describe('it says no in plain words', () => {
  it('to what it cannot compare', async () => {
    const drums = song().tracks.find((t) => t.kind === 'drums')!;
    expect(await answerOf(balance({ trackIds: [one, drums.id] }))).toBe(
      'RHYTHM 1 has no recording to measure',
    );
    await play(one, EVEN);
    expect(await answerOf(balance({ trackIds: [one, drums.id] }))).toBe(
      'DRUMS is a drum track: only tracks with recordings can be balanced',
    );
    expect(await answerOf(balance())).toBe('RHYTHM 2 has no recording to measure');
    expect(await answerOf(balance({ trackIds: [one, one] }))).toBe('RHYTHM 1 is listed twice');
    expect(await answerOf(balance({ trackIds: [one] }))).toMatch(/at least 2/);
    expect(await answerOf(balance({ trackIds: Array(9).fill(one) }))).toMatch(/more than 8/);
    expect(await answerOf(balance({ trackIds: [one, 'nope'] }))).toBe('No track nope');
    const file = await take([sound(8, EVEN)]);
    const later = await addAudioClip(h, two, 16, 16, file);
    expect(await answerOf(balance())).toBe(
      'RHYTHM 1 and RHYTHM 2 never play at the same time: there is nothing to compare',
    );
    await h.run('clip.delete', { clipIds: [later] });
    await addAudioClip(h, two, 0, 16, await take([new Float32Array(8 * RATE)]));
    expect(await answerOf(balance())).toBe(
      'RHYTHM 2 has too little sound to measure where they play together',
    );
    expect(track(one).volume).toBe(0);
  });

  // Where one hands over to the next, the tail of a chord meets a new stroke: that says nothing
  // about how loud the two play.
  it('to parts that meet for less than a bar', async () => {
    const file = await play(one, EVEN);
    const next = await addAudioClip(h, two, 15, 16, await take([sound(8, louder(EVEN, -12))]));
    expect(await answerOf(balance())).toBe(
      'RHYTHM 1 and RHYTHM 2 play together for less than a bar: too little to compare',
    );
    expect(track(one).volume).toBe(0);
    // A riff of one bar is enough, also when one of the two leans back a little.
    await h.run('clip.delete', { clipIds: [next] });
    await addAudioClip(h, two, 12.04, 3.96, file);
    expect((await balance()).text).toMatch(/nothing to change/);
  });

  // An unplugged guitar was recorded, or its clip is turned down: the others would come down to it
  // by 40 dB and be gone.
  it('to a track with nothing but hiss, or with its clips turned all the way down', async () => {
    const guitar = await play(one, EVEN);
    let seed = 1;
    const hiss = Float32Array.from({ length: 8 * RATE }, () => {
      seed = (seed * 16807) % 2147483647;
      return ((seed / 2147483647) * 2 - 1) * 10 ** (-66 / 20);
    });
    const file = await take([hiss]);
    const { lufs } = await measureLoudness(ffmpeg, join(h.core.songDir, file));
    expect(lufs).toBeGreaterThan(-69);
    const quiet = 'RHYTHM 2 has too little sound to measure where they play together';
    const clipId = await addAudioClip(h, two, 0, 16, file);
    expect(await answerOf(balance())).toBe(quiet);
    await h.run('clip.setGain', { clipId, db: 12 });
    expect(await answerOf(balance())).toBe(quiet);
    await h.run('clip.delete', { clipIds: [clipId] });
    const down = await addAudioClip(h, two, 0, 16, guitar);
    await h.run('clip.setGain', { clipId: down, db: -60 });
    expect(await answerOf(balance())).toBe(quiet);
    expect(track(one).volume).toBe(0);
  });

  it('to a fader that is all the way down, and to a recording that is gone', async () => {
    await play(one, EVEN);
    await addAudioClip(h, two, 0, 16, 'audio/gone.wav');
    expect(await answerOf(balance())).toBe(
      'The recording audio/gone.wav of clip Clip is missing or cannot be read. Nothing was ' +
        'changed: bring the file back, or leave RHYTHM 2 out',
    );
    await h.run('track.setVolume', { trackId: two, db: -60 });
    expect(await answerOf(balance())).toBe(
      'The fader of RHYTHM 2 is all the way down: raise it, or leave it out',
    );
  });

  it('while a take records, and without ffmpeg', async () => {
    await play(one, EVEN);
    await play(two, EVEN);
    const vocals = song().tracks.find((t) => t.name === 'VOCALS')!;
    await h.run('track.arm', { trackId: vocals.id, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    try {
      expect(await answerOf(balance())).toBe('Stop recording first');
    } finally {
      await h.run('transport.stop');
    }
    const without = await startHarness({ ffmpegPath: '/nowhere/ffmpeg' });
    try {
      const ids = without.core.song.tracks.slice(0, 2).map((t) => t.id);
      expect(await answerOf(without.run('mix.balance', { trackIds: ids }))).toBe(
        'Balancing needs ffmpeg, which is not on this computer: install it and try again',
      );
    } finally {
      await without.close();
    }
  });
});

// A wall-clock bound on a busy machine: a scheduler hiccup passes on the next try, a recording that
// is measured in one go is long every time (as in sync-defs.test.ts).
it('the window and the engine get their turn while it measures', { retry: 2 }, async () => {
  const x = sound(90, EVEN);
  for (const id of [one, two]) await addAudioClip(h, id, 0, 180, await take([x, x]));
  let done = false;
  const run = balance().finally(() => (done = true));
  let longest = 0;
  while (!done) {
    const before = performance.now();
    await new Promise((resolve) => setImmediate(resolve));
    longest = Math.max(longest, performance.now() - before);
  }
  await run;
  console.log(`mix.balance longest stall: ${longest.toFixed(1)} ms`);
  expect(longest).toBeLessThan(50);
});
