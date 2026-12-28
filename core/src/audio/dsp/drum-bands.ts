// The picture of the sound that drum-net.ts reads: 84 bands a semitone wide from 20 Hz to 20 kHz,
// 100 times a second. The numbers are those the network was taught with; another window, hop or
// filter would make it hear worse without any error.
import { BANDS } from './drum-net.ts';
import { RealFFT } from './fft.ts';

/** Samples a second of the music it is given. */
export const DRUM_RATE = 44100;
/** Frames a second of the curves. */
export const FRAMES_PER_SECOND = 100;
export const HOP = DRUM_RATE / FRAMES_PER_SECOND;
const SIZE = 2048;
const LOWEST_HZ = 20;
const HIGHEST_HZ = 20000;

interface Band {
  from: number;
  weights: number[];
}

/** Triangles between neighbouring semitones, on whole bins of the spectrum, each adding up to 1. */
function triangles(): Band[] {
  const bins: number[] = [];
  for (let k = 0, hz = LOWEST_HZ; hz <= HIGHEST_HZ * (1 + 1e-12); k++, hz *= 2 ** (1 / 12)) {
    // The lowest semitones lie closer than two bins: one band for each bin there.
    const bin = Math.min(SIZE / 2 - 1, nearest((hz * SIZE) / DRUM_RATE));
    if (bin > (bins.at(-1) ?? -1)) bins.push(bin);
  }
  return bins.slice(0, -2).map((left, i) => {
    const middle = bins[i + 1]!;
    const right = bins[i + 2]!;
    const weights: number[] = [];
    for (let b = left; b < right; b++)
      weights.push(b < middle ? (b - left) / (middle - left) : (right - b) / (right - middle));
    const sum = weights.reduce((a, w) => a + w, 0);
    return { from: left, weights: weights.map((w) => w / sum) };
  });
}

/** Rounded, and down from exactly between two. */
const nearest = (v: number) => Math.ceil(v - 0.5);

const bands = triangles();
if (bands.length !== BANDS) throw new Error(`${bands.length} bands, the network reads ${BANDS}`);

export const framesOf = (samples: number) => 1 + Math.floor(samples / HOP);

/**
 * `frames` rows of 84 bands, `x` in one channel at DRUM_RATE and `gain` times as loud; frame n is
 * centred on n × HOP.
 */
export function drumBands(x: Float32Array, frames = framesOf(x.length), gain = 1): Float32Array {
  const fft = new RealFFT(SIZE);
  const window = Float32Array.from(
    { length: SIZE },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1)),
  );
  const spectrum = new Float32Array(SIZE / 2 + 1);
  const out = new Float32Array(frames * BANDS);
  for (let t = 0; t < frames; t++) {
    fft.magnitude(x, t * HOP - SIZE / 2, window, spectrum);
    for (const [b, { from, weights }] of bands.entries()) {
      let sum = 0;
      for (const [k, w] of weights.entries()) sum += w * spectrum[from + k]!;
      out[t * BANDS + b] = Math.log10(1 + gain * sum);
    }
  }
  return out;
}
