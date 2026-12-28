// From the five curves of the drum reader (drum-net.ts) to single hits: where a curve has a peak
// that stands out of its surroundings, there is a hit. Pure.
import { FRAMES_PER_SECOND } from './drum-bands.ts';
import { HEARD } from './drum-net.ts';

export interface DrumPeak {
  /** Seconds, finer than the frames of the curves. */
  time: number;
  /** Index into HEARD. */
  curve: number;
  /** Height of the peak, 0 to 1: how sure the reader is. */
  height: number;
}

/** How far a peak has to stand out, and how high it has to be, one number per curve (MDB Drums). */
export const STANDS_OUT: readonly number[] = [0.1, 0.08, 0.16, 0.16, 0.1];
export const AT_LEAST: readonly number[] = [0.35, 0.12, 0.5, 0.3, 0.45];
/**
 * A kick and a snare at once sound like a tom to the network. Of the toms that came together with one of
 * them and were less sure than this, 87 of 93 were none (MDB Drums).
 */
const TOM_WITH_ANOTHER = 0.7;
/** What sounds together, in seconds. */
const AT_ONCE = 0.025;
/** The curves are this much ahead of the sound (median on MDB Drums), in seconds. */
export const AHEAD = 0.008;
/** The surroundings: 100 ms before and 10 ms after. */
const BEFORE = 10;
const AFTER = 1;
/** Two peaks of one curve within this many frames are one hit. */
const TOGETHER = 2;

/** `curves` holds HEARD.length values per frame. The hits come in the order of time. */
export function drumPeaks(curves: Float32Array, stands = STANDS_OUT, least = AT_LEAST): DrumPeak[] {
  const width = HEARD.length;
  const frames = Math.floor(curves.length / width);
  const out: DrumPeak[] = [];
  for (let c = 0; c < width; c++) {
    const at = (f: number) => (f < 0 || f >= frames ? 0 : curves[f * width + c]!);
    let last = -Infinity;
    let sum = 0;
    // The window of the mean is f-BEFORE to f+AFTER.
    for (let f = 0; f < AFTER; f++) sum += at(f);
    for (let f = 0; f < frames; f++) {
      sum += at(f + AFTER) - at(f - BEFORE - 1);
      const v = at(f);
      const from = Math.max(0, f - BEFORE);
      const to = Math.min(frames - 1, f + AFTER);
      if (v < least[c]! || v < sum / (to - from + 1) + stands[c]!) continue;
      if (v < at(f - 1) || v < at(f - 2) || v < at(f + 1)) continue;
      if (f - last <= TOGETHER) continue;
      last = f;
      // A parabola through the peak and its neighbours says where between the frames it is.
      const [a, b] = [at(f - 1), at(f + 1)];
      const bend = a - 2 * v + b;
      const shift = bend < -1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - b)) / bend)) : 0;
      out.push({ time: (f + shift) / FRAMES_PER_SECOND + AHEAD, curve: c, height: v });
    }
  }
  return withoutFalseToms(out).sort((p, q) => p.time - q.time);
}

function withoutFalseToms(hits: DrumPeak[]): DrumPeak[] {
  const [kick, snare, tom] = (['kick', 'snare', 'tom'] as const).map((h) => HEARD.indexOf(h));
  const others = hits.filter((p) => p.curve === kick || p.curve === snare);
  const alone = (p: DrumPeak) => !others.some((o) => Math.abs(o.time - p.time) < AT_ONCE);
  return hits.filter((p) => p.curve !== tom || p.height >= TOM_WITH_ANOTHER || alone(p));
}
