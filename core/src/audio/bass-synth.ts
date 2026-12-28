// The written bass as sound: BassNote[] + tempo + sound → mono float samples at the song's rate.
// A plucked-string model (Karplus-Strong with a lowpass in the loop and a fractional delay tuned
// so the loop's whole delay at the fundamental is one period: equal temperament to a fraction of a
// cent). `fuzz` is the same string driven into a soft clipper. One voice: a note ends where the
// next begins. Every note fades in and out, and each is levelled so nothing peaks above -4 dBFS.
// The sounds both, finger, pick and dirt are recorded notes instead (bass-sampler.ts).
import { playSampled } from './bass-sampler.ts';
import type { SampledSound } from './bass-sampler.ts';
import { FloatWavWriter } from './wav.ts';
import type { BassNote, BassSound } from './parts-types.ts';

/** What makes the same string a bass or a guitar. */
export interface StringTone {
  /** Seconds the highs (around 1.5 kHz) take to die away. */
  highs: number;
  /** Seconds the note itself takes; without it as on a bass, longer the lower it is. */
  ring?: number;
  /** Where the pickup and the speaker stop, in Hz. */
  toneHz: number;
  /** How hard it is driven into a soft clipper. */
  drive?: number;
}

const BASS_TONES: Record<Exclude<BassSound, SampledSound>, StringTone> = {
  // A round bass string loses its highs fast.
  pluck: { highs: 0.18, toneHz: 3200 },
  fuzz: { highs: 0.18, toneHz: 2200, drive: 7 },
};

export interface BassRender {
  /** Beats from the clip start. */
  notes: BassNote[];
  tempo: number;
  sound: BassSound | StringTone;
  sampleRate: number;
  /** Beats of audio to make (the clip length); default the end of the last note. */
  lengthBeats?: number;
  /** Cents off A = 440 Hz (default 0). */
  tuningCents?: number;
}

/** Each note peaks here at velocity 127 (-4 dBFS: a dB under the -3 dBFS the contract allows). */
const NOTE_PEAK = 10 ** (-4 / 20);
const FADE_IN_S = 0.0015;
const FADE_OUT_S = 0.01;
/** A plucked bass is gone long before this; the rest of a longer note is silence. */
const MAX_NOTE_S = 16;
/** Output frames per block handed to the sink; the loop is given back between blocks. */
const BLOCK = 16384;
/** Hand the event loop back at least this often while rendering (ms). */
const SLICE_MS = 20;

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Deterministic noise (mulberry32), so the same notes always give the same file. */
function noise(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** Phase delay in samples of the one-pole lowpass y = (1-a)x + a·y[-1] at ω (radians/sample). */
function lowpassDelay(a: number, w: number): number {
  return Math.atan2(a * Math.sin(w), 1 - a * Math.cos(w)) / w;
}

/** Phase delay in samples of the allpass (C + z^-1) / (1 + C z^-1) at ω. */
function allpassDelay(c: number, w: number): number {
  const phase =
    Math.atan2(-Math.sin(w), c + Math.cos(w)) - Math.atan2(-c * Math.sin(w), 1 + c * Math.cos(w));
  return -phase / w;
}

/** The allpass coefficient whose delay at ω is `delay` samples (0.2..1.2): bisection. */
function allpassFor(delay: number, w: number): number {
  let lo = -0.99;
  let hi = 0.99;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    // The delay falls as C rises.
    if (allpassDelay(mid, w) > delay) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** |H(ω)| of the one-pole lowpass. */
function lowpassGain(a: number, w: number): number {
  return (1 - a) / Math.sqrt(1 - 2 * a * Math.cos(w) + a * a);
}

/**
 * Loop filter for a string at f0: the fundamental rings for t60Low seconds, partials near 1.5 kHz
 * for t60High. Returns the lowpass pole and loop gain.
 */
function stringLoss(f0: number, rate: number, t60Low: number, t60High: number) {
  const w0 = (2 * Math.PI * f0) / rate;
  const wr = (2 * Math.PI * Math.min(1500, rate / 4)) / rate;
  const perLoopLow = 10 ** (-3 / (f0 * t60Low));
  const perLoopHigh = 10 ** (-3 / (f0 * t60High));
  const ratio = perLoopHigh / perLoopLow;
  let lo = 0;
  let hi = 0.995;
  for (let i = 0; i < 60; i++) {
    const a = (lo + hi) / 2;
    if (lowpassGain(a, wr) / lowpassGain(a, w0) > ratio) lo = a;
    else hi = a;
  }
  const a = (lo + hi) / 2;
  return { a, gain: Math.min(0.99999, perLoopLow / lowpassGain(a, w0)) };
}

/** One plucked note, `frames` long, levelled and faded. */
function pluckNote(
  midi: number,
  velocity: number,
  frames: number,
  rate: number,
  string: StringTone,
  tuningCents: number,
  seed: number,
): Float32Array {
  const out = new Float32Array(frames);
  const f0 = 440 * 2 ** ((midi - 69) / 12 + tuningCents / 1200);
  const period = rate / f0;
  const w0 = (2 * Math.PI * f0) / rate;
  // Low notes ring longer, as on a real bass.
  const t60Low = string.ring ?? 2.2 + 2.5 * Math.max(0, (52 - midi) / 28);
  const { a, gain } = stringLoss(f0, rate, t60Low, string.highs);
  const loopDelay = period - lowpassDelay(a, w0);
  const length = Math.max(2, Math.floor(loopDelay - 0.2));
  const c = allpassFor(loopDelay - length, w0);

  // The pluck: the string pulled into a triangle at a fifth of its length, with a little noise,
  // softer (fewer highs) at low velocity; no DC, so the loop rings around zero.
  const vel = Math.min(127, Math.max(1, velocity)) / 127;
  const line = new Float64Array(length);
  const at = Math.max(1, Math.round(length * 0.2));
  const rand = noise(seed);
  const smooth = 0.75 - 0.35 * vel;
  let s = 0;
  for (let i = 0; i < length; i++) {
    const shape = i < at ? i / at : (length - i) / (length - at);
    s = (1 - smooth) * (shape + 0.12 * rand()) + smooth * s;
    line[i] = s;
  }
  let mean = 0;
  for (const v of line) mean += v;
  mean /= length;
  for (let i = 0; i < length; i++) line[i] = line[i]! - mean;

  const sounding = Math.min(frames, Math.round(MAX_NOTE_S * rate));
  let idx = 0;
  let lp = 0;
  let apIn = 0;
  let apOut = 0;
  // Output: a DC blocker at 10 Hz, then a lowpass (pickup and cabinet).
  const hpR = 1 - (2 * Math.PI * 10) / rate;
  let hpIn = 0;
  let hpOut = 0;
  const toneA = Math.exp((-2 * Math.PI * string.toneHz) / rate);
  let tone = 0;
  let tone2 = 0;
  const { drive } = string;
  for (let n = 0; n < sounding; n++) {
    const x = line[idx]!;
    lp = (1 - a) * x + a * lp;
    const ap = c * lp + apIn - c * apOut;
    apIn = lp;
    apOut = ap;
    line[idx] = gain * ap;
    idx = idx + 1 === length ? 0 : idx + 1;
    let y = x - hpIn + hpR * hpOut;
    hpIn = x;
    hpOut = y;
    if (drive) y = Math.tanh(drive * y + 0.15) - Math.tanh(0.15);
    tone = (1 - toneA) * y + toneA * tone;
    tone2 = (1 - toneA) * tone + toneA * tone2;
    out[n] = tone2;
  }
  if (drive) {
    // The clipper's asymmetry leaves DC; take it out again.
    let inPrev = 0;
    let outPrev = 0;
    for (let n = 0; n < sounding; n++) {
      const v = out[n]! - inPrev + hpR * outPrev;
      inPrev = out[n]!;
      outPrev = v;
      out[n] = v;
    }
  }

  const fadeIn = Math.max(1, Math.min(Math.round(FADE_IN_S * rate), Math.floor(frames * 0.3)));
  const fadeOut = Math.max(1, Math.min(Math.round(FADE_OUT_S * rate), Math.floor(frames * 0.3)));
  for (let i = 0; i < fadeIn; i++)
    out[i] = out[i]! * (0.5 - 0.5 * Math.cos((Math.PI * i) / fadeIn));
  for (let i = 0; i < fadeOut; i++) {
    const k = frames - 1 - i;
    out[k] = out[k]! * (0.5 - 0.5 * Math.cos((Math.PI * i) / fadeOut));
  }
  // The fades end on exact zeros (no -0 from a negative sample times zero).
  out[0] = 0;
  out[frames - 1] = 0;
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) {
    const level = (NOTE_PEAK * (0.15 + 0.85 * vel)) / peak;
    for (let i = 0; i < frames; i++) out[i] = out[i]! * level;
  }
  return out;
}

interface Voice {
  start: number;
  frames: number;
  midi: number;
  velocity: number;
}

/** Notes as one voice: in time order, each cut where the next begins, all inside the length. */
function voices(render: BassRender): { voices: Voice[]; total: number } {
  const toFrames = (beats: number) => Math.round(((beats * 60) / render.tempo) * render.sampleRate);
  const notes = render.notes
    .filter((n) => Number.isFinite(n.beat) && Number.isFinite(n.length) && n.length > 0)
    .filter((n) => n.beat >= 0)
    .sort((a, b) => a.beat - b.beat);
  const lastEnd = Math.max(0, ...notes.map((n) => n.beat + n.length));
  const total = toFrames(render.lengthBeats ?? lastEnd);
  const out: Voice[] = [];
  notes.forEach((n, i) => {
    const start = toFrames(n.beat);
    const next = notes[i + 1];
    const end = Math.min(toFrames(n.beat + n.length), next ? toFrames(next.beat) : Infinity, total);
    // Shorter than 2 ms cannot fade in and out: it is left out.
    if (end - start < render.sampleRate * 0.002) return;
    // A string has died long before 16 s: the rest of a longer note is written as silence, not
    // computed (one 3-minute note would be 8.6 M samples in one step).
    const frames = Math.min(end - start, Math.round(MAX_NOTE_S * render.sampleRate));
    out.push({ start, frames, midi: n.midi, velocity: n.velocity ?? 100 });
  });
  return { voices: out, total };
}

/** Sum of squares and length of the sounding notes, filled while rendering. */
export interface BassLevel {
  sumSquares: number;
  frames: number;
}

/** RMS of the sounding notes in dBFS (-Infinity when nothing sounds). */
export const levelDb = (level: BassLevel): number =>
  level.frames > 0 && level.sumSquares > 0
    ? 10 * Math.log10(level.sumSquares / level.frames)
    : -Infinity;

/**
 * Streams the samples in time order, block by block, yielding to the event loop between them.
 * `level` gathers the RMS of the notes themselves (not the rests), for the clip gain.
 */
export async function renderBass(
  render: BassRender,
  sink: (block: Float32Array) => void | Promise<void>,
  level?: BassLevel,
): Promise<number> {
  const { voices: list, total } = voices(render);
  const { sound } = render;
  const block = new Float32Array(BLOCK);
  let filled = 0;
  let written = 0;
  let slice = performance.now();
  const flush = async () => {
    if (filled === 0) return;
    await sink(block.subarray(0, filled));
    written += filled;
    filled = 0;
    if (performance.now() - slice > SLICE_MS) {
      await yieldLoop();
      slice = performance.now();
    }
  };
  const push = async (samples: Float32Array | null, count: number) => {
    let from = 0;
    while (from < count) {
      const take = Math.min(BLOCK - filled, count - from);
      if (samples) block.set(samples.subarray(from, from + take), filled);
      else block.fill(0, filled, filled + take);
      filled += take;
      from += take;
      if (filled === BLOCK) await flush();
    }
  };
  if (typeof sound === 'string' && sound !== 'pluck' && sound !== 'fuzz') {
    const cents = render.tuningCents ?? 0;
    await playSampled(list, total, sound, render.sampleRate, cents, async (samples, sounding) => {
      if (level) {
        for (const { from, to } of sounding) {
          for (let k = from; k < to; k++) level.sumSquares += samples[k]! ** 2;
          level.frames += to - from;
        }
      }
      await push(samples, samples.length);
    });
    await flush();
    return written;
  }
  const string = typeof sound === 'string' ? BASS_TONES[sound] : sound;
  let at = 0;
  for (const [i, v] of list.entries()) {
    await push(null, v.start - at);
    const samples = pluckNote(
      v.midi,
      v.velocity,
      v.frames,
      render.sampleRate,
      string,
      render.tuningCents ?? 0,
      0x5eed + i * 7919 + v.midi,
    );
    if (level) {
      for (let k = 0; k < v.frames; k++) level.sumSquares += samples[k]! * samples[k]!;
      level.frames += v.frames;
    }
    await push(samples, v.frames);
    at = v.start + v.frames;
    if (performance.now() - slice > SLICE_MS) {
      await yieldLoop();
      slice = performance.now();
    }
  }
  await push(null, total - at);
  await flush();
  return written;
}

/** The whole rendering in one array (tests and short parts). */
export async function renderBassSamples(render: BassRender): Promise<Float32Array> {
  const blocks: Float32Array[] = [];
  const frames = await renderBass(render, (block) => {
    blocks.push(block.slice());
  });
  const out = new Float32Array(frames);
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/** Renders into a 32-bit float mono WAV; returns its frame count. */
export async function writeBassWav(
  path: string,
  render: BassRender,
  level?: BassLevel,
): Promise<number> {
  const writer = await FloatWavWriter.create(path, 1, render.sampleRate);
  try {
    await renderBass(render, (block) => writer.write([block], block.length), level);
  } catch (error) {
    await writer.close().catch(() => 0);
    throw error;
  }
  return writer.close();
}
