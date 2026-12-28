import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserError } from '../errors.ts';
import type { BeatHints } from '../music/beat-hints.ts';
import { drumNet, HEARD } from './dsp/drum-net.ts';
import { finishRecord } from './drum-finish.ts';
import { gainOf, hearPiece, hearStretch, LEVELS_A_FRAME } from './drum-hear.ts';
import { tensorsOf } from './drum-model.ts';
import { countBeats, piecesOf, readDrums, stretchesOf, Thread } from './drum-read.ts';
import { beatNet } from './dsp/beat-net.ts';
import { RANGES } from './dsp/drum-levels.ts';
import {
  madeUpBeatWeights,
  madeUpNumbers,
  madeUpWeights,
  weightsFile,
} from './fixtures/made-up-net.ts';
import { writeFloatWav } from './wav.ts';

const RATE = 44100;
const FOUR_FOUR = { timeSig: [4, 4] } as const;

/** A drum of the kit as a made-up sound: a falling sine, a burst of noise, or both. */
interface Drum {
  hz?: number;
  noise?: number;
  /** Seconds until it is 8.7 dB softer. */
  rings: number;
}
const KICK: Drum = { hz: 60, rings: 0.08 };
const TOMS: Record<string, Drum> = {
  tomFloor: { hz: 85, rings: 0.15 },
  tomMid: { hz: 130, rings: 0.12 },
  tomHigh: { hz: 210, rings: 0.1 },
};

function sound(seconds: number, hits: [time: number, drum: Drum, level: number][]) {
  const x = new Float32Array(seconds * RATE);
  const number = madeUpNumbers(5);
  // A bass note under everything.
  for (let i = 0; i < x.length; i++) x[i] = 0.05 * Math.sin((2 * Math.PI * 65 * i) / RATE);
  for (const [time, { hz = 0, noise = 0, rings }, level] of hits) {
    const from = Math.round(time * RATE);
    for (let i = 0; i < 6 * rings * RATE && from + i < x.length; i++) {
      const t = i / RATE;
      const wave = hz ? Math.sin(2 * Math.PI * hz * t) : 0;
      x[from + i]! += level * Math.exp(-t / rings) * (wave + noise * (number() - 0.5));
    }
  }
  return x;
}

describe('stretchesOf', () => {
  it('covers the record without a gap', () => {
    for (const frames of [1, 900, 3000, 24_000, 120_001]) {
      const all = stretchesOf(frames, 5);
      expect(all[0]!.from).toBe(0);
      expect(all.at(-1)!.to).toBe(frames);
      for (const [i, s] of all.slice(1).entries()) expect(s.from).toBe(all[i]!.to);
    }
    expect(stretchesOf(900, 5)).toHaveLength(1);
    expect(stretchesOf(24_000, 5)).toHaveLength(5);
    // Twenty minutes: no stretch is longer than a minute.
    expect(stretchesOf(120_000, 5)).toHaveLength(20);
  });
});

describe('piecesOf', () => {
  /** Curves of so many seconds, in which drums are heard from `from` to `to`. */
  const curves = (seconds: number, ...drums: [from: number, to: number][]) => {
    const said = new Float32Array(seconds * 100 * HEARD.length);
    for (const [from, to] of drums)
      said.fill(0.5, from * 100 * HEARD.length, to * 100 * HEARD.length);
    return said;
  };

  it('listens where the drums are, in every third of a record', () => {
    const pieces = piecesOf(curves(240, [30, 50], [100, 101], [120, 160], [200, 240]));
    expect(pieces).toHaveLength(3);
    for (const { start, frames } of pieces) {
      expect(frames).toBe(768);
      expect(start + frames / 50).toBeLessThanOrEqual(240);
    }
    expect(pieces[0]!.start).toBeGreaterThanOrEqual(30);
    expect(pieces[0]!.start).toBeLessThanOrEqual(35);
    expect(pieces[1]!.start).toBeGreaterThanOrEqual(120);
    expect(pieces[2]!.start).toBeGreaterThanOrEqual(200);
  });

  it('takes what there is of a short one, and nothing of a very short one', () => {
    expect(piecesOf(curves(40, [0, 40]))).toHaveLength(2);
    expect(piecesOf(curves(20, [0, 20]))).toHaveLength(1);
    const [only, ...others] = piecesOf(curves(9, [0, 9]));
    // Whole blocks of sixteen, as the network wants them.
    expect(only).toEqual({ start: 0, frames: 448 });
    expect(others).toEqual([]);
    expect(piecesOf(curves(4, [0, 4]))).toEqual([]);
  });
});

describe('with a file', () => {
  let dir = '';
  let model = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kb-drum-read-'));
    model = join(dir, 'model.pth');
    await writeFile(model, weightsFile());
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const wav = async (name: string, ...channels: Float32Array[]) => {
    const file = join(dir, name);
    await writeFloatWav(file, channels, RATE);
    return file;
  };

  it('hears a stretch with the music around it, and says when it was', async () => {
    const number = madeUpNumbers(9);
    const blows = () => {
      let loud = 0;
      return Float32Array.from({ length: 20 * RATE }, (_, i) => {
        if (i % (RATE / 20) === 0) loud = number() ** 3;
        return (number() - 0.5) * loud;
      });
    };
    const file = await wav('blows.wav', blows(), blows());
    // As they are, the made-up weights never let go of what they heard. The real ones do.
    const wild = tensorsOf(weightsFile());
    const net = drumNet((index, length) =>
      wild(index, length).map((v) => (index >= 24 && index < 48 ? v / 12 : v)),
    );
    const whole = await hearStretch(net, { file, from: 0, to: 2000, gain: 1 });
    expect(whole.curves).toHaveLength(2000 * HEARD.length);
    expect(whole.levels).toHaveLength(2000 * LEVELS_A_FRAME * RANGES.length);
    const part = await hearStretch(net, { file, from: 800, to: 1100, gain: 1 });
    const [wide, high] = [HEARD.length, LEVELS_A_FRAME * RANGES.length];
    const most = (a: Float32Array, b: Float32Array, of: (v: number) => number) =>
      a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!) / of(b[i]!)), 0);
    const curves = (from: number) => whole.curves.slice(from * wide, (from + 300) * wide);
    expect(most(part.curves, curves(800), () => 1)).toBeLessThan(1.5e-4);
    expect(most(part.curves, curves(799), () => 1)).toBeGreaterThan(3e-4);
    expect(most(part.curves, curves(801), () => 1)).toBeGreaterThan(3e-4);
    const levels = whole.levels.slice(800 * high, 1100 * high);
    expect(most(part.levels, levels, (v) => 1e-6 + v)).toBeLessThan(1e-3);
  }, 30_000);

  it('measures how loud a record is without its pauses', async () => {
    const tone = (level: number) =>
      Float32Array.from({ length: 16 * RATE }, (_, i) =>
        // The second half is a pause.
        i < 8 * RATE ? level * Math.sin(i / 20) : 0.001 * Math.sin(i / 20),
      );
    // A sine of 0.1 has a mean power of -23 dB: 11 dB are missing. In both channels it is as loud.
    expect(await gainOf(await wav('soft.wav', tone(0.1)))).toBeCloseTo(3.55, 1);
    expect(await gainOf(await wav('both.wav', tone(0.1), tone(0.1)))).toBeCloseTo(3.55, 1);
    expect(await gainOf(await wav('loud.wav', tone(0.8)))).toBeCloseTo(3.55 / 8, 2);
    expect(await gainOf(await wav('silence.wav', new Float32Array(2 * RATE)))).toBe(1);
    expect(await gainOf(await wav('blink.wav', tone(0.1).slice(0, 0.2 * RATE)))).toBe(1);
  });

  it('hears the same in a soft copy of a record', async () => {
    const x = sound(
      10,
      Array.from({ length: 19 }, (_, i) => [0.5 + i / 2, KICK, 0.5]),
    );
    const net = drumNet(tensorsOf(weightsFile()));
    const hear = async (name: string, level: number) => {
      const file = await wav(
        name,
        x.map((v) => v * level),
      );
      return hearStretch(net, { file, from: 0, to: 1000, gain: await gainOf(file) });
    };
    const { curves } = await hear('as-it-is.wav', 1);
    expect(Math.max(...curves) - Math.min(...curves)).toBeGreaterThan(0.1);
    const soft = await hear('soft-copy.wav', 1 / 16);
    expect(soft.curves.every((v, i) => Math.abs(v - curves[i]!) < 1e-3)).toBe(true);
  }, 30_000);

  it('reads the same in a soft copy of a record', async () => {
    // Made-up weights that are sure of something, whatever it is.
    const loudly = join(dir, 'sure.pth');
    const sure = (index: number, length: number) =>
      madeUpWeights(index, length).map((v) => (index === 48 ? 10 * v : v));
    await writeFile(loudly, weightsFile(sure));
    const blows = Array.from({ length: 19 }, (_, i): [number, Drum, number] => [
      0.5 + i / 2,
      i % 2 ? { noise: 1, rings: 0.08 } : KICK,
      0.5,
    ]);
    const x = sound(10, blows);
    const read = async (name: string, level: number) => {
      const file = await wav(
        name,
        x.map((v) => v * level),
      );
      const { hits } = await readDrums(file, { model: loudly, count: FOUR_FOUR });
      return hits.map(({ time, drum }) => `${time.toFixed(2)} ${drum}`);
    };
    const loud = await read('loudly.wav', 1);
    expect(loud.length).toBeGreaterThan(5);
    expect(await read('softly.wav', 1 / 16)).toEqual(loud);
  }, 30_000);

  it('reads on threads and tells how far it is', async () => {
    const file = await wav('short.wav', sound(6, [[1, KICK, 0.5]]));
    const parts: number[] = [];
    const reading = await readDrums(file, {
      model,
      count: FOUR_FOUR,
      onProgress: (part) => parts.push(part),
    });
    expect(reading.seconds).toBeCloseTo(6, 3);
    // What made-up weights hear means nothing, but it has the right shape.
    for (const hit of reading.hits) {
      expect(hit.time).toBeGreaterThanOrEqual(0);
      expect(hit.time).toBeLessThan(6);
      expect(Number.isFinite(hit.loud)).toBe(true);
    }
    expect(parts).toEqual([0.5, 1]);
  }, 30_000);

  it('hears with the second network where beats are, when it is there', async () => {
    const file = await wav('hints.wav', sound(20, [[1, KICK, 0.5]]));
    const beatModel = join(dir, 'beats.ckpt');
    const lengths: number[] = [];
    beatNet((index, length) => madeUpBeatWeights(index, (lengths[index] = length)));
    await writeFile(beatModel, weightsFile(madeUpBeatWeights, lengths, 4));
    const { hints } = await readDrums(file, { model, beatModel, count: FOUR_FOUR });
    expect(hints).toHaveLength(1);
    const [{ start, said }] = hints as [BeatHints];
    // On a thread it says what it says here.
    const here = await hearPiece(beatNet(madeUpBeatWeights), { file, start, frames: 768 });
    expect(said).toHaveLength(2 * 768);
    expect(said.every((v, i) => Math.abs(v - here[i]!) < 1e-3)).toBe(true);
    expect((await readDrums(file, { model, beatModel: null, count: FOUR_FOUR })).hints).toEqual([]);
  }, 30_000);

  it('stops when it is told to, and says in plain words when it cannot read', async () => {
    const file = await wav('stop.wav', sound(6, []));
    const stop = new AbortController();
    const options = { model, count: FOUR_FOUR, signal: stop.signal };
    const reading = readDrums(file, options);
    stop.abort(new UserError('Stopped'));
    await expect(reading).rejects.toThrow('Stopped');
    await expect(readDrums(file, options)).rejects.toThrow('Stopped');
    const broken = { model: join(dir, 'none.pth'), count: FOUR_FOUR };
    await expect(readDrums(file, broken)).rejects.toThrow('could not be read');
  }, 30_000);

  it('is not kept waiting by a thread that ends on its own', async () => {
    const dying = join(dir, 'dying.mjs');
    await writeFile(
      dying,
      "import { parentPort } from 'node:worker_threads';\n" +
        "parentPort.on('message', () => process.exit(3));\n",
    );
    const thread = new Thread({}, pathToFileURL(dying));
    const job = { hits: [], seconds: 1, count: FOUR_FOUR };
    await expect(thread.ask('count', job)).rejects.toThrow('ended with code 3');
    // Nor when it ended before it had anything to do.
    await expect(thread.ask('count', job)).rejects.toThrow('ended with code 3');
  }, 5000);

  it('counts hits again without the network', async () => {
    const hits = Array.from({ length: 64 }, (_, i) => ({
      time: 0.5 + i * 0.3,
      curve: i % 2,
      strength: 0.9,
      drum: 'kick' as const,
      loud: 0,
    }));
    const beats = await countBeats({ seconds: 20, hits }, { timeSig: [4, 4], bpm: 200 });
    for (const { times } of beats) expect(times[1]! - times[0]!).toBeCloseTo(0.3, 1);
    expect(beats.map((b) => b.meter.steps)).toEqual([4, 3]);
  }, 30_000);

  it('tells the toms by their pitch, and a soft hit from a loud one', async () => {
    const times = [1, 2, 3, 4, 5, 6];
    const kinds = ['tomFloor', 'tomMid', 'tomHigh', 'tomHigh', 'tomMid', 'tomFloor'];
    const levels = [0.5, 0.5, 0.5, 0.05, 0.05, 0.05];
    const x = sound(
      8,
      times.map((t, i) => [t, TOMS[kinds[i]!]!, levels[i]!]),
    );
    const file = await wav('toms.wav', x);
    const { levels: heard } = await hearStretch(drumNet(tensorsOf(weightsFile())), {
      file,
      from: 0,
      to: 800,
      gain: 1,
    });
    const curves = new Float32Array(800 * HEARD.length);
    // The curve of the toms, as the real weights draw it: 8 ms ahead of the sound.
    for (const t of times) {
      for (const [away, height] of [0.3, 0.9, 0.5].entries()) {
        curves[(Math.round(t * 100) - 2 + away) * HEARD.length + 2] = height;
      }
    }
    const { hits, seconds } = await finishRecord({ file, curves, levels: heard });
    expect(seconds).toBeCloseTo(8, 3);
    expect(hits.map((h) => h.drum)).toEqual(kinds);
    for (const [i, hit] of hits.entries())
      expect(Math.abs(hit.time - times[i]!)).toBeLessThan(0.01);
    // The mid tom of each pair: ten times the level is 20 dB.
    expect(hits[1]!.loud - hits[4]!.loud).toBeGreaterThan(12);
    expect(hits[1]!.loud - hits[4]!.loud).toBeLessThan(25);
  }, 30_000);
});
