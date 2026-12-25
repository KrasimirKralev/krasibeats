// The lowest strong pitch of a frame (what a bass would play) and the other pitches in it, from
// spectral peaks and harmonic sums. Built against two traps distortion puts into a guitar sound:
// the octave (a weak fundamental under a loud second harmonic) and the fifth of a power chord.
// A candidate is accepted as the root only when it is strong AND explains peaks that no candidate
// at twice or three times its frequency explains (so a pure subharmonic is never the root).
import { RealFFT, hann } from './fft.ts';

/** B1 is 61.7 Hz; the search goes a little lower for a flat tuning. */
export const MIN_F0 = 56;
export const MAX_F0 = 1000;
const MAX_FREQ = 4000;
const WINDOW = 2048;
const FFT_SIZE = 8192;
/** Peaks weaker than this (relative to the frame's strongest) are ignored: Hann sidelobes. */
const PEAK_FLOOR = 10 ** (-30 / 20);
/** A candidate this close to the strongest harmonic sum counts as strong. */
const STRONG = 0.55;
/** 15 cents. */
const SAME_RATIO = 2 ** (15 / 1200);

export interface Peak {
  f: number;
  a: number;
}

export interface FramePitch {
  /** Seconds (frame centre). */
  t: number;
  /** Refined frequency of the root, Hz; null when the frame holds no clear pitch. */
  root: number | null;
  /** Harmonic-sum strength of the root, relative units. */
  salience: number;
  /** Every pitch found in the frame (the root first), with its strength. */
  pitches: { f: number; salience: number }[];
}

export interface PitchTrack {
  frames: FramePitch[];
  hop: number;
}

export function findPeaks(mag: Float32Array, rate: number, fftSize = FFT_SIZE): Peak[] {
  const binHz = rate / fftSize;
  const lo = Math.max(2, Math.floor(45 / binHz));
  const hi = Math.min(mag.length - 2, Math.ceil(MAX_FREQ / binHz));
  let max = 0;
  for (let k = lo; k <= hi; k++) max = Math.max(max, mag[k]!);
  if (max <= 0) return [];
  const peaks: Peak[] = [];
  for (let k = lo; k <= hi; k++) {
    const v = mag[k]!;
    if (v < max * PEAK_FLOOR) continue;
    if (!(v > mag[k - 1]! && v >= mag[k + 1]! && v > mag[k - 2]! && v >= mag[k + 2]!)) continue;
    // Parabolic interpolation on the log magnitude.
    const a = Math.log(mag[k - 1]! + 1e-12);
    const b = Math.log(v + 1e-12);
    const c = Math.log(mag[k + 1]! + 1e-12);
    const den = a - 2 * b + c;
    const d = den !== 0 ? (0.5 * (a - c)) / den : 0;
    peaks.push({ f: (k + d) * binHz, a: Math.exp(b - 0.25 * (a - c) * d) / max });
  }
  // A local noise check: a peak must stand 9 dB over the median of its ±100 Hz neighbourhood.
  const span = Math.round(100 / binHz);
  const around = new Float32Array(span + 2);
  return peaks.filter((p) => {
    const k = Math.round(p.f / binHz);
    let n = 0;
    for (let i = Math.max(0, k - span); i <= Math.min(mag.length - 1, k + span); i += 2) {
      around[n++] = mag[i]! / max;
    }
    const part = around.subarray(0, n).sort();
    return p.a >= 2.8 * part[Math.floor(n / 2)]!;
  });
}

interface Scored {
  f0: number;
  s: number;
  /** Peak indexes matched, by harmonic number. */
  matched: Map<number, number>;
}

/** Index of the strongest peak within tolerance of `target`, or -1. */
function nearest(peaks: Peak[], target: number, used: Set<number>): number {
  const tol = Math.max(4, target * 0.012);
  let lo = 0;
  let hi = peaks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (peaks[mid]!.f < target - tol) lo = mid + 1;
    else hi = mid;
  }
  let best = -1;
  for (let i = lo; i < peaks.length && peaks[i]!.f <= target + tol; i++) {
    if (used.has(i)) continue;
    if (best < 0 || peaks[i]!.a > peaks[best]!.a) best = i;
  }
  return best;
}

function score(peaks: Peak[], f0: number, used: Set<number>): Scored {
  const H = Math.min(12, Math.floor(MAX_FREQ / f0));
  const matched = new Map<number, number>();
  let s = 0;
  for (let h = 1; h <= H; h++) {
    const i = nearest(peaks, h * f0, used);
    if (i < 0) continue;
    matched.set(h, i);
    s += Math.sqrt(peaks[i]!.a) / h ** 0.5;
  }
  return { f0, s, matched };
}

/** Least-squares f0 over the matched harmonics, weighted by their strength. */
function refineF0(peaks: Peak[], c: Scored): number {
  let num = 0;
  let den = 0;
  for (const [h, i] of c.matched) {
    if (h > 8) continue;
    const p = peaks[i]!;
    num += p.a * p.f * h;
    den += p.a * h * h;
  }
  return den > 0 ? num / den : c.f0;
}

function candidates(peaks: Peak[], used: Set<number>): number[] {
  const strongest = peaks
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => !used.has(i))
    .sort((a, b) => b.p.a - a.p.a)
    .slice(0, 20);
  const all: number[] = [];
  for (const { p } of strongest) {
    for (let h = 1; h <= 8; h++) {
      const f0 = p.f / h;
      if (f0 >= MIN_F0 && f0 <= MAX_F0) all.push(f0);
    }
  }
  all.sort((a, b) => a - b);
  // Candidates closer than 15 cents are one.
  const out: number[] = [];
  for (const f0 of all) {
    if (out.length === 0 || f0 / out[out.length - 1]! > SAME_RATIO) out.push(f0);
  }
  return out;
}

/**
 * The smaller of two shares: of the candidate's sum not explained by the candidate an octave up,
 * and not explained by the one a twelfth up. A pure subharmonic (half or a third of a real note)
 * has one of them near zero. Each is judged alone: a power chord's root has its 3rd harmonic on
 * the fifth's octave, so the union of both would wrongly call the root a subharmonic.
 */
function ownShare(peaks: Peak[], c: Scored, used: Set<number>): number {
  if (c.s <= 0) return 0;
  let least = 1;
  for (const m of [2, 3]) {
    const theirs = new Set(score(peaks, c.f0 * m, used).matched.values());
    let own = 0;
    for (const [h, i] of c.matched) {
      if (!theirs.has(i)) own += Math.sqrt(peaks[i]!.a) / h ** 0.5;
    }
    least = Math.min(least, own / c.s);
  }
  return least;
}

/** The root and the other pitches of one frame's peaks. */
export function framePitches(peaks: Peak[]): {
  root: number | null;
  salience: number;
  pitches: { f: number; salience: number }[];
} {
  const empty = { root: null, salience: 0, pitches: [] };
  if (peaks.length < 2) return empty;
  const used = new Set<number>();
  const scored = candidates(peaks, used).map((f0) => score(peaks, f0, used));
  if (scored.length === 0) return empty;
  const sMax = Math.max(...scored.map((c) => c.s));
  let root: Scored | null = null;
  for (const c of scored) {
    if (c.s < STRONG * sMax) continue;
    // Three harmonics at least: random noise peaks rarely line up three times.
    if (c.matched.size < 3) continue;
    const low = c.matched.has(1) || (c.matched.has(2) && c.matched.has(3));
    if (!low) continue;
    if (ownShare(peaks, c, used) < 0.2) continue;
    root = c;
    break;
  }
  if (!root) return empty;
  const pitches = [{ f: refineF0(peaks, root), salience: root.s }];
  for (const i of root.matched.values()) used.add(i);
  // Up to three more pitches, each from what the ones before did not explain.
  for (let n = 0; n < 3; n++) {
    const rest = candidates(peaks, used).map((f0) => score(peaks, f0, used));
    const best = rest
      .filter((c) => c.matched.size >= 2 && c.matched.has(1))
      .sort((a, b) => b.s - a.s)[0];
    if (!best || best.s < 0.35 * sMax) break;
    pitches.push({ f: refineF0(peaks, best), salience: best.s });
    for (const i of best.matched.values()) used.add(i);
  }
  return { root: pitches[0]!.f, salience: root.s, pitches };
}

/** Pitch frames every `hopSeconds` where `isSilent` says something plays. */
export function trackPitch(
  x: Float32Array,
  rate: number,
  hopSeconds: number,
  isSilent: (t: number) => boolean,
): PitchTrack {
  const fft = new RealFFT(FFT_SIZE);
  const win = hann(WINDOW);
  const mag = new Float32Array(FFT_SIZE / 2 + 1);
  const hop = Math.round(hopSeconds * rate);
  const frames: FramePitch[] = [];
  for (let start = -WINDOW / 2; start + WINDOW / 2 < x.length; start += hop) {
    const t = (start + WINDOW / 2) / rate;
    if (isSilent(t)) {
      frames.push({ t, root: null, salience: 0, pitches: [] });
      continue;
    }
    fft.magnitude(x, start, win, mag);
    const r = framePitches(findPeaks(mag, rate));
    frames.push({ t, ...r });
  }
  return { frames, hop: hop / rate };
}
