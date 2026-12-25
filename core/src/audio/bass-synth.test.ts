// The bass synth, measured (nothing is judged by ear): pitch per note against equal temperament,
// peak, fades, silence in rests, speed, and that it never holds the event loop for long.
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { cents, midiHz, yinPitch } from '../../test/pitch.ts';
import { renderBass, renderBassSamples, writeBassWav } from './bass-synth.ts';
import type { BassNote, BassSound } from './parts-types.ts';
import { readWavFrames, readWavInfo } from './wav.ts';
import { rm } from 'node:fs/promises';

const RATE = 48000;
const SOUNDS: BassSound[] = ['pluck', 'fuzz'];
const peakDb = (x: Float32Array) => {
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  return 20 * Math.log10(peak);
};
const frameOf = (beat: number, tempo: number, rate = RATE) =>
  Math.round(((beat * 60) / tempo) * rate);

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('bass');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the pitch check itself', () => {
  it('reads pure sines from 30 Hz to 400 Hz within half a cent, at 48 and 44.1 kHz', () => {
    for (const rate of [48000, 44100]) {
      for (const hz of [30.87, 41.2, 55, 73.42, 110, 196, 392]) {
        const x = new Float32Array(rate);
        for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / rate);
        const got = yinPitch(x, rate, 1000, 12000)!;
        expect(Math.abs(cents(got, hz))).toBeLessThan(0.5);
      }
    }
  });
});

describe('bass synth: pitch', () => {
  it('every note from C1 (24) to G4 (67) within 5 cents of equal temperament at A = 440', async () => {
    const tempo = 120;
    // One note per 1.2 beats (0.6 s), each held 1 beat: C1 .. G4 chromatically.
    const notes: BassNote[] = [];
    for (let midi = 24; midi <= 67; midi++) {
      notes.push({ beat: (midi - 24) * 1.2, length: 1, midi, velocity: 100 });
    }
    for (const sound of SOUNDS) {
      const x = await renderBassSamples({ notes, tempo, sound, sampleRate: RATE });
      const worst: [number, number][] = [];
      for (const n of notes) {
        const from = frameOf(n.beat, tempo) + Math.round(0.03 * RATE);
        const hz = yinPitch(x, RATE, from, Math.round(0.4 * RATE));
        expect(hz, `${sound} midi ${n.midi}`).not.toBeNull();
        const off = cents(hz!, midiHz(n.midi));
        worst.push([n.midi, off]);
        expect(Math.abs(off), `${sound} midi ${n.midi}: ${off.toFixed(2)} cents`).toBeLessThan(5);
      }
    }
  });

  it('in tune at 44.1 kHz too, and a tuning offset moves every note by exactly that', async () => {
    const tempo = 100;
    const notes: BassNote[] = [28, 33, 38, 43, 47, 52, 60].map((midi, i) => ({
      beat: i * 1.5,
      length: 1.2,
      midi,
    }));
    for (const [rate, tuning] of [
      [44100, 0],
      [48000, -33],
      [48000, 17],
    ] as const) {
      const x = await renderBassSamples({
        notes,
        tempo,
        sound: 'pluck',
        sampleRate: rate,
        tuningCents: tuning,
      });
      for (const n of notes) {
        const from = frameOf(n.beat, tempo, rate) + Math.round(0.03 * rate);
        const hz = yinPitch(x, rate, from, Math.round(0.45 * rate))!;
        expect(Math.abs(cents(hz, midiHz(n.midi)) - tuning)).toBeLessThan(5);
      }
    }
  });
});

describe('bass synth: level and edges', () => {
  it('peaks at or below -3 dBFS whatever the notes (overlapping, velocity 127, low and high)', async () => {
    const notes: BassNote[] = [];
    for (let i = 0; i < 64; i++) {
      notes.push({
        beat: i * 0.37,
        length: 0.2 + ((i * 7) % 5) * 0.4,
        midi: 24 + ((i * 13) % 44),
        velocity: 127,
      });
    }
    for (const sound of SOUNDS) {
      const x = await renderBassSamples({ notes, tempo: 140, sound, sampleRate: RATE });
      expect(peakDb(x)).toBeLessThanOrEqual(-3);
      expect(peakDb(x)).toBeGreaterThan(-12);
    }
  });

  it('every note fades in from zero and out to zero; the rests between notes are silent', async () => {
    const tempo = 120;
    const notes: BassNote[] = [
      { beat: 0, length: 0.45, midi: 28 },
      { beat: 0.5, length: 0.45, midi: 31 },
      { beat: 2, length: 1, midi: 33, velocity: 60 },
      { beat: 3.25, length: 0.2, midi: 40 },
    ];
    for (const sound of SOUNDS) {
      const x = await renderBassSamples({ notes, tempo, sound, sampleRate: RATE, lengthBeats: 4 });
      expect(x.length).toBe(frameOf(4, tempo));
      for (const n of notes) {
        const a = frameOf(n.beat, tempo);
        const b = frameOf(n.beat + n.length, tempo);
        expect(x[a]).toBe(0);
        expect(Math.abs(x[b - 1]!)).toBeLessThan(1e-6);
        // The first and last millisecond rise from and fall to nothing.
        const ms = RATE / 1000;
        for (let i = 0; i < ms / 4; i++) {
          expect(Math.abs(x[a + i]!)).toBeLessThan(0.05);
          expect(Math.abs(x[b - 1 - i]!)).toBeLessThan(0.05);
        }
      }
      // Rests: between notes 2 and 3 (beats 0.95-2) and after the last note.
      for (let i = frameOf(0.95, tempo) + 1; i < frameOf(2, tempo); i++) expect(x[i]).toBe(0);
      for (let i = frameOf(3.45, tempo) + 1; i < x.length; i++) expect(x[i]).toBe(0);
    }
  });

  it('a held note decays and loses its highs first, as a plucked string does', async () => {
    const x = await renderBassSamples({
      notes: [{ beat: 0, length: 8, midi: 33 }],
      tempo: 120,
      sound: 'pluck',
      sampleRate: RATE,
    });
    const rms = (from: number, to: number) => {
      let s = 0;
      for (let i = from; i < to; i++) s += x[i]! ** 2;
      return Math.sqrt(s / (to - from));
    };
    // Brightness: share of the energy in the first difference (rises with high partials).
    const bright = (from: number, to: number) => {
      let d = 0;
      let s = 0;
      for (let i = from + 1; i < to; i++) {
        d += (x[i]! - x[i - 1]!) ** 2;
        s += x[i]! ** 2;
      }
      return d / s;
    };
    const early = [RATE * 0.05, RATE * 0.25] as const;
    const late = [RATE * 3, RATE * 3.2] as const;
    expect(rms(...late)).toBeLessThan(rms(...early) * 0.5);
    expect(bright(...late)).toBeLessThan(bright(...early) * 0.7);
  });

  it('the same notes give the same samples', async () => {
    const r = {
      notes: [{ beat: 0, length: 1, midi: 30 }],
      tempo: 90,
      sound: 'fuzz' as const,
      sampleRate: RATE,
    };
    expect(await renderBassSamples(r)).toEqual(await renderBassSamples(r));
  });
});

describe('bass synth: speed and the event loop', () => {
  it('a three-minute line in under 3 seconds, never holding the loop for more than 100 ms', async () => {
    const tempo = 120;
    // 3 minutes at 120 bpm = 360 beats of eighth notes.
    const notes: BassNote[] = [];
    for (let i = 0; i < 720; i++) notes.push({ beat: i / 2, length: 0.45, midi: 28 + (i % 12) });
    let longest = 0;
    let last = performance.now();
    const probe = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    let frames = 0;
    try {
      frames = await renderBass({ notes, tempo, sound: 'fuzz', sampleRate: RATE }, () => {});
    } finally {
      clearInterval(probe);
    }
    const took = performance.now() - started;
    expect(frames).toBe(frameOf(359.95, tempo));
    expect(took).toBeLessThan(3000);
    expect(longest).toBeLessThan(100);
  });
});

describe('bass synth: the WAV', () => {
  it('writes a mono float WAV whose notes start and sound where the notes say', async () => {
    const tempo = 105;
    const notes: BassNote[] = [
      { beat: 0.5, length: 0.9, midi: 28 },
      { beat: 1.5, length: 0.4, midi: 35 },
      { beat: 2.5, length: 1.4, midi: 26 },
      { beat: 4.25, length: 0.7, midi: 31 },
    ];
    const path = join(dir, 'bass.wav');
    const frames = await writeBassWav(path, {
      notes,
      tempo,
      sound: 'pluck',
      sampleRate: RATE,
      lengthBeats: 6,
    });
    const info = await readWavInfo(path);
    expect([info.channels, info.sampleRate, info.format, info.frames]).toEqual([
      1,
      RATE,
      'float',
      frames,
    ]);
    expect(frames).toBe(frameOf(6, tempo));
    const [x] = await readWavFrames(path, info, 0, info.frames);
    // Note starts: the first sound after at least a millisecond of digital silence.
    const startsAt: number[] = [];
    for (let i = 1; i < x!.length; i++) {
      if (x![i] !== 0 && x!.subarray(Math.max(0, i - 48), i).every((v) => v === 0)) {
        startsAt.push(i);
        i += 480;
      }
    }
    expect(startsAt).toHaveLength(notes.length);
    notes.forEach((n, k) => {
      expect(Math.abs(startsAt[k]! - frameOf(n.beat, tempo)) / RATE).toBeLessThan(0.002);
      const from = frameOf(n.beat, tempo) + Math.round(0.03 * RATE);
      const hz = yinPitch(x!, RATE, from, frameOf(n.length, tempo) - Math.round(0.05 * RATE))!;
      expect(Math.abs(cents(hz, midiHz(n.midi)))).toBeLessThan(5);
    });
  });
});

describe('bass synth: a note far longer than a string rings', () => {
  it('a 3-minute note sounds for 16 s, fades there, and the rest is written as silence', async () => {
    const level = { sumSquares: 0, frames: 0 };
    const blocks: Float32Array[] = [];
    // 360 beats at 120 bpm = 3 minutes.
    const frames = await renderBass(
      { notes: [{ beat: 0, length: 360, midi: 28 }], tempo: 120, sound: 'pluck', sampleRate: RATE },
      (b) => {
        blocks.push(b.slice());
      },
      level,
    );
    expect(frames).toBe(180 * RATE);
    // Only the part a string can ring is made: 16 s, not 3 minutes of samples.
    expect(level.frames).toBe(16 * RATE);
    let at = 0;
    let lastSound = -1;
    for (const b of blocks) {
      for (let i = 0; i < b.length; i++) if (b[i] !== 0) lastSound = at + i;
      at += b.length;
    }
    expect(lastSound).toBeLessThan(16 * RATE);
    expect(lastSound).toBeGreaterThan(15 * RATE);
  });
});
