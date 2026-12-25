// Noise floor of a track: RMS of 50 ms windows of the audio the clips play, 10th percentile.
import { log } from '../log.ts';
import { readWavFrames, readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

export interface NoiseFloorSource {
  /** Absolute path of the take file. */
  file: string;
  /** Region of the file the clip plays. */
  offsetSeconds: number;
  durationSeconds: number;
}

/** Digital silence reads as this instead of -Infinity (which JSON cannot carry). */
export const FLOOR_DB = -120;

/** Frames read per pass, so long takes never load whole. */
const BLOCK_FRAMES = 65536;

export async function noiseFloorDb(
  sources: NoiseFloorSource[],
  windowMs = 50,
  percentile = 0.1,
): Promise<number | null> {
  const values: number[] = [];
  for (const source of sources) {
    let info: WavInfo;
    try {
      info = await readWavInfo(source.file);
    } catch (error) {
      log.warn(`Noise floor: ${source.file} cannot be read, skipped`, error);
      continue;
    }
    await collectWindows(source, info, windowMs, values);
  }
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  const rms = values[Math.floor(percentile * (values.length - 1))]!;
  return rms > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(rms)) : FLOOR_DB;
}

/** Appends the RMS of every full window of the region (only real file samples). */
async function collectWindows(
  source: NoiseFloorSource,
  info: WavInfo,
  windowMs: number,
  out: number[],
): Promise<void> {
  const rate = info.sampleRate;
  const start = Math.max(0, Math.round(source.offsetSeconds * rate));
  const end = Math.min(
    info.frames,
    Math.round((source.offsetSeconds + source.durationSeconds) * rate),
  );
  if (end <= start) return;
  const length = end - start;
  const window = Math.max(1, Math.round((rate * windowMs) / 1000));
  // A region shorter than one window still says something: one window of what exists.
  const size = Math.min(window, length);
  const count = Math.floor(length / size);
  const perBlock = Math.max(1, Math.floor(BLOCK_FRAMES / size));
  const scale = 1 / info.channels;
  for (let w = 0; w < count; w += perBlock) {
    const windows = Math.min(perBlock, count - w);
    const channels = await readWavFrames(source.file, info, start + w * size, windows * size);
    for (let k = 0; k < windows; k++) {
      let sum = 0;
      for (let f = k * size; f < (k + 1) * size; f++) {
        let mono = 0;
        for (const channel of channels) mono += channel[f]!;
        mono *= scale;
        sum += mono * mono;
      }
      out.push(Math.sqrt(sum / size));
    }
  }
}
