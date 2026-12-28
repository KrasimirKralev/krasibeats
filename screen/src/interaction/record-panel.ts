// DRUMS FROM A LINK: what can be typed in, what the panel says while a record is read, and how a
// reading that was counted wrong is put right.
import type { ReadingState } from '../../../core/src/import/record-reader.ts';
import { INSTALL_YTDLP, linkIn } from '../../../core/src/import/video-in.ts';
import { TEMPO } from '../../../core/src/model/limits.ts';
import type { Song } from '../../../core/src/model/types.ts';
import { UNSURE } from '../../../core/src/music/drums-of-record.ts';
import type { DrumsFromRecordResult } from '../../../core/src/music/record-part.ts';
import { counted } from './format.ts';
import type { Reading, RecordJob, RecordSource } from './record-job.ts';

/** A full path: plain, in quotes or as `file://`, the ways a file manager copies one. */
function pathIn(text: string): string | null {
  const words = text.trim().replace(/^(['"])(.*)\1$/, '$2');
  if (words.startsWith('/')) return words;
  if (!/^file:\/\/\//i.test(words)) return null;
  try {
    return decodeURIComponent(words.slice('file://'.length));
  } catch {
    return null;
  }
}

/** The full path of a file, whose name may hold a link, or a link to a video; null for the rest. */
export function sourceOf(text: string): RecordSource | null {
  const path = pathIn(text);
  if (path) return { path };
  const link = linkIn(text);
  return link ? { link } : null;
}

export const NOT_A_LINK = 'This is not a link to a YouTube video';
/** The same about what is typed in, where a file may stand as well. */
export const NOT_A_SOURCE = `${NOT_A_LINK}, nor the full path of a sound file`;

/**
 * The command that a refusal ends with when yt-dlp is missing: long, with quotes and brackets in it.
 * No other one: what is copied here is run in a terminal.
 */
export const commandIn = (why: string): string | null =>
  why.endsWith(`: ${INSTALL_YTDLP}`) ? INSTALL_YTDLP : null;

/** The empty drum track that the drums were asked for on, in its menu. */
export function emptyTrack(song: Song, trackId: string | null): Song['tracks'][number] | null {
  const track = song.tracks.find((t) => t.id === trackId);
  return track?.kind === 'drums' && track.clips.length === 0 ? track : null;
}

/** Where the drums will go, when the panel was opened in the menu of a track. */
export function placeWords(song: Song, trackId: string | null): string | null {
  const track = song.tracks.find((t) => t.id === trackId);
  if (!track) return null;
  return emptyTrack(song, trackId)
    ? `The drums go on ${track.name}.`
    : `${track.name} already has clips: the drums go on the first drum track with room, or on a new one.`;
}

/** The reading in words, and how much of this step is done. */
export function readingWords({ step, part }: ReadingState): { text: string; percent: number } {
  const text = step === 'fetch' ? 'Fetching the sound' : 'Listening to the drums';
  return { text, percent: Math.round(part * 100) };
}

/** What is at work, for the panel's line that is read out; null when nothing is. */
export function workWords(reading: ReadingState | null, job: RecordJob | null): string | null {
  if (reading) return `${readingWords(reading).text}…`;
  if (!job) return null;
  // What was heard is kept in the core: another tempo or beat takes a moment, and no reading.
  if (job.earlier) return 'Counting again…';
  return job.heard ? 'Writing the drums…' : 'Getting ready…';
}

/** "3357 hits in 279 bars at 128 bpm, on DRUMS 2". */
export function writtenLine(written: DrumsFromRecordResult, song: Song): string {
  const { notes, bars, bpm, trackId } = written;
  const track = song.tracks.find((t) => t.id === trackId);
  return (
    `${counted(notes, 'hit')} in ${counted(bars, 'bar')} at ${bpm} bpm` +
    (track ? `, on ${track.name}` : '')
  );
}

export const isUnsure = (written: DrumsFromRecordResult): boolean => written.sure < UNSURE;

/** What is said of a record that is in another time signature than the song had. */
export function meterWords({
  written: { seemsIn },
  timeSig,
}: Pick<Reading, 'written' | 'timeSig'>): string | null {
  if (!seemsIn) return null;
  return `Its drums do not fit bars of ${timeSig.join('/')}, but those of ${seemsIn.join('/')}.`;
}

/** What a toast says when the panel is closed. */
export function writtenToast(written: DrumsFromRecordResult): string {
  const { notes, bars, bpm, seemsIn } = written;
  let doubt = '';
  if (seemsIn) {
    const meter = seemsIn.join('/');
    doubt = `. The record fits bars of ${meter}: DRUMS FROM A LINK sets the song to them`;
  } else if (isUnsure(written)) {
    doubt = '. Tempo or bar start may be wrong: DRUMS FROM A LINK corrects it';
  }
  return (
    `Drums written: ${counted(notes, 'hit')} in ${counted(bars, 'bar')} at ${bpm} bpm` +
    `${doubt} · CTRL+Z undoes it`
  );
}

const inReach = (bpm: number) => bpm >= TEMPO.min && bpm <= TEMPO.max;

/** The tempos a record is most often mistaken for; null where a song cannot go that slow or fast. */
export function otherTempos(bpm: number): { half: number | null; double: number | null } {
  const tidy = (v: number) => (inReach(v) ? Math.round(v * 100) / 100 : null);
  return { half: tidy(bpm / 2), double: tidy(bpm * 2) };
}

/** How far `drums.fromRecord` moves the start of the bar at most, either way. */
const FARTHEST = 16;

/**
 * One beat earlier or later. Half a bar on, the start is nearer from the other side: it goes round,
 * and stays within what the core takes also in a bar of 17/2, which has 34 beats.
 */
export function shifted(shift: number, by: 1 | -1, [num, den]: Song['timeSig']): number {
  const beats = den < 4 ? (num * 4) / den : num;
  const later = (((shift + by) % beats) + beats) % beats;
  const next = later > beats / 2 ? later - beats : later;
  return Math.abs(next) <= FARTHEST ? next : -by * FARTHEST;
}
