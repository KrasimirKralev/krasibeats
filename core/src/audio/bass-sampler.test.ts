// The bass made of recorded notes, measured: in tune, struck on the note, one string at a time,
// never clipping, and plain words when its recordings are not there. The sound itself was judged by
// ear once, not here.
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { cents, midiHz, yinPitch } from '../../test/pitch.ts';
import { UserError } from '../errors.ts';
import { writeBassFiles } from '../music/bass-files.ts';
import { playSampled } from './bass-sampler.ts';
import { renderBassSamples } from './bass-synth.ts';
import type { BassNote, BassSound } from './parts-types.ts';

const files = vi.hoisted(() => ({ gone: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const missing = (path: unknown) => files.gone !== '' && String(path).endsWith(files.gone);
  const enoent = () => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
  return {
    ...real,
    readFile: (async (...args: Parameters<typeof real.readFile>) => {
      if (missing(args[0])) throw enoent();
      return real.readFile(...args);
    }) as typeof real.readFile,
    open: async (...args: Parameters<typeof real.open>) => {
      if (missing(args[0])) throw enoent();
      return real.open(...args);
    },
  };
});

const RATE = 48000;
const TEMPO = 120;
const SOUNDS: BassSound[] = ['both', 'finger', 'pick', 'dirt'];
const frameOf = (beat: number) => Math.round(((beat * 60) / TEMPO) * RATE);
const seconds = (s: number) => Math.round(s * RATE);
const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));
const rms = (x: Float32Array, from: number, to: number) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i]! ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
};
const peak = (x: Float32Array, from = 0, to = x.length) => {
  let most = 0;
  for (let i = from; i < to; i++) most = Math.max(most, Math.abs(x[i]!));
  return most;
};
const play = (notes: BassNote[], sound: BassSound, more = {}) =>
  renderBassSamples({ notes, tempo: TEMPO, sound, sampleRate: RATE, ...more });

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('sampler');
});
afterAll(async () => {
  files.gone = '';
  await rm(dir, { recursive: true, force: true });
});

describe('recorded bass: pitch', () => {
  it('every note from A0 (21) to G3 (55) is in tune once the pick has left the string', async () => {
    const notes: BassNote[] = [];
    for (let midi = 21; midi <= 55; midi++)
      notes.push({ beat: (midi - 21) * 2, length: 1.8, midi });
    // A string plucked hard with the fingers starts sharp and takes a second to settle.
    for (const [sound, most] of [
      ['both', 8],
      ['pick', 8],
      ['finger', 15],
    ] as const) {
      const x = await play(notes, sound);
      for (const n of notes) {
        const hz = yinPitch(x, RATE, frameOf(n.beat) + seconds(0.3), seconds(0.45));
        expect(hz, `${sound} midi ${n.midi}`).not.toBeNull();
        const off = cents(hz!, midiHz(n.midi));
        expect(Math.abs(off), `${sound} midi ${n.midi}: ${off.toFixed(1)} cents`).toBeLessThan(
          most,
        );
      }
    }
  });

  it('follows the tuning of the guitar', async () => {
    const notes: BassNote[] = [28, 33, 40].map((midi, i) => ({ beat: i * 2, length: 1.8, midi }));
    const plain = await play(notes, 'both');
    for (const tuningCents of [-33, 17]) {
      const moved = await play(notes, 'both', { tuningCents });
      for (const n of notes) {
        const from = frameOf(n.beat) + seconds(0.3);
        const [a, b] = [plain, moved].map((x) => yinPitch(x, RATE, from, seconds(0.45))!);
        expect(Math.abs(cents(b!, a!) - tuningCents)).toBeLessThan(2);
      }
    }
  });
});

describe('recorded bass: time', () => {
  it('strikes every note where it is written, also in a fast row', async () => {
    const notes: BassNote[] = [];
    for (let i = 0; i < 12; i++) notes.push({ beat: 1 + i * 2, length: 0.5, midi: 26 + i * 2 });
    for (const sound of SOUNDS) {
      const x = await play(notes, sound);
      for (const n of notes) {
        const at = frameOf(n.beat);
        // Nothing before the few milliseconds a string takes to move, then most of its loudness.
        expect(db(peak(x, at - seconds(0.05), at - seconds(0.008)))).toBeLessThan(-50);
        expect(peak(x, at, at + seconds(0.03))).toBeGreaterThan(
          0.3 * peak(x, at, at + seconds(0.2)),
        );
      }
    }
  });

  it('stops a note at its end: the rests are silent', async () => {
    const notes: BassNote[] = [
      { beat: 0, length: 1, midi: 28 },
      { beat: 2, length: 0.5, midi: 40 },
    ];
    for (const sound of SOUNDS) {
      const x = await play(notes, sound, { lengthBeats: 4 });
      expect(x.length).toBe(frameOf(4));
      expect(db(peak(x, frameOf(1) + seconds(0.12), frameOf(2) - seconds(0.01)))).toBeLessThan(-55);
      expect(db(peak(x, frameOf(2.5) + seconds(0.12), x.length))).toBeLessThan(-55);
    }
  });

  it('hands on a long rest in small pieces, so the core goes on beside it', async () => {
    const voice = (start: number) => ({ start, frames: seconds(1), midi: 33, velocity: 100 });
    const pieces: number[] = [];
    let held = 0;
    await playSampled(
      [voice(0), voice(seconds(60))],
      seconds(62),
      'both',
      RATE,
      0,
      async (samples, sounding) => {
        pieces.push(samples.length);
        for (const { from, to } of sounding) held += to - from;
      },
    );
    expect(pieces.reduce((a, b) => a + b, 0)).toBe(seconds(62));
    expect(Math.max(...pieces)).toBeLessThanOrEqual(16_384);
    // The level is measured on the two notes, not on the rest between them.
    expect(held).toBe(2 * seconds(1));
  });

  it('measures every frame of a held note, also under the attack of the next one', async () => {
    const tenth = seconds(0.1);
    const row = Array.from({ length: 10 }, (_, i) => ({
      ...{ start: i * tenth, frames: tenth, midi: 33, velocity: 100 },
    }));
    let held = 0;
    await playSampled(row, seconds(2), 'pick', RATE, 0, async (_, sounding) => {
      for (const { from, to } of sounding) held += to - from;
    });
    expect(held).toBe(10 * tenth);
  });

  it('is silent by the end of its file: a last note cut off there would click', async () => {
    for (const sound of SOUNDS) {
      const x = await play([{ beat: 0, length: 4, midi: 28 }], sound, { lengthBeats: 4 });
      expect(x.length).toBe(frameOf(4));
      expect(db(peak(x, x.length - seconds(0.2), x.length - seconds(0.1)))).toBeGreaterThan(-40);
      expect(db(Math.abs(x.at(-1)!)), sound).toBeLessThan(-50);
    }
  });

  it('plays at 8 kHz too', async () => {
    for (const sound of SOUNDS) {
      const x = await play([{ beat: 0, length: 4, midi: 28 }], sound, { sampleRate: 8000 });
      expect(x.every(Number.isFinite), sound).toBe(true);
      expect(db(peak(x)), sound).toBeGreaterThan(-30);
      expect(db(peak(x)), sound).toBeLessThan(-3.9);
    }
  });

  it('has one string: a long note ends where the next is struck', async () => {
    const held = await play([{ beat: 0, length: 8, midi: 28 }], 'both');
    const cut = await play(
      [
        { beat: 0, length: 8, midi: 28 },
        { beat: 2, length: 1, midi: 35 },
      ],
      'both',
    );
    const from = frameOf(2) + seconds(0.3);
    const hz = yinPitch(cut, RATE, from, seconds(0.2))!;
    expect(Math.abs(cents(hz, midiHz(35)))).toBeLessThan(12);
    // The rest of the held note is gone, not only quieter under the new one.
    const after = (x: Float32Array) => rms(x, frameOf(3) + seconds(0.12), frameOf(5));
    expect(db(after(held))).toBeGreaterThan(-40);
    expect(db(after(cut))).toBeLessThan(-55);
  });
});

describe('recorded bass: level', () => {
  it('stays under -3.9 dBFS whatever is played', async () => {
    const notes: BassNote[] = Array.from({ length: 64 }, (_, i) => ({
      beat: i * 0.37,
      length: 0.2 + ((i * 7) % 5) * 0.4,
      midi: 21 + ((i * 13) % 35),
      velocity: 127,
    }));
    for (const sound of SOUNDS) {
      const top = db(peak(await play(notes, sound)));
      expect(top, sound).toBeLessThan(-3.9);
      expect(top, sound).toBeGreaterThan(-9);
    }
  });

  it('plays a harder note louder, all sounds about as loud as each other', async () => {
    const levels = [];
    for (const sound of SOUNDS) {
      const at = async (velocity: number) => {
        const notes = Array.from({ length: 8 }, (_, i) => ({
          beat: i,
          length: 0.9,
          midi: 26 + i,
          velocity,
        }));
        const x = await play(notes, sound);
        return db(rms(x, 0, x.length));
      };
      const [soft, usual, hard] = [await at(60), await at(100), await at(122)];
      expect(usual - soft, sound).toBeGreaterThan(2);
      expect(hard - usual, sound).toBeGreaterThan(0.5);
      levels.push(usual);
    }
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(3);
  });

  it('never plays the same recording twice in a row of equal notes', async () => {
    const notes = Array.from({ length: 4 }, (_, i) => ({ beat: i * 2, length: 1, midi: 28 }));
    const x = await play(notes, 'finger');
    const part = (i: number) => x.slice(frameOf(i * 2), frameOf(i * 2) + seconds(0.3));
    let same = 0;
    for (let i = 1; i < 4; i++) {
      const [a, b] = [part(i - 1), part(i)];
      if (a.every((v, k) => Math.abs(v - b[k]!) < 1e-4)) same++;
    }
    expect(same).toBe(0);
  });

  it('the same notes give the same samples', async () => {
    const notes: BassNote[] = [
      { beat: 0, length: 1, midi: 30 },
      { beat: 1, length: 1, midi: 33 },
    ];
    expect(await play(notes, 'both')).toEqual(await play(notes, 'both'));
  });
});

describe('recorded bass: its recordings are missing', () => {
  const write = async (name: string) => {
    const songDir = join(dir, name);
    await mkdir(join(songDir, 'audio'), { recursive: true });
    const made = writeBassFiles({
      songDir,
      notes: [{ beat: 0, length: 1, midi: 30 }],
      tempo: TEMPO,
      sound: 'both',
      sampleRate: RATE,
      lengthBeats: 2,
      now: new Date('2026-01-20T20:00:00Z'),
    });
    return { songDir, made };
  };

  it('one of them: says what to do, and leaves no half a file', async () => {
    files.gone = '.wav';
    const { songDir, made } = await write('one');
    const error = await made.catch((e: unknown) => e);
    files.gone = '';
    expect(error).toBeInstanceOf(UserError);
    expect(await readdir(join(songDir, 'audio'))).toEqual([]);
  });

  it('all of them: the same, and the next try works once they are back', async () => {
    vi.resetModules();
    const fresh = await import('../music/bass-files.ts');
    const songDir = join(dir, 'all');
    await mkdir(join(songDir, 'audio'), { recursive: true });
    const input = {
      songDir,
      notes: [{ beat: 0, length: 1, midi: 30 }],
      tempo: TEMPO,
      sound: 'both' as const,
      sampleRate: RATE,
      lengthBeats: 2,
      now: new Date('2026-01-20T20:00:00Z'),
    };
    files.gone = 'kit.json';
    await expect(fresh.writeBassFiles(input)).rejects.toThrow(
      'The bass sounds are missing. Install KrasiBeats again',
    );
    expect(await readdir(join(songDir, 'audio'))).toEqual([]);
    files.gone = '';
    const { file } = await fresh.writeBassFiles(input);
    expect(await readdir(join(songDir, 'audio'))).toContain(file.replace('audio/', ''));
  });
});
