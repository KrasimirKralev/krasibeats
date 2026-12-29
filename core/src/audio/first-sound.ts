// When somebody begins to play in a recording. What the player waits through is recorded too: the
// count-in, the bars until the part comes. That is not digital silence but the noise of the input.
import { toDb } from './dsp/level.ts';
import { readWavFrames, readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

/** Levels are taken over 10 ms. */
const BLOCKS_PER_SECOND = 100;
/** What is over sooner (50 ms) is no note: a string touched, the metronome in a microphone. */
const NOTE_BLOCKS = 5;
/** Playing is this much louder than the noise of the input, within the two bounds. */
const OVER_NOISE_DB = 10;
const LOWEST_DB = -60;
const HIGHEST_DB = -40;
/** A shorter count-in tells nothing about the noise, and more of a long one nothing new. */
const MIN_COUNT_IN = 0.5;
const MAX_COUNT_IN = 30;

/** The levels in dB of `count` blocks from a second on; outside the file it is silent. */
async function levels(
  path: string,
  info: WavInfo,
  from: number,
  count: number,
): Promise<{ db: number[]; blockSeconds: number }> {
  const size = Math.max(1, Math.round(info.sampleRate / BLOCKS_PER_SECOND));
  const first = Math.round(from * info.sampleRate);
  const channels = await readWavFrames(path, info, first, count * size);
  const db: number[] = [];
  for (let block = 0; block < count; block++) {
    // The loudest channel, and around its own mean: a DC offset is no sound.
    let power = 0;
    for (const samples of channels) {
      let sum = 0;
      let squares = 0;
      for (let i = block * size; i < (block + 1) * size; i++) {
        const v = samples[i]!;
        sum += v;
        squares += v * v;
      }
      power = Math.max(power, squares / size - (sum / size) ** 2);
    }
    db.push(toDb(power));
  }
  return { db, blockSeconds: size / info.sampleRate };
}

/** The level in dB from which a take is playing and not noise; its count-in shows the noise. */
export async function playingLevel(path: string, countInSeconds: number): Promise<number> {
  const info = await readWavInfo(path);
  // How long it was comes from the song and its journal: only what the file holds is read.
  const seconds = Math.min(countInSeconds, MAX_COUNT_IN, info.frames / info.sampleRate);
  if (!(seconds >= MIN_COUNT_IN)) return LOWEST_DB;
  const { db } = await levels(path, info, 0, Math.floor(seconds * BLOCKS_PER_SECOND));
  // Its quiet part: players hit a string or two while it counts.
  const quiet = db.sort((a, b) => a - b)[Math.floor(db.length / 5)]!;
  return Math.min(HIGHEST_DB, Math.max(LOWEST_DB, quiet + OVER_NOISE_DB));
}

/**
 * The second at which the first sound of `level` dB begins between `from` and `to`, or null when
 * there is none. Reads only as far as it has to.
 */
export async function firstSound(
  path: string,
  level: number,
  from: number,
  to = Infinity,
): Promise<number | null> {
  const info = await readWavInfo(path);
  const end = Math.min(to, info.frames / info.sampleRate);
  let loud = 0;
  // From the file's first sample at the earliest: a broken song may name a place far before it.
  for (let at = Math.max(0, from); at < end;) {
    const { db, blockSeconds } = await levels(path, info, at, BLOCKS_PER_SECOND);
    for (const [block, value] of db.entries()) {
      if (at + (block + 1) * blockSeconds > end + blockSeconds / 2) return null;
      loud = value >= level ? loud + 1 : 0;
      if (loud === NOTE_BLOCKS) return at + (block + 1 - NOTE_BLOCKS) * blockSeconds;
    }
    at += BLOCKS_PER_SECOND * blockSeconds;
  }
  return null;
}
