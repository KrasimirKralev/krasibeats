// Pulse: how onsets fold onto a grid (vector strength), the tempo the onsets themselves suggest,
// and beat tracking that follows the playing (dynamic programming over an onset envelope, after
// Ellis 2007). Looseness alone never makes playing "free": that needs a clear pulse at another
// tempo (measured: good takes fit the eighth grid at only R 0.5-0.75).

import type { ListenGrid } from '../listen-types.ts';

/** Off-grid by more than this reads "shifted" (a tight player sits within ±10 ms). */
const SHIFTED_MS = 15;
/**
 * Significance, in multiples of 1/sqrt(n) (random onsets give R near 1/sqrt(n)). The song tempo is
 * one guess, so chance has one try (2.2: under 2% false alarms); a pulse found by searching many
 * tempos has had hundreds of tries and must stand out further (3).
 */
const SONG_K = 2.2;
const OWN_K = 3;
/**
 * Another tempo, not a drift: its beats part from the song grid by a quarter beat or more over the
 * stretch, and it explains the onsets clearly better than the song tempo does.
 */
const DRIFT_BEATS = 0.25;
const BETTER_FIT = 0.15;
/** A heard tempo that stays within an eighth of a beat of the song grid is the song tempo. */
const SAME_TEMPO_BEATS = 0.125;

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

export interface TimedOnset {
  /** Seconds (on whatever clock the caller uses). */
  t: number;
  strength: number;
}

export interface Fold {
  /** 0..1 vector strength. */
  r: number;
  /** Mean place of the onsets in the period, seconds in (-period/2, period/2]. */
  offset: number;
  /** Effective number of onsets (weights taken into account). */
  n: number;
}

export function fold(onsets: TimedOnset[], period: number, origin = 0): Fold {
  let sw = 0;
  let sw2 = 0;
  let c = 0;
  let s = 0;
  for (const o of onsets) {
    const w = o.strength * o.strength;
    const a = (2 * Math.PI * (o.t - origin)) / period;
    c += w * Math.cos(a);
    s += w * Math.sin(a);
    sw += w;
    sw2 += w * w;
  }
  if (sw <= 0) return { r: 0, offset: 0, n: 0 };
  const r = Math.hypot(c, s) / sw;
  return { r, offset: (Math.atan2(s, c) / (2 * Math.PI)) * period, n: (sw * sw) / sw2 };
}

/** Clearly above what the same number of random onsets would give (≈ 1/√n): k of those. */
export function significant(f: Fold, k: number): boolean {
  return f.n >= 6 && f.r >= Math.max(0.35, k / Math.sqrt(f.n));
}

/**
 * Median distance of the onsets from the grid moved by `offset`, for those within a quarter period
 * of it: the circular mean is pulled by stray onsets, the median is not.
 */
export function medianOffset(
  onsets: TimedOnset[],
  period: number,
  offset: number,
  origin = 0,
): number {
  const d: number[] = [];
  for (const o of onsets) {
    const rel = o.t - origin - offset;
    const k = Math.round(rel / period);
    const dev = rel - k * period;
    if (Math.abs(dev) <= period / 4) d.push(dev);
  }
  if (d.length === 0) return offset;
  d.sort((a, b) => a - b);
  return offset + d[Math.floor(d.length / 2)]!;
}

/** The better of the eighth and sixteenth folds of `tempo` (onsets on eighths fit both). */
export function gridFold(
  onsets: TimedOnset[],
  tempo: number,
  origin = 0,
): Fold & { period: number } {
  const eighth = 30 / tempo;
  const f8 = fold(onsets, eighth, origin);
  const f16 = fold(onsets, eighth / 2, origin);
  return f16.r > f8.r + 0.05 ? { ...f16, period: eighth / 2 } : { ...f8, period: eighth };
}

const ENV_RATE = 100;

/** Onsets as a smoothed impulse envelope (10 ms frames) over [from, to). */
export function onsetEnvelope(onsets: TimedOnset[], from: number, to: number): Float32Array {
  const n = Math.max(1, Math.ceil((to - from) * ENV_RATE));
  const env = new Float32Array(n);
  const sigma = 2; // frames: 20 ms
  for (const o of onsets) {
    const c = (o.t - from) * ENV_RATE;
    for (
      let k = Math.max(0, Math.floor(c - 3 * sigma));
      k <= Math.min(n - 1, Math.ceil(c + 3 * sigma));
      k++
    ) {
      env[k] = env[k]! + o.strength * Math.exp(-((k - c) ** 2) / (2 * sigma * sigma));
    }
  }
  return env;
}

/**
 * The tempo the onsets suggest, in bpm at the metrical level nearest the song's tempo (×2 and ÷2
 * only), refined to 0.05 bpm by the fold; null when no pulse stands out from chance.
 */
export function ownTempo(
  onsets: TimedOnset[],
  from: number,
  to: number,
  songTempo: number,
): { tempo: number; fold: Fold } | null {
  if (onsets.length < 6 || to - from < 2) return null;
  const env = onsetEnvelope(onsets, from, to);
  const n = env.length;
  let mean = 0;
  for (const v of env) mean += v;
  mean /= n;
  const lagOf = (bpm: number) => (60 / bpm) * ENV_RATE;
  const acf = (lag: number) => {
    const l0 = Math.floor(lag);
    const fr = lag - l0;
    let a = 0;
    let b = 0;
    for (let i = 0; i + l0 + 1 < n; i++) {
      const x = env[i]! - mean;
      a += x * (env[i + l0]! - mean);
      b += x * (env[i + l0 + 1]! - mean);
    }
    return (a * (1 - fr) + b * fr) / n;
  };
  // Coarse: comb of the autocorrelation at the beat lag and its multiples, 50-240 bpm.
  const coarse: { bpm: number; v: number }[] = [];
  for (let bpm = 50; bpm <= 240; bpm += 1) {
    const lag = lagOf(bpm);
    if (2 * lag >= n) continue;
    let v = 0;
    for (let k = 1; k <= 4; k++) if (k * lag < n - 1) v += acf(k * lag) / k;
    coarse.push({ bpm, v });
  }
  const peaks = coarse
    .filter(
      (c, i) =>
        i > 0 &&
        i < coarse.length - 1 &&
        c.v > coarse[i - 1]!.v &&
        c.v >= coarse[i + 1]!.v &&
        c.v > 0,
    )
    .sort((a, b) => b.v - a.v)
    .slice(0, 4);
  let best: { tempo: number; fold: Fold } | null = null;
  for (const p of peaks) {
    for (let bpm = p.bpm * 0.97; bpm <= p.bpm * 1.03; bpm += 0.05) {
      const f = gridFold(onsets, bpm);
      if (!best || f.r > best.fold.r) best = { tempo: bpm, fold: f };
    }
  }
  if (!best || !significant(best.fold, OWN_K)) return null;
  // Metrical level nearest the song's tempo.
  let tempo = best.tempo;
  for (const m of [0.5, 2]) {
    const t = best.tempo * m;
    if (Math.abs(Math.log2(t / songTempo)) < Math.abs(Math.log2(tempo / songTempo))) tempo = t;
  }
  return { tempo: Math.round(tempo * 100) / 100, fold: best.fold };
}

/**
 * Beat times (seconds) over [from, to) at about `period`, following the onsets: each beat sits on
 * the envelope where it can, the spacing stays near the period where it cannot.
 */
export function trackBeats(
  onsets: TimedOnset[],
  from: number,
  to: number,
  period: number,
): number[] {
  const env = onsetEnvelope(onsets, from, to);
  const n = env.length;
  const tau = period * ENV_RATE;
  if (n < tau * 2) return [];
  let max = 0;
  for (const v of env) max = Math.max(max, v);
  const o = Float32Array.from(env, (v) => (max > 0 ? v / max : 0));
  const alpha = 30;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    const lo = Math.max(0, Math.floor(t - 1.5 * tau));
    const hi = Math.floor(t - 0.66 * tau);
    for (let p = lo; p <= hi; p++) {
      const pen = Math.log((t - p) / tau);
      const v = score[p]! - alpha * pen * pen;
      if (arg < 0 || v > best) {
        best = v;
        arg = p;
      }
    }
    score[t] = o[t]! + (arg >= 0 ? Math.max(0, best) : 0);
    back[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // End on the best score within the last period.
  let end = n - 1;
  for (let t = Math.max(0, Math.floor(n - tau)); t < n; t++) if (score[t]! > score[end]!) end = t;
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]!) {
    beats.push(from + t / ENV_RATE);
    if (back[t]! < 0) break;
  }
  beats.reverse();
  // Snap each beat to an onset within 25 ms (the envelope frames are 10 ms).
  return beats.map((b) => {
    let near = b;
    let d = 0.025;
    for (const x of onsets) {
      if (Math.abs(x.t - b) < d) {
        d = Math.abs(x.t - b);
        near = x.t;
      }
    }
    return near;
  });
}

/**
 * The grid verdict of one stretch (onsets and bounds in song seconds, the grid starting at song
 * time 0) and the beats parts should follow there.
 */
export function judgeGrid(
  onsets: TimedOnset[],
  fromSec: number,
  toSec: number,
  tempo: number,
): { grid: ListenGrid; beatsSec: number[] } {
  const spb = 60 / tempo;
  const gf = gridFold(onsets, tempo);
  const own = ownTempo(onsets, fromSec, toSec, tempo);
  const free = (heard: number | null, beatsSec: number[]) => ({
    grid: { heardTempo: heard, offsetMs: 0, fit: r2(gf.r), verdict: 'free' as const },
    beatsSec,
  });
  // How far the heard pulse parts from the song grid over the stretch, in beats.
  const drift = own ? (Math.abs(own.tempo - tempo) / tempo) * ((toSec - fromSec) / spb) : 0;
  const songFits = significant(gf, SONG_K);
  if (own && drift >= DRIFT_BEATS && (!songFits || own.fold.r >= gf.r + BETTER_FIT)) {
    return free(r1(own.tempo), trackBeats(onsets, fromSec, toSec, 60 / own.tempo));
  }
  if (songFits) {
    const offset = medianOffset(onsets, gf.period, gf.offset);
    const ms = offset * 1000;
    const shifted = Math.abs(ms) > SHIFTED_MS;
    const beatsSec: number[] = [];
    const first = Math.ceil(fromSec / spb - 1e-9);
    for (let k = first; k * spb < toSec - 1e-9; k++) {
      beatsSec.push(k * spb + (shifted ? offset : 0));
    }
    return {
      grid: {
        heardTempo: r1(own && drift <= SAME_TEMPO_BEATS ? own.tempo : tempo),
        offsetMs: r1(ms),
        fit: r2(gf.r),
        verdict: shifted ? 'shifted' : 'on-grid',
      },
      beatsSec,
    };
  }
  // A pulse near the song tempo whose place against the grid wanders: parts follow the playing.
  if (own) return free(r1(own.tempo), trackBeats(onsets, fromSec, toSec, 60 / own.tempo));
  return free(null, []);
}
