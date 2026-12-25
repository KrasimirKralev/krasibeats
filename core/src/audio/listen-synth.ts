// Made ground truth for the hearing's tests: guitar-like sound with known notes, timing, tuning,
// distortion and noise, written as WAV files. Only tests use it; nothing here is ever played.
import { open } from 'node:fs/promises';
import { writeFloatWav } from './wav.ts';

export interface SynthNote {
  /** Song beats (quarter notes) from the start of the sound. */
  beat: number;
  length: number;
  /** One MIDI note, or several struck together (a chord through one amp). */
  midi: number | number[];
  /** 0..1, default 1. */
  velocity?: number;
}

export interface SynthOptions {
  tempo: number;
  notes: SynthNote[];
  /** Total length in beats (default: the end of the last note plus one beat). */
  beats?: number;
  sampleRate?: number;
  /** Every pitch this many cents above A = 440 tuning. */
  detuneCents?: number;
  /** tanh drive on the summed sound: 0 = clean, 10 = heavy. */
  drive?: number;
  /** A cabinet-like band: second-order high-pass at 100 Hz, low-pass at 4.5 kHz. */
  cab?: boolean;
  /** White noise added after the amp, RMS in dBFS. */
  noiseDb?: number;
  /** Every note this many ms late (negative = early). */
  shiftMs?: number;
  /** Peak of the playing (default 0.5). */
  peak?: number;
  /** Uniform random timing error per note, ± this many ms. */
  jitterMs?: number;
  /** Harmonic h has amplitude 1 / h^rolloff (default 1). */
  rolloff?: number;
  /** Extra weight of the fundamental (default 1; < 1 makes a weak fundamental). */
  fundamental?: number;
  seed?: number;
}

/** Small seeded generator, so a failing test fails the same way every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function midiToHz(midi: number, cents = 0): number {
  return 440 * 2 ** ((midi - 69 + cents / 100) / 12);
}

/** Exact seconds of a note start in the made sound (shift included, jitter not). */
export function noteSeconds(o: SynthOptions, beat: number): number {
  return (beat * 60) / o.tempo + (o.shiftMs ?? 0) / 1000;
}

function biquad(x: Float32Array, b0: number, b1: number, b2: number, a1: number, a2: number): void {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

/** RBJ cookbook second-order filters. */
function filter(x: Float32Array, rate: number, kind: 'hp' | 'lp', hz: number): void {
  const w = (2 * Math.PI * hz) / rate;
  const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  if (kind === 'lp') {
    biquad(
      x,
      (1 - cos) / 2 / a0,
      (1 - cos) / a0,
      (1 - cos) / 2 / a0,
      (-2 * cos) / a0,
      (1 - alpha) / a0,
    );
  } else {
    biquad(
      x,
      (1 + cos) / 2 / a0,
      -(1 + cos) / a0,
      (1 + cos) / 2 / a0,
      (-2 * cos) / a0,
      (1 - alpha) / a0,
    );
  }
}

/** Adds one plucked string: decaying harmonics, a pick click, a short release when it stops. */
function addString(
  out: Float32Array,
  rate: number,
  startSec: number,
  lengthSec: number,
  hz: number,
  amp: number,
  rolloff: number,
  fundamental: number,
  rnd: () => number,
): void {
  const start = Math.round(startSec * rate);
  const releaseTau = 0.012;
  const end = Math.min(out.length, start + Math.round((lengthSec + 8 * releaseTau) * rate));
  const stopAt = start + Math.round(lengthSec * rate);
  const harmonics = Math.max(1, Math.min(40, Math.floor(5000 / hz)));
  for (let h = 1; h <= harmonics; h++) {
    const w = (2 * Math.PI * hz * h) / rate;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const phase = rnd() * 2 * Math.PI;
    let c = Math.cos(phase);
    let s = Math.sin(phase);
    const a = (amp / h ** rolloff) * (h === 1 ? fundamental : 1);
    const decay = Math.exp(-(1.2 + 0.5 * h) / rate);
    let env = a;
    for (let i = Math.max(0, start); i < end; i++) {
      const k = i - start;
      const attack = k < 0.002 * rate ? k / (0.002 * rate) : 1;
      const release = i < stopAt ? 1 : Math.exp(-(i - stopAt) / (releaseTau * rate));
      out[i] = out[i]! + s * env * attack * release;
      const nc = c * cw - s * sw;
      s = s * cw + c * sw;
      c = nc;
      env *= decay;
    }
  }
  // Pick click: 4 ms of decaying noise.
  const click = Math.round(0.004 * rate);
  for (let k = 0; k < click && start + k < out.length; k++) {
    if (start + k < 0) continue;
    out[start + k] = out[start + k]! + (rnd() * 2 - 1) * amp * 0.3 * (1 - k / click);
  }
}

/** Mono guitar-like sound at `sampleRate` (default 48 kHz). */
export function synthGuitar(o: SynthOptions): Float32Array {
  const rate = o.sampleRate ?? 48000;
  const spb = 60 / o.tempo;
  const lastEnd = o.notes.reduce((m, n) => Math.max(m, n.beat + n.length), 0);
  const beats = o.beats ?? lastEnd + 1;
  const out = new Float32Array(Math.round(beats * spb * rate));
  const rnd = seeded(o.seed ?? 1);
  const shift = (o.shiftMs ?? 0) / 1000;
  for (const note of o.notes) {
    const jitter = o.jitterMs ? ((rnd() * 2 - 1) * o.jitterMs) / 1000 : 0;
    const midis = Array.isArray(note.midi) ? note.midi : [note.midi];
    for (const midi of midis) {
      addString(
        out,
        rate,
        note.beat * spb + shift + jitter,
        note.length * spb,
        midiToHz(midi, o.detuneCents ?? 0),
        (note.velocity ?? 1) / midis.length,
        o.rolloff ?? 1,
        o.fundamental ?? 1,
        rnd,
      );
    }
  }
  const drive = o.drive ?? 0;
  if (drive > 0) {
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    const g = drive / (peak || 1);
    const norm = Math.tanh(drive);
    for (let i = 0; i < out.length; i++) out[i] = Math.tanh(g * out[i]!) / norm;
  }
  if (o.cab) {
    filter(out, rate, 'hp', 100);
    filter(out, rate, 'hp', 100);
    filter(out, rate, 'lp', 4500);
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const scale = peak > 0 ? (o.peak ?? 0.5) / peak : 0;
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * scale;
  if (o.noiseDb !== undefined) addNoise(out, o.noiseDb, (o.seed ?? 1) + 7);
  return out;
}

/** White noise at `db` dBFS RMS, in place. */
export function addNoise(x: Float32Array, db: number, seed = 3): Float32Array {
  const rnd = seeded(seed);
  // Uniform noise in [-a, a] has RMS a / sqrt(3).
  const a = 10 ** (db / 20) * Math.sqrt(3);
  for (let i = 0; i < x.length; i++) x[i] = x[i]! + (rnd() * 2 - 1) * a;
  return x;
}

/** Linear-interpolation resampling (made test files at another rate). */
export function resampleLinear(x: Float32Array, from: number, to: number): Float32Array {
  const out = new Float32Array(Math.floor((x.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const p = (i * from) / to;
    const k = Math.floor(p);
    const f = p - k;
    out[i] = (x[k] ?? 0) * (1 - f) + (x[k + 1] ?? 0) * f;
  }
  return out;
}

/** 24-bit integer PCM WAV, like older takes. */
export async function writePcm24Wav(
  path: string,
  channels: Float32Array[],
  sampleRate: number,
): Promise<void> {
  const n = channels.length;
  const frames = channels[0]?.length ?? 0;
  const data = Buffer.alloc(frames * n * 3);
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < n; c++) {
      const v = Math.max(-1, Math.min(1, channels[c]![f]!));
      data.writeIntLE(Math.round(v * 8388607), (f * n + c) * 3, 3);
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(n, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * n * 3, 28);
  h.writeUInt16LE(n * 3, 32);
  h.writeUInt16LE(24, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  const fh = await open(path, 'w');
  try {
    await fh.write(h);
    await fh.write(data);
  } finally {
    await fh.close();
  }
}

export { writeFloatWav };
