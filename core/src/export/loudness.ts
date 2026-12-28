// How loud a file is (EBU R128, measured by ffmpeg), and bringing a mix to the level streaming
// services play at.
import { FLOOR_DB } from '../audio/analysis.ts';
import { runFfmpeg } from '../audio/ffmpeg.ts';

export interface Loudness {
  /** Integrated loudness; -70, where the measuring starts, for silence. */
  lufs: number;
  /** True peak in dB (between the samples too); -120 for silence. */
  peakDb: number;
}

const SILENT_LUFS = -70;
const STREAMING_LUFS = -14;
const STREAMING_PEAK_DB = -1;
/** As near as the measuring tells apart, plus one step. */
const NEAR_LU = 0.2;
/** Holding the peaks further down than this crushes a sound: it stays softer instead. */
const MOST_HELD_DB = 12;

/** `stretch`: only these seconds of the file. */
export async function measureLoudness(
  ffmpeg: string,
  file: string,
  stretch?: { start: number; seconds: number },
): Promise<Loudness> {
  const only = stretch ? ['-ss', stretch.start.toFixed(6), '-t', stretch.seconds.toFixed(6)] : [];
  const report = await runFfmpeg(ffmpeg, [
    ...['-nostats', ...only, '-i', file, '-map', '0:a:0'],
    // dualmono: a mono recording plays on both sides, so it is as loud as a stereo file of the same
    // sound. framelog=verbose: only the summary is printed, not a line for every 100 ms.
    ...['-af', 'ebur128=peak=true:dualmono=true:framelog=verbose', '-f', 'null', '-'],
  ]);
  const summary = report.slice(report.lastIndexOf('Summary:'));
  const lufs = /\bI:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1];
  const peak = /\bPeak:\s+(-inf|-?[\d.]+) dBFS/.exec(summary)?.[1];
  if (lufs === undefined || peak === undefined) {
    throw new Error(`ffmpeg reported no loudness for ${file}: ${report.slice(-300)}`);
  }
  return {
    lufs: Math.max(SILENT_LUFS, Number(lufs)),
    peakDb: peak === '-inf' ? FLOOR_DB : Math.max(FLOOR_DB, Number(peak)),
  };
}

/** One gain for the whole song; `ceiling` (dB) also holds the peaks above it. */
function levelFilter(gain: number, ceiling: number | null, sampleRate: number): string {
  const volume = `volume=${gain.toFixed(2)}dB`;
  if (ceiling === null) return volume;
  // Four times the rate, so that the limiter sees the peaks between the samples.
  return [
    volume,
    `aresample=${sampleRate * 4}`,
    `alimiter=limit=${(10 ** (ceiling / 20)).toFixed(4)}:attack=5:release=50:level=false:latency=true`,
    `aresample=${sampleRate}`,
  ].join(',');
}

/**
 * Brings a mix to streaming level: -14 LUFS, no true peak above -1 dB. `write` writes the file
 * through a filter and measures it. Encoding moves the peaks a little and a held peak takes some
 * loudness along, so the file is written again with what was missing until it is right.
 *
 * Not ffmpeg's loudnorm: where peaks are in the way it rides the level, and 8 dB between a verse
 * and its chorus became 2.4. A limiter touches nothing but the peaks.
 */
export async function writeForStreaming(
  mix: Loudness,
  sampleRate: number,
  write: (filter?: string) => Promise<Loudness>,
): Promise<Loudness> {
  if (mix.lufs <= SILENT_LUFS) return write();
  let gain = STREAMING_LUFS - mix.lufs;
  let ceiling = STREAMING_PEAK_DB - 0.2;
  for (let attempt = 1; ; attempt += 1) {
    const most = ceiling + MOST_HELD_DB - mix.peakDb;
    gain = Math.min(gain, most);
    const peaksInTheWay = mix.peakDb + gain > ceiling;
    const got = await write(levelFilter(gain, peaksInTheWay ? ceiling : null, sampleRate));
    const over = got.peakDb - STREAMING_PEAK_DB;
    const missing = STREAMING_LUFS - got.lufs;
    // Hits with silence between them never get there: the peak is the rule that always holds.
    const asLoudAsItGets = Math.abs(missing) <= NEAR_LU || gain === most || attempt >= 6;
    if ((over <= 0 && asLoudAsItGets) || attempt >= 10) return got;
    if (over > 0) ceiling -= over + 0.1;
    if (!asLoudAsItGets) gain += missing;
  }
}
