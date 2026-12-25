// Made ground truth for the sync tests: plucked, guitar-like notes at known times. Nothing here is
// listened to; the tests only know the times they put in.

/** mulberry32: small, seedable, good enough for test data. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SynthNote {
  /** Seconds from the start of the file where the note's rise begins (the onset). */
  time: number;
  midi: number;
  /** Peak amplitude 0..1. */
  amp: number;
}

export interface PluckOptions {
  /** Rise time of every note in ms (raised cosine from 0 to the peak). */
  attackMs?: number;
  /** Decay time constant of the fundamental in seconds. */
  decay?: number;
  /** Amplitude of a steady hiss under everything (0 = none). */
  hiss?: number;
  seed?: number;
}

/**
 * Plucked notes: a few harmonics with exponential decay plus a short pick noise, each note
 * starting with a raised-cosine rise of `attackMs`. A new note damps nothing (strings ring on).
 */
export function pluck(
  rate: number,
  seconds: number,
  notes: SynthNote[],
  { attackMs = 3, decay = 0.35, hiss = 0, seed = 1 }: PluckOptions = {},
): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const rand = prng(seed);
  const attack = Math.max(1, Math.round((attackMs / 1000) * rate));
  const ring = Math.round(1.2 * rate);
  // The pick noise is low-passed near 3 kHz, so a take at 8 kHz and one at 44.1 kHz hold the
  // same sound.
  const smooth = Math.exp((-2 * Math.PI * 3000) / rate);
  for (const note of notes) {
    const first = Math.round(note.time * rate);
    const f0 = 440 * 2 ** ((note.midi - 69) / 12);
    const harmonics: { w: number; amp: number; tau: number; phase: number }[] = [];
    for (let h = 1; h <= 8 && h * f0 < rate * 0.45; h++) {
      harmonics.push({
        w: (2 * Math.PI * h * f0) / rate,
        amp: 1 / h,
        tau: decay / Math.sqrt(h),
        phase: rand() * 2 * Math.PI,
      });
    }
    const norm = harmonics.reduce((sum, h) => sum + h.amp, 0);
    let noise = 0;
    for (let i = 0; i < ring; i++) {
      const n = first + i;
      if (n < 0) continue;
      if (n >= out.length) break;
      const t = i / rate;
      const rise = i < attack ? 0.5 - 0.5 * Math.cos((Math.PI * i) / attack) : 1;
      let v = 0;
      for (const h of harmonics) v += h.amp * Math.exp(-t / h.tau) * Math.sin(h.w * i + h.phase);
      noise = smooth * noise + (1 - smooth) * (rand() * 2 - 1);
      const pick = noise * 1.5 * Math.exp(-t / 0.002);
      out[n] = out[n]! + note.amp * rise * (v / norm + pick);
    }
  }
  if (hiss > 0) for (let n = 0; n < out.length; n++) out[n] = out[n]! + (rand() * 2 - 1) * hiss;
  return out;
}

const SCALE = [40, 43, 45, 47, 50, 52, 55, 57, 59, 62, 64];

/**
 * An irregular riff on the song's sixteenths: each sixteenth plays with a chance that is higher
 * on the beat, strengths vary, so no single period repeats exactly. `shiftMs` moves every note
 * (+ = late); `jitterMs` adds a seeded human spread around that.
 */
export function riff(opts: {
  tempo: number;
  seconds: number;
  seed: number;
  shiftMs?: number;
  jitterMs?: number;
  /** Start the riff after this many seconds of silence (the notes stay on the song grid). */
  from?: number;
  /** Subdivision of the beat the notes sit on (4 = sixteenths, 3 = eighth triplets). */
  perBeat?: number;
}): SynthNote[] {
  const { tempo, seconds, seed, shiftMs = 0, jitterMs = 0, from = 0, perBeat = 4 } = opts;
  const rand = prng(seed);
  const step = 60 / tempo / perBeat;
  const notes: SynthNote[] = [];
  for (let k = 0; k * step < seconds - 0.5; k++) {
    const t = k * step;
    if (t < from) continue;
    const onBeat = k % perBeat === 0;
    if (rand() > (onBeat ? 0.85 : 0.4)) continue;
    const jitter = jitterMs ? (rand() + rand() + rand() - 1.5) * 2 * jitterMs : 0;
    notes.push({
      time: t + (shiftMs + jitter) / 1000,
      midi: SCALE[Math.floor(rand() * SCALE.length)]!,
      amp: 0.25 + rand() * 0.6,
    });
  }
  return notes;
}

/** Notes at random times with no pulse at all (a Poisson process, about `perSecond` a second). */
export function freeNotes(seconds: number, seed: number, perSecond = 3): SynthNote[] {
  const rand = prng(seed);
  const notes: SynthNote[] = [];
  let t = 0.2;
  for (;;) {
    t += -Math.log(1 - rand()) / perSecond + 0.04;
    if (t > seconds - 0.5) break;
    notes.push({
      time: t,
      midi: SCALE[Math.floor(rand() * SCALE.length)]!,
      amp: 0.25 + rand() * 0.6,
    });
  }
  return notes;
}

/** The same notes played `factor` times slower (1.001 = 0.1 % slow), starting at the same time. */
export function slower(notes: SynthNote[], factor: number): SynthNote[] {
  return notes.map((n) => ({ ...n, time: n.time * factor }));
}

export function shifted(notes: SynthNote[], ms: number): SynthNote[] {
  return notes.map((n) => ({ ...n, time: n.time + ms / 1000 }));
}
