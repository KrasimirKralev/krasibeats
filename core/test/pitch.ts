// A pitch check for synthesised notes (YIN: de Cheveigné & Kawahara 2002): the period where the
// signal best repeats, to a fraction of a sample. Tests use it as their own ear for pitch.

/** Fundamental in Hz of `x[from .. from+length)`, searching 20..1200 Hz; null when nothing repeats. */
export function yinPitch(
  x: Float32Array,
  sampleRate: number,
  from: number,
  length: number,
  threshold = 0.1,
): number | null {
  const minLag = Math.floor(sampleRate / 1200);
  const maxLag = Math.ceil(sampleRate / 20);
  const window = Math.min(length - maxLag, Math.max(2 * maxLag, length >> 1));
  if (window <= 0 || from + window + maxLag > x.length) return null;
  const d = new Float64Array(maxLag + 2);
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let i = from; i < from + window; i++) {
      const diff = x[i]! - x[i + lag]!;
      sum += diff * diff;
    }
    d[lag] = sum;
  }
  // Cumulative mean normalised difference.
  const cmnd = new Float64Array(maxLag + 2);
  cmnd[0] = 1;
  let running = 0;
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    running += d[lag]!;
    cmnd[lag] = running > 0 ? (d[lag]! * lag) / running : 1;
  }
  let lag = -1;
  for (let t = minLag; t <= maxLag; t++) {
    if (cmnd[t]! < threshold) {
      while (t + 1 <= maxLag && cmnd[t + 1]! < cmnd[t]!) t++;
      lag = t;
      break;
    }
  }
  if (lag < 0) return null;
  // Parabola through the raw difference around the dip: the period to a fraction of a sample.
  const a = d[lag - 1]!;
  const b = d[lag]!;
  const c = d[lag + 1]!;
  const denom = a - 2 * b + c;
  const shift = denom > 0 ? (0.5 * (a - c)) / denom : 0;
  return sampleRate / (lag + shift);
}

export const midiHz = (midi: number, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);
export const cents = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);
