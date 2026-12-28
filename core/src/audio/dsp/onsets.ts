// Note onsets: spectral flux on a log-compressed spectrum (32 ms frames, 8 ms hop), peaks well
// above the local median (plain noise has a flat flux, so it gives none), then each onset is
// placed on the attack itself with a 1 ms energy envelope, because the grid offset must be good to
// 5 ms and a frame-centre stamp is biased by up to half a frame.
import { RealFFT, hann } from './fft.ts';

export interface Onset {
  /** Seconds from the start of the signal. */
  t: number;
  /** 0..1 relative to the strong onsets of the same signal. */
  strength: number;
}

export interface Novelty {
  /** Flux per frame. */
  flux: Float32Array;
  /** Seconds per frame. */
  hop: number;
  /** Time of frame 0's centre. */
  t0: number;
}

const N = 512;
const HOP = 128;
/** SuperFlux lag in hops (16 ms). */
const LAG = 2;
/** A peak must stand this far over the local median of the flux. */
const OVER_MEDIAN = 1.8;
/** Within 100 ms of a peak this many times stronger, a peak is masked. */
const MASK = 3;
/** ... and this many robust standard deviations over it. */
const DEVIATIONS = 10;

export function novelty(x: Float32Array, rate: number): Novelty {
  // Frames start one window before the signal, so an attack at its very first sample still
  // shows as a rise from silence.
  const frames = Math.max(0, Math.floor((x.length + N) / HOP));
  const fft = new RealFFT(N);
  const win = hann(N);
  const bins = Math.min(N / 2, Math.floor((6000 / rate) * N));
  const mag = new Float32Array(N / 2 + 1);
  const hist = Array.from({ length: LAG + 1 }, () => new Float32Array(bins));
  const flux = new Float32Array(frames);
  const norm = 2 / (N / 2); // a full-scale sine reads about 1
  for (let j = 0; j < frames; j++) {
    fft.magnitude(x, j * HOP - N, win, mag);
    const cur = hist[j % (LAG + 1)]!;
    // SuperFlux: compare with the frame LAG hops back, widened by one bin, so the slow wobble
    // of a distorted chord's partials does not read as new notes.
    const ref = hist[(j + 1) % (LAG + 1)]!;
    let f = 0;
    for (let k = 1; k < bins; k++) {
      const v = Math.log1p(1000 * mag[k]! * norm);
      if (j >= LAG) {
        const r = Math.max(ref[k - 1] ?? 0, ref[k]!, ref[k + 1] ?? 0);
        const d = v - r;
        if (d > 0) f += d;
      }
      cur[k] = v;
    }
    flux[j] = f;
  }
  return { flux, hop: HOP / rate, t0: -N / 2 / rate };
}

/** Median and median absolute deviation of the flux around each frame (blockwise). */
function localStats(flux: Float32Array, span: number): { med: Float32Array; mad: Float32Array } {
  const med = new Float32Array(flux.length);
  const mad = new Float32Array(flux.length);
  const step = 16;
  for (let c = 0; c < flux.length; c += step) {
    const from = Math.max(0, c - span);
    const to = Math.min(flux.length, c + span + step);
    const part = Array.from(flux.subarray(from, to)).sort((a, b) => a - b);
    const m = part[Math.floor(part.length / 2)] ?? 0;
    const dev = part.map((v) => Math.abs(v - m)).sort((a, b) => a - b);
    const d = dev[Math.floor(dev.length / 2)] ?? 0;
    for (let k = c; k < Math.min(flux.length, c + step); k++) {
      med[k] = m;
      mad[k] = d;
    }
  }
  return { med, mad };
}

/**
 * `edges`: seconds where sound begins after nothing (a clip start). The jump from nothing to
 * sound is not a note unless the sound there has an attack (it decays after its first 30 ms).
 */
export function detectOnsets(
  x: Float32Array,
  rate: number,
  nov: Novelty,
  isSilent: (t: number) => boolean,
  edges: number[] = [],
): Onset[] {
  const { flux, hop, t0 } = nov;
  if (flux.length < 3) return [];
  const { med, mad } = localStats(flux, Math.round(0.5 / hop));
  const sorted = Array.from(flux).sort((a, b) => a - b);
  const p99 = sorted[Math.floor(0.99 * (sorted.length - 1))] ?? 0;
  const floor = 0.04 * p99 + 1e-3;
  const picks: { j: number; f: number }[] = [];
  const reach = 3;
  const env = fineEnvelope(x, rate);
  for (let j = 1; j < flux.length - 1; j++) {
    const f = flux[j]!;
    // Over the local median by a factor AND by many deviations: plain noise has a flux that
    // wanders, never one that jumps.
    if (f <= Math.max(OVER_MEDIAN * med[j]!, med[j]! + DEVIATIONS * 1.4826 * mad[j]!) + floor) {
      continue;
    }
    let isMax = true;
    for (let k = Math.max(0, j - reach); k <= Math.min(flux.length - 1, j + reach); k++) {
      if (k !== j && (flux[k]! > f || (flux[k]! === f && k < j))) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;
    const t = t0 + j * hop;
    if (isSilent(t) && isSilent(t + 0.02)) continue;
    const edge = edges.find((e) => t >= e - 0.01 && t < e + 0.06);
    if (edge !== undefined && !hasAttack(env, rate, edge)) continue;
    picks.push({ j, f });
  }
  if (picks.length === 0) return [];
  // A weak peak right after a strong one is the strong note's own wobble, not a new note.
  const masked = picks.filter((p) => {
    for (const q of picks) {
      if (q === p || Math.abs(q.j - p.j) * hop > 0.1) continue;
      if (q.f > p.f / MASK) return false;
    }
    return true;
  });
  const strong = masked.map((p) => p.f).sort((a, b) => a - b);
  const ref = strong[Math.floor(0.9 * (strong.length - 1))]!;
  const out: Onset[] = [];
  for (const p of masked) {
    const t = refine(env, rate, t0 + p.j * hop);
    const s = Math.min(1, p.f / ref);
    if (out.length > 0 && t - out[out.length - 1]!.t < 0.04) {
      // Two picks on one attack: keep the stronger.
      if (s > out[out.length - 1]!.strength) out[out.length - 1] = { t, strength: s };
      continue;
    }
    out.push({ t, strength: s });
  }
  return out;
}

/** The first 40 ms after `t` are clearly louder than what follows (a struck note decays). */
function hasAttack(env: Float32Array, rate: number, t: number): boolean {
  const mean = (a: number, b: number) => {
    let s = 0;
    let n = 0;
    for (let i = Math.round(a * rate); i < Math.min(env.length, Math.round(b * rate)); i++) {
      s += env[i]!;
      n++;
    }
    return n > 0 ? s / n : 0;
  };
  return mean(t, t + 0.04) >= 1.3 * mean(t + 0.08, t + 0.3);
}

/** Mean square over 1 ms, centred, one value per sample. */
export function fineEnvelope(x: Float32Array, rate: number): Float32Array {
  const w = Math.max(1, Math.round(rate / 1000));
  const half = Math.floor(w / 2);
  const env = new Float32Array(x.length);
  let sum = 0;
  for (let i = 0; i < x.length + half; i++) {
    if (i < x.length) sum += x[i]! * x[i]!;
    if (i - w >= 0) sum -= x[i - w]! * x[i - w]!;
    const c = i - half;
    if (c >= 0 && c < x.length) env[c] = Math.max(0, sum) / w;
  }
  return env;
}

/**
 * The attack near a flux peak at `tc`: the steepest rise of the energy within ±25 ms, then the
 * first time the energy passes the dB midpoint between the valley before it and the peak after.
 */
export function refine(env: Float32Array, rate: number, tc: number): number {
  const at = (s: number) => Math.round(s * rate);
  const lag = Math.max(1, at(0.002));
  const from = Math.max(0, at(tc - 0.025));
  const to = Math.min(env.length, at(tc + 0.025));
  if (to - from < 4) return Math.max(0, tc);
  let steep = from;
  let best = -Infinity;
  for (let i = from; i < to; i++) {
    // Before the first sample there is silence.
    const before = i - lag >= 0 ? env[i - lag]! : 0;
    const v = Math.log(env[i]! + 1e-12) - Math.log(before + 1e-12);
    if (v > best) {
      best = v;
      steep = i;
    }
  }
  const vFrom = Math.max(0, steep - at(0.006));
  let valley = env[steep]!;
  let valleyAt = steep;
  for (let i = steep; i >= vFrom; i--) {
    if (env[i]! < valley) {
      valley = env[i]!;
      valleyAt = i;
    }
  }
  let peak = 0;
  let peakAt = steep;
  for (let i = steep; i < Math.min(env.length, steep + at(0.012)); i++) {
    if (env[i]! > peak) {
      peak = env[i]!;
      peakAt = i;
    }
  }
  if (peak <= 0) return Math.max(0, tc);
  const mid = Math.sqrt(Math.max(valley, peak * 1e-4) * peak);
  for (let i = valleyAt; i <= peakAt; i++) if (env[i]! >= mid) return i / rate;
  return steep / rate;
}
