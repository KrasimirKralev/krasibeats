// How low a tom sounds: the strongest line that its hit added to the record. Three lines of the kit
// are toms, and which of them a hit is can be told from nothing else (drum-net.ts hears "tom").
import type { DrumId } from '../../model/types.ts';
import { DRUM_RATE } from './drum-bands.ts';
import { hann, RealFFT } from './fft.ts';

const SIZE = 4096;
/** The spectrum after the hit starts this many samples late, past the stick. */
const AFTER = 400;
/** The one before ends this many samples early, so that nothing of the hit is in it. */
const BEFORE = 200;
/** Samples around a hit that `tomPitch` looks at. */
export const TOM_BEFORE = SIZE + BEFORE;
export const TOM_AFTER = SIZE + AFTER;

const LOWEST = 55;
const HIGHEST = 420;

/** Hz of the tom hit at sample `at` of `x`. */
export function tomPitch(x: Float32Array, at: number): number {
  const fft = new RealFFT(SIZE);
  const window = hann(SIZE);
  const [after, before] = [0, 1].map(() => new Float32Array(SIZE / 2 + 1)) as [
    Float32Array,
    Float32Array,
  ];
  fft.magnitude(x, at + AFTER, window, after);
  fft.magnitude(x, at - BEFORE - SIZE, window, before);
  let [most, bin] = [0, 0];
  for (let b = Math.ceil((LOWEST * SIZE) / DRUM_RATE); b < (HIGHEST * SIZE) / DRUM_RATE; b++) {
    const added = after[b]! ** 2 - before[b]! ** 2;
    if (added > most) [most, bin] = [added, b];
  }
  return (bin * DRUM_RATE) / SIZE;
}

/** The tom of the kit for a pitch; the borders lie between the toms of MDB Drums. */
export function tomAt(hz: number): DrumId {
  if (hz < 110) return 'tomFloor';
  return hz < 155 ? 'tomMid' : 'tomHigh';
}
