// Onset strength for the sync check: one value per millisecond, high where a note starts.
// Energy of the pre-emphasised signal under a 32 ms triangle (two 16 ms boxes in a row), its rise
// per millisecond, square root. A triangle of two 16 ms boxes passes nothing at 62.5 Hz and its
// multiples, so the beating of a low string's harmonics (62-110 Hz apart on a tuned-down
// guitar) does not read as new notes. A sudden note gives a symmetric bump centred on its
// steepest rise, so a note with a rise of T ms reads about 2/3·T after its first sound.
import { readWavFrames } from './wav.ts';
import type { WavInfo } from './wav.ts';

/** Length of one box of the triangle, in ms (the triangle spans twice this). */
export const BOX_MS = 16;
/** Frames computed per pass, so a long take never loads whole. */
const BLOCK_FRAMES = 2000;
/**
 * Corner of the first-order high-pass before the energy (0.97 at 48 kHz), so attacks stand out
 * over ringing bass the same way at any sample rate.
 */
const EMPHASIS_HZ = 233;
/** Onsets closer than this are one onset (a strum's strings). */
const MIN_GAP_MS = 40;

export type Pause = () => Promise<void>;

/** Lets the event loop run between blocks (the sync check shares the core's loop). */
export const yieldToLoop: Pause = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Onset strength of a region of a take: frame k is centred on file second `firstSecond + k/1000`
 * (before the file's start or after its end reads as silence). Frame 0 is always 0.
 */
export async function onsetEnvelope(
  path: string,
  info: WavInfo,
  firstSecond: number,
  frames: number,
  pause: Pause = yieldToLoop,
): Promise<Float32Array> {
  const out = new Float32Array(Math.max(0, frames));
  const rate = info.sampleRate;
  // Half a box in samples: a box covers 2h+1 samples, the triangle 4h+1.
  const h = Math.max(1, Math.round((BOX_MS / 2000) * rate));
  const centre = (k: number) => Math.round((firstSecond + k / 1000) * rate);
  let previous = -1;
  for (let k0 = 0; k0 < frames; k0 += BLOCK_FRAMES) {
    const k1 = Math.min(frames, k0 + BLOCK_FRAMES);
    // Sample s0 is the extra one the pre-emphasis needs before the first triangle.
    const s0 = centre(k0) - 2 * h - 2;
    const count = centre(k1 - 1) + 2 * h - s0 + 2;
    const channels = await readWavFrames(path, info, s0, count);
    const mono = new Float64Array(count);
    for (const channel of channels)
      for (let i = 0; i < count; i++) mono[i] = mono[i]! + channel[i]!;
    const scale = 1 / channels.length;
    const emphasis = Math.exp((-2 * Math.PI * EMPHASIS_HZ) / rate);
    // power[i] for i >= 1; prefix sums turn the two boxes into two subtractions each.
    const p1 = new Float64Array(count + 1);
    for (let i = 1; i < count; i++) {
      const v = (mono[i]! - emphasis * mono[i - 1]!) * scale;
      p1[i + 1] = p1[i]! + v * v;
    }
    p1[1] = 0;
    // box[i] = power summed over [i-h, i+h], for i in [h+1, count-h-1].
    const p2 = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      const box = i - h >= 1 && i + h < count ? p1[i + h + 1]! - p1[i - h]! : 0;
      p2[i + 1] = p2[i]! + box;
    }
    for (let k = k0; k < k1; k++) {
      const at = centre(k) - s0;
      const energy = p2[at + h + 1]! - p2[at - h]!;
      out[k] = previous < 0 ? 0 : Math.sqrt(Math.max(0, energy - previous));
      previous = energy;
    }
    await pause();
  }
  return out;
}

/** What `onsetEnvelope` draws for a sudden note of amplitude `weight` at `centreMs`. */
export function addOnsetBump(env: Float32Array, centreMs: number, weight: number): void {
  // The rise of a triangle-weighted energy over a step is the triangle itself.
  const reach = BOX_MS;
  for (let k = Math.ceil(centreMs - reach); k <= Math.floor(centreMs + reach); k++) {
    if (k < 0 || k >= env.length) continue;
    const shape = 1 - Math.abs(k - centreMs) / reach;
    env[k] = env[k]! + weight * Math.sqrt(Math.max(0, shape));
  }
}

export interface Onset {
  /** Frame position, refined below one frame. */
  at: number;
  strength: number;
}

/**
 * Every peak that clears a tenth of the loud end of the envelope and stands out from its own
 * surroundings (twice the mean of ±50 ms), at least MIN_GAP_MS apart. Ringing notes and a
 * distorted sustain add many weak ones; `strongOnsets` keeps the note starts.
 */
export function pickOnsets(env: Float32Array): Onset[] {
  const values = Array.from(env).filter((v) => v > 0);
  if (values.length === 0) return [];
  values.sort((a, b) => a - b);
  const loud = values[Math.floor(0.995 * (values.length - 1))]!;
  const floor = 0.1 * loud;
  const prefix = new Float64Array(env.length + 1);
  for (let k = 0; k < env.length; k++) prefix[k + 1] = prefix[k]! + env[k]!;
  const localMean = (k: number) => {
    const lo = Math.max(0, k - 50);
    const hi = Math.min(env.length, k + 51);
    return (prefix[hi]! - prefix[lo]!) / (hi - lo);
  };
  const candidates: number[] = [];
  for (let k = 1; k < env.length - 1; k++) {
    const v = env[k]!;
    if (v < floor || v <= env[k - 1]! || v < env[k + 1]!) continue;
    if (v < 2 * localMean(k)) continue;
    candidates.push(k);
  }
  candidates.sort((a, b) => env[b]! - env[a]!);
  const taken: number[] = [];
  const blocked = new Uint8Array(env.length);
  for (const k of candidates) {
    if (blocked[k]) continue;
    taken.push(k);
    const lo = Math.max(0, k - MIN_GAP_MS + 1);
    const hi = Math.min(env.length - 1, k + MIN_GAP_MS - 1);
    for (let j = lo; j <= hi; j++) blocked[j] = 1;
  }
  return taken
    .sort((a, b) => a - b)
    .map((k) => {
      const l = env[k - 1]!;
      const c = env[k]!;
      const r = env[k + 1]!;
      const den = l - 2 * c + r;
      const shift = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
      return { at: k + shift, strength: c };
    });
}

/**
 * The note starts: peaks of at least half the strength of the strong end (95th percentile) of all
 * peaks. On made eighth notes `pickOnsets` finds three peaks per note (ringing harmonics) and
 * this keeps one per note; on distorted takes it lifts the grid fit from noise to 0.6-0.7.
 */
export function strongOnsets(env: Float32Array): Onset[] {
  const all = pickOnsets(env);
  if (all.length === 0) return all;
  const strengths = all.map((o) => o.strength).sort((a, b) => a - b);
  const strong = strengths[Math.floor(0.95 * (strengths.length - 1))]!;
  return all.filter((o) => o.strength >= 0.5 * strong);
}
