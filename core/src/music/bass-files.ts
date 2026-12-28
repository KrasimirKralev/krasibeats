// A written bass on disk: `audio/bass-<stamp>.wav` and its notes beside it in
// `audio/bass-<stamp>.wav.notes.json` (BassNotesFile). Nothing of it is in song.json but the take.
import { mkdir, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { levelDb, writeBassWav } from '../audio/bass-synth.ts';
import type { BassLevel } from '../audio/bass-synth.ts';
import { BASS_SOUNDS } from '../audio/parts-types.ts';
import type { BassNote, BassNotesFile, BassSound } from '../audio/parts-types.ts';
import { fileExists } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { takePath } from '../model/paths.ts';
import { fileStamp } from '../model/time.ts';
import type { AudioClip, Beats } from '../model/types.ts';
import { writeFileAtomic } from '../store/atomic.ts';
import { isWrittenBassFile } from './bass-name.ts';

export { isWrittenBassFile };

export const NOT_WRITTEN = 'This clip was not written by the bass writer';
/** For a WAV that carries the name of a written bass. */
const NOTES_MISSING = 'The notes of this bass are missing. Make the bass again';

export const notesPathOf = (wavPath: string) => `${wavPath}.notes.json`;

export interface WriteBassInput {
  songDir: string;
  now: Date;
  notes: BassNote[];
  tempo: number;
  sampleRate: number;
  sound: BassSound;
  /** The clip length: the WAV is this long. */
  lengthBeats: Beats;
  source?: BassNotesFile['source'];
  /** Cents off A = 440 (default 0), kept in the notes file so a rewrite renders the same. */
  tuningCents?: number;
}

/** The most a tuning can be off A = 440: past half a semitone it is the next note. */
export const MAX_TUNING_CENTS = 50;

export interface WrittenBass {
  /** The take file, `audio/bass-<stamp>.wav`. */
  file: string;
  /** RMS of its sounding notes in dBFS, measured on the samples just rendered. */
  rmsDb: number;
}

/**
 * A render cut off by a crash or the shutdown limit leaves `bass-<stamp>.wav.part` behind.
 * Bass renders run one at a time in the command queue, so any found before a render is left over.
 */
async function removeLeftoverParts(audioDir: string): Promise<void> {
  const names = await readdir(audioDir).catch(() => [] as string[]);
  // Only the writer's own names: a recorded `bass-take-…` starts with "bass-" too.
  const ours = (n: string) => n.endsWith('.part') && isWrittenBassFile(`audio/${n.slice(0, -5)}`);
  for (const name of names.filter(ours)) {
    await unlink(join(audioDir, name)).catch((error: unknown) => {
      log.warn(`Could not remove the left-over ${name}`, error);
    });
  }
}

/** The player's words for a failed bass file: a disk hint only when it is full (details logged). */
export function bassFileError(error: unknown): UserError {
  const full = (error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC';
  return new UserError(
    full
      ? 'Could not write the bass file. Free some disk space and try again'
      : 'Could not write the bass file',
  );
}

/**
 * Renders the WAV (under a temporary name, then renamed) and writes the notes file, both before
 * any clip points at them. A name already taken is never written over: undo and redo may still
 * point at it.
 */
export async function writeBassFiles(input: WriteBassInput): Promise<WrittenBass> {
  await mkdir(join(input.songDir, 'audio'), { recursive: true }).catch((error: unknown) => {
    log.error('Could not make the audio folder for the bass', error);
    throw bassFileError(error);
  });
  await removeLeftoverParts(join(input.songDir, 'audio'));
  const base = `audio/bass-${fileStamp(input.now)}`;
  let file = `${base}.wav`;
  const taken = async (f: string) => {
    const path = takePath(input.songDir, f);
    return (await fileExists(path)) || (await fileExists(notesPathOf(path)));
  };
  for (let n = 2; await taken(file); n++) file = `${base}-${n}.wav`;
  const path = takePath(input.songDir, file);
  const temp = `${path}.part`;
  const notes: BassNotesFile = {
    format: 'krasibeats-bass-notes',
    version: 1,
    tempo: input.tempo,
    sound: input.sound,
    notes: input.notes,
    ...(input.source ? { source: input.source } : {}),
    tuningCents: input.tuningCents ?? 0,
  };
  const level: BassLevel = { sumSquares: 0, frames: 0 };
  try {
    await writeBassWav(
      temp,
      {
        notes: input.notes,
        tempo: input.tempo,
        sound: input.sound,
        sampleRate: input.sampleRate,
        lengthBeats: input.lengthBeats,
        tuningCents: input.tuningCents ?? 0,
      },
      level,
    );
    await rename(temp, path);
    await writeFileAtomic(notesPathOf(path), `${JSON.stringify(notes, null, 2)}\n`);
  } catch (error) {
    log.error(`Could not write the bass ${file}`, error);
    await unlink(temp).catch(() => {});
    await unlink(path).catch(() => {});
    // The recorded bass sounds are missing, not the disk full: their own words say what to do.
    if (error instanceof UserError) throw error;
    throw bassFileError(error);
  }
  return { file, rmsDb: levelDb(level) };
}

function isNote(n: unknown): n is BassNote {
  if (typeof n !== 'object' || n === null) return false;
  const o = n as Record<string, unknown>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return (
    num(o.beat) &&
    num(o.length) &&
    num(o.midi) &&
    (o.velocity === undefined || num(o.velocity)) &&
    (o.beat as number) >= 0 &&
    (o.length as number) > 0
  );
}

/** The notes file of a clip's active take; a plain 400 when the clip has none or it is damaged. */
export async function readBassNotesFile(songDir: string, clip: AudioClip): Promise<BassNotesFile> {
  const take = clip.takes[clip.activeTake];
  if (!take) throw new UserError(NOT_WRITTEN);
  let text: string;
  try {
    text = await readFile(notesPathOf(takePath(songDir, take.file)), 'utf8');
  } catch {
    throw new UserError(isWrittenBassFile(take.file) ? NOTES_MISSING : NOT_WRITTEN);
  }
  let raw: Partial<BassNotesFile>;
  try {
    raw = JSON.parse(text) as Partial<BassNotesFile>;
  } catch {
    throw new UserError(`The notes file of ${clip.name} is damaged`);
  }
  if (
    raw.format !== 'krasibeats-bass-notes' ||
    raw.version !== 1 ||
    typeof raw.tempo !== 'number' ||
    !(raw.tempo > 0) ||
    !BASS_SOUNDS.includes(raw.sound as BassSound) ||
    !Array.isArray(raw.notes) ||
    !raw.notes.every(isNote) ||
    (raw.tuningCents !== undefined &&
      !(typeof raw.tuningCents === 'number' && Math.abs(raw.tuningCents) <= MAX_TUNING_CENTS))
  ) {
    throw new UserError(`The notes file of ${clip.name} is damaged`);
  }
  return { ...raw, tuningCents: raw.tuningCents ?? 0 } as BassNotesFile;
}

export async function isWrittenBassClip(songDir: string, clip: AudioClip): Promise<boolean> {
  const take = clip.takes[clip.activeTake];
  if (!take || !isWrittenBassFile(take.file)) return false;
  return fileExists(notesPathOf(takePath(songDir, take.file)));
}
