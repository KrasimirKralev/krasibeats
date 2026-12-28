// How loud a record is in four ranges, 200 times a second. The reader (drum-net.ts) says when a
// drum was hit; these say how hard, and how long a cymbal rang (drum-kinds.ts).
import { DRUM_RATE } from './drum-bands.ts';
import { RealFFT } from './fft.ts';

export const LEVELS_PER_SECOND = 200;
/** Kick drum, bodies of snare and toms, snare wires and sticks, hats and cymbals (Hz). */
export const RANGES = [
  [35, 120],
  [120, 400],
  [2500, 6000],
  [7000, 16000],
] as const;

const SIZE = 1024;
const HOP = DRUM_RATE / LEVELS_PER_SECOND;

export const levelFrames = (samples: number) => 1 + Math.floor(samples / HOP);

/** `[frame * RANGES.length + range]`, as power; frame n is centred on n / LEVELS_PER_SECOND s. */
export function drumLevels(x: Float32Array, frames = levelFrames(x.length)): Float32Array {
  const fft = new RealFFT(SIZE);
  const window = Float32Array.from(
    { length: SIZE },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE),
  );
  const bins = RANGES.map(([low, high]) => [
    Math.ceil((low * SIZE) / DRUM_RATE),
    Math.ceil((high * SIZE) / DRUM_RATE),
  ]);
  const spectrum = new Float32Array(SIZE / 2 + 1);
  const out = new Float32Array(frames * RANGES.length);
  for (let t = 0; t < frames; t++) {
    fft.magnitude(x, Math.round(t * HOP) - SIZE / 2, window, spectrum);
    for (const [r, [from, to]] of bins.entries()) {
      let sum = 1e-9;
      for (let b = from!; b < to!; b++) sum += spectrum[b]! * spectrum[b]!;
      out[t * RANGES.length + r] = sum;
    }
  }
  return out;
}
