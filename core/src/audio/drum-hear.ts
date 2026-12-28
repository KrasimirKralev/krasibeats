// Hears one stretch of a record (drum-net.ts, drum-levels.ts), or listens to a piece of it for beats
// (beat-net.ts): the work of one thread of the drum reader (drum-worker.ts).
import { HINTS_A_SECOND } from '../music/beat-hints.ts';
import { beatBands } from './dsp/beat-bands.ts';
import { hearBeats } from './dsp/beat-net.ts';
import type { BeatNet } from './dsp/beat-net.ts';
import { DRUM_RATE, drumBands, FRAMES_PER_SECOND, framesOf, HOP } from './dsp/drum-bands.ts';
import { drumLevels, LEVELS_PER_SECOND, RANGES } from './dsp/drum-levels.ts';
import { hearDrums, HEARD } from './dsp/drum-net.ts';
import type { DrumNet } from './dsp/drum-net.ts';
import { readWavFrames, readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

/** Frames `from` to `to` (100 a second) of the record in `file`, a WAV at 44.1 kHz. */
export interface StretchJob {
  file: string;
  from: number;
  to: number;
  /** What brings the record to the loudness that the network knows (`gainOf`). */
  gain: number;
}

/** What the network has to hear around a stretch to say nearly the same as for the whole record. */
const AROUND = 600;
/** Frames of the levels for one of the curves. */
export const LEVELS_A_FRAME = LEVELS_PER_SECOND / FRAMES_PER_SECOND;

export interface Stretch {
  /** `[frame * HEARD.length + curve]`. */
  curves: Float32Array<ArrayBuffer>;
  /** `[frame * RANGES.length + range]`, LEVELS_PER_SECOND of them. */
  levels: Float32Array<ArrayBuffer>;
}

/** Some samples of the record, all channels in one. */
async function mono(file: string, info: WavInfo, from: number, count: number) {
  const channels = await readWavFrames(file, info, from, count);
  const x = channels[0]!;
  if (channels.length > 1) {
    for (let i = 0; i < x.length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i]!;
      x[i] = sum / channels.length;
    }
  }
  return x;
}

/**
 * The loudness at which the drum network hears best (dB, mean power of the samples), as most music
 * was mastered that it was taught with: on MDB Drums -14 to -10 were the same, -18 and -6 worse.
 */
const BEST_DB = -12;
/** A record is measured in blocks of 0.4 s, in no more of them than this. */
const BLOCK = 0.4 * DRUM_RATE;
const BLOCKS = 150;
/** Softer than this, ten times below the mean power, is a pause. */
const PAUSE = 0.1;

/**
 * What a record has to be multiplied with to be heard best. In a quiet one the network misses
 * drums: made four times softer, the songs of MDB Drums lost one in six hits.
 */
export async function gainOf(file: string): Promise<number> {
  const info = await readWavInfo(file);
  const all = Math.floor(info.frames / BLOCK);
  const count = Math.min(all, BLOCKS);
  const powers: number[] = [];
  for (let i = 0; i < count; i++) {
    const at = Math.floor(((i + 0.5) * all) / count);
    let sum = 0;
    for (const v of await mono(file, info, at * BLOCK, BLOCK)) sum += v * v;
    powers.push(sum / BLOCK);
  }
  const mean = (x: number[]) => x.reduce((a, v) => a + v, 0) / x.length;
  const power = mean(powers.filter((p) => p > PAUSE * mean(powers)));
  return power > 0 ? Math.sqrt(10 ** (BEST_DB / 10) / power) : 1;
}

export async function hearStretch(
  net: DrumNet,
  { file, from, to, gain }: StretchJob,
): Promise<Stretch> {
  const info = await readWavInfo(file);
  const lead = Math.min(from, AROUND);
  const first = from - lead;
  // Not past the end: silence that is not on the record would be heard as well.
  const frames = Math.min(framesOf(info.frames), to + AROUND) - first;
  const x = await mono(file, info, first * HOP, frames * HOP);
  const curves = hearDrums(net, drumBands(x, frames, gain));
  const own = x.subarray(Math.max(0, lead * HOP - DRUM_RATE / 20));
  const before = (lead * HOP - (x.length - own.length)) / (DRUM_RATE / LEVELS_PER_SECOND);
  const levels = drumLevels(own, before + (to - from) * LEVELS_A_FRAME);
  return {
    curves: curves.slice(lead * HEARD.length, (lead + to - from) * HEARD.length),
    levels: levels.slice(before * RANGES.length),
  };
}

/** `frames` (HINTS_A_SECOND) of the record in `file` from `start` seconds on. */
export interface PieceJob {
  file: string;
  start: number;
  frames: number;
}

/** What `hearBeats` says about a piece of a record. */
export async function hearPiece(
  net: BeatNet,
  { file, start, frames }: PieceJob,
): Promise<Float32Array<ArrayBuffer>> {
  const info = await readWavInfo(file);
  const from = Math.round(start * DRUM_RATE);
  const x = await mono(file, info, from, Math.ceil((frames / HINTS_A_SECOND) * DRUM_RATE));
  return hearBeats(net, beatBands(x, frames));
}
