// The records that DRUMS FROM A LINK has written into this song, and the one at work: plain steps
// from one state to the next, so that all of it can be tested without a window.
import { videoIn } from '../../../core/src/import/video-in.ts';
import type { DrumClip, Song } from '../../../core/src/model/types.ts';
import type { RecordFeel } from '../../../core/src/music/drums-of-record.ts';
import type { DrumsFromRecordResult } from '../../../core/src/music/record-part.ts';
import { findClip } from './selection.ts';

/** What `drums.fromRecord` reads: a link or a file on this computer. */
export type RecordSource = { link: string } | { path: string };

/** How the record is counted, as far as a hand has changed it. */
export interface Counting {
  /** Left out: the tempo it was found to have. */
  bpm?: number;
  /** The bar starts so many beats later than it was found to. */
  shift: number;
  feel: RecordFeel;
}

export const AS_FOUND: Counting = { shift: 0, feel: 'record' };

/** A record as it was written once: its clip, and how it was counted for it. */
export interface Reading {
  source: RecordSource;
  counting: Counting;
  written: DrumsFromRecordResult;
  /** The time signature of the song when it was written: its bars are counted in it. */
  timeSig: Song['timeSig'];
  /** The song shows its clip from this rev on. */
  rev: number;
  /** The same in all the readings whose clips took one another's place. */
  place: number;
  /** The clip as it was written (`signOf`), as soon as the song has shown it. */
  sign?: string;
}

/** What the core is asked for right now. */
export interface RecordJob {
  id: number;
  source: RecordSource;
  counting: Counting;
  /** The reading whose clip it takes the place of; null when it writes one of its own. */
  earlier: Reading | null;
  /** The core has said how far it is: once that is over, only the writing is left. */
  heard: boolean;
  /** STOP was pressed. */
  stopped: boolean;
}

export interface Records {
  job: RecordJob | null;
  /**
   * Every reading of this song, the newest last. Ctrl+Z after a correction brings the clip of an
   * earlier one back, and the buttons are about that one again.
   */
  readings: Reading[];
  /** Why the last record or correction was not written, in the core's words. */
  refused: string | null;
}

export const NO_RECORDS: Records = { job: null, readings: [], refused: null };

type Begin = Pick<RecordJob, 'id' | 'source' | 'counting' | 'earlier'>;

export const begun = (r: Records, job: Begin): Records => ({
  ...r,
  job: { ...job, heard: false, stopped: false },
  refused: null,
});

/** `heard` or `stopped`, on whatever is at work. */
export const marked = (r: Records, mark: 'heard' | 'stopped'): Records =>
  !r.job || r.job[mark] ? r : { ...r, job: { ...r.job, [mark]: true } };

export function wrote(
  r: Records,
  id: number,
  written: DrumsFromRecordResult,
  rev: number,
  timeSig: Song['timeSig'],
): Records {
  if (r.job?.id !== id) return r;
  const { source, counting, earlier } = r.job;
  const reading = { source, counting, written, timeSig, rev, place: earlier?.place ?? id };
  return { job: null, readings: [...r.readings, reading], refused: null };
}

/** Nothing was written, so nothing of what was changes. A stop is no refusal: `why` is null. */
export const ended = (r: Records, id: number, why: string | null): Records =>
  r.job?.id === id ? { ...r, job: null, refused: why } : r;

export const withoutRefusal = (r: Records): Records => (r.refused ? { ...r, refused: null } : r);

/** Another song is open. The core still works on what the one before asked for. */
export const inAnotherSong = (r: Records): Records =>
  r.job ? { ...NO_RECORDS, job: { ...r.job, earlier: null } } : NO_RECORDS;

/** Two links to one video are one record, whatever else stands in them. */
export function sameRecord(a: RecordSource, b: RecordSource): boolean {
  if ('path' in a || 'path' in b) return 'path' in a && 'path' in b && a.path === b.path;
  return videoIn(a.link) === videoIn(b.link);
}

const clipOf = (song: Song, clipId: string): DrumClip | null => {
  const clip = findClip(song, clipId)?.clip;
  return clip?.kind === 'drums' ? clip : null;
};

/** Whether its clip is in the song, or on the way: `rev` is the one the song has now. */
const isThere = (song: Song, rev: number, reading: Reading): boolean =>
  rev < reading.rev || clipOf(song, reading.written.clipId) !== null;

/** The newest reading of this record that is still in the song: one more takes its place. */
export const readingOf = (
  r: Records,
  source: RecordSource,
  song: Song,
  rev: number,
): Reading | null =>
  r.readings.findLast((x) => sameRecord(x.source, source) && isThere(song, rev, x)) ?? null;

/**
 * What the buttons are about: the newest reading that is in the song. While one is counted again it
 * is that one all the time, also in the moment when its clip is gone and the new one not known yet.
 */
export const shownReading = (r: Records, song: Song, rev: number): Reading | null =>
  r.job?.earlier ?? r.readings.findLast((x) => isThere(song, rev, x)) ?? null;

/** A short sign of what is in a clip, to tell later whether it is still the same. */
export function signOf({ length, notes }: DrumClip): string {
  const text = JSON.stringify([length, notes]);
  let sign = 5381;
  for (let i = 0; i < text.length; i++) sign = (Math.imul(sign, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${notes.length}:${sign}`;
}

/** The song shows the clip as it was written. */
export const signed = (r: Records, clipId: string, sign: string): Records => ({
  ...r,
  readings: r.readings.map((x) => (x.written.clipId === clipId && !x.sign ? { ...x, sign } : x)),
});

/** Its hits were changed since it was written: a correction writes the clip anew, without that. */
export function changedByHand(reading: Reading, song: Song): boolean {
  const clip = clipOf(song, reading.written.clipId);
  return clip !== null && reading.sign !== undefined && signOf(clip) !== reading.sign;
}

/** Clip `clipId` is being written anew: its new id is only known when the core has answered. */
export const isReplacing = (r: Records, clipId: string | null): boolean =>
  clipId !== null && r.job?.earlier?.written.clipId === clipId;

/**
 * The clip that has the place of `clipId`, which the song does not have any more: a correction and
 * its Ctrl+Z both only change the clip. Null when none has it.
 */
export function placeTakenBy(r: Records, song: Song, clipId: string): string | null {
  const was = r.readings.find((x) => x.written.clipId === clipId);
  const now = r.readings.findLast(
    (x) => x.place === was?.place && clipOf(song, x.written.clipId) !== null,
  );
  return now?.written.clipId ?? null;
}
