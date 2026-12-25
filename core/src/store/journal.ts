// .recording.json: written before the engine starts recording, removed once the takes landed.
// After a crash it is how the core finds takes to recover.
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Beats, TrackInput } from '../model/types.ts';
import { writeFileAtomic } from './atomic.ts';

export const JOURNAL_FILE = '.recording.json';

export interface JournalTrack {
  trackId: string;
  name: string;
  kind: 'audio' | 'drums';
  input: Exclude<TrackInput, 'none'>;
  /** Relative to the song folder. */
  file: string;
}

export interface Journal {
  version: 1;
  takeNumber: number;
  /** Where recording was asked to start (`from`). */
  start: Beats;
  /** Beat of sample 0 of the files (earlier than `start` by the count-in pre-roll). */
  fileStart: Beats;
  tempo: number;
  countInBars: number;
  loop?: { start: Beats; end: Beats };
  startedAt: string;
  files: string[];
  tracks: JournalTrack[];
}

export async function writeJournal(songDir: string, journal: Journal): Promise<void> {
  await writeFileAtomic(join(songDir, JOURNAL_FILE), `${JSON.stringify(journal, null, 2)}\n`);
}

export async function readJournal(songDir: string): Promise<Journal | null> {
  try {
    const raw = JSON.parse(await readFile(join(songDir, JOURNAL_FILE), 'utf8')) as Journal;
    return raw && Array.isArray(raw.tracks) ? raw : null;
  } catch {
    return null;
  }
}

export async function deleteJournal(songDir: string): Promise<void> {
  await unlink(join(songDir, JOURNAL_FILE)).catch(() => {});
}
