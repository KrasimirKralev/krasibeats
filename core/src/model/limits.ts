// What a song's numbers may be. The commands take nothing else, so a file that holds something else
// was not written by this program.
import { UserError } from '../errors.ts';
import type { Song } from './types.ts';

export const TEMPO = { min: 40, max: 300 };
export const BEATS_IN_BAR = { min: 1, max: 32 };
/** Note values one beat of a time signature can have. */
export const BEAT_VALUES = [1, 2, 4, 8, 16, 32];
export const SAMPLE_RATE = { min: 8000, max: 384_000 };
/** The last beat anything can start on, and the longest a clip can be: 5 hours at 300 BPM. */
export const MAX_BEAT = 100_000;

const within = (value: unknown, { min, max }: { min: number; max: number }): value is number =>
  typeof value === 'number' && value >= min && value <= max;

export const isBeat = (value: unknown): value is number => within(value, { min: 0, max: MAX_BEAT });

export const isLength = (value: unknown): value is number => isBeat(value) && value > 0;

export const isTempo = (value: unknown): value is number => within(value, TEMPO);

export const isSampleRate = (value: unknown): value is number =>
  Number.isInteger(value) && within(value, SAMPLE_RATE);

export const isTimeSig = (value: unknown): value is [number, number] =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isInteger(value[0]) &&
  within(value[0], BEATS_IN_BAR) &&
  BEAT_VALUES.includes(value[1] as number);

/** For a take, which has to land however long it ran: a longer clip would not open again. */
export function cutEnds(song: Song): void {
  for (const clip of song.tracks.flatMap((track) => track.clips)) {
    clip.length = Math.min(clip.length, MAX_BEAT);
  }
}

/** For edits: a file with a clip further out than this does not open, so none may be written. */
export function checkEnds(song: Song): void {
  for (const clip of song.tracks.flatMap((track) => track.clips)) {
    if (isBeat(clip.start) && isLength(clip.length)) continue;
    throw new UserError(`A song ends at beat ${MAX_BEAT}: the clip "${clip.name}" would not fit`);
  }
}
