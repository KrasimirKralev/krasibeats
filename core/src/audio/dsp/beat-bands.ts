// The picture of the sound that beat-net.ts reads: 128 bands on the mel scale from 30 Hz to 11 kHz,
// HINTS_A_SECOND times a second. The network was taught with sound at 22.05 kHz; here twice as many samples are
// taken at 44.1 kHz, which gives the same bins without making another copy of the record.
import { HINTS_A_SECOND } from '../../music/beat-hints.ts';
import { MELS } from './beat-net.ts';
import { DRUM_RATE } from './drum-bands.ts';
import { RealFFT } from './fft.ts';

const HOP = DRUM_RATE / HINTS_A_SECOND;
const SIZE = 2048;
const [LOWEST_HZ, HIGHEST_HZ] = [30, 11000];
/** Spectra were divided by the root of their 1024 samples; here each is twice as large. */
const LOUDNESS = 1 / (2 * Math.sqrt(SIZE / 2));

/** The mel scale as Slaney drew it: straight up to 1000 Hz, then in equal steps of pitch. */
const [STEP_HZ, BEND_HZ, OCTAVES] = [200 / 3, 1000, Math.log(6.4) / 27];
const BEND = BEND_HZ / STEP_HZ;
const melOf = (hz: number) =>
  hz < BEND_HZ ? hz / STEP_HZ : BEND + Math.log(hz / BEND_HZ) / OCTAVES;
const hzOf = (mel: number) =>
  mel < BEND ? mel * STEP_HZ : BEND_HZ * Math.exp((mel - BEND) * OCTAVES);

interface Band {
  from: number;
  weights: number[];
}

function triangles(): Band[] {
  const [low, high] = [melOf(LOWEST_HZ), melOf(HIGHEST_HZ)];
  const corners = Array.from({ length: MELS + 2 }, (_, i) =>
    hzOf(low + ((high - low) * i) / (MELS + 1)),
  );
  return corners.slice(0, MELS).map((left, i) => {
    const [middle, right] = [corners[i + 1]!, corners[i + 2]!];
    const weights: number[] = [];
    const from = Math.ceil((left * SIZE) / DRUM_RATE);
    for (let bin = from; (bin * DRUM_RATE) / SIZE < right; bin++) {
      const hz = (bin * DRUM_RATE) / SIZE;
      weights.push(Math.min((hz - left) / (middle - left), (right - hz) / (right - middle)));
    }
    return { from, weights };
  });
}

const bands = triangles();

/** `frames` rows of 128 bands of `x`, in one channel at DRUM_RATE; frame n is centred on n × HOP. */
export function beatBands(x: Float32Array, frames: number): Float32Array {
  const fft = new RealFFT(SIZE);
  const window = Float32Array.from(
    { length: SIZE },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE),
  );
  const spectrum = new Float32Array(SIZE / 2 + 1);
  const out = new Float32Array(frames * MELS);
  for (let t = 0; t < frames; t++) {
    fft.magnitude(x, t * HOP - SIZE / 2, window, spectrum);
    for (const [b, { from, weights }] of bands.entries()) {
      let sum = 0;
      for (const [k, w] of weights.entries()) sum += w * spectrum[from + k]!;
      out[t * MELS + b] = Math.log1p(1000 * LOUDNESS * sum);
    }
  }
  return out;
}
