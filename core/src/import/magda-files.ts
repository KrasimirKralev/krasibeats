// The disk half of importing a MAGDA project: read and check it, then copy its
// recordings into a new song folder. The MAGDA project is only ever read.
import { copyFile, readFile, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { readWavInfo } from '../audio/wav.ts';
import { isUserError, UserError } from '../errors.ts';
import { log } from '../log.ts';
import { takePath } from '../model/paths.ts';
import { createSongFolder, removeNewSongFolder, writeSong } from '../store/song-store.ts';
import { decodeMagdaProject, MAX_PROJECT_BYTES, planMagdaImport } from './magda.ts';
import type { ImportFile, ImportPlan } from './magda.ts';

const READ_REASONS: Record<string, string> = {
  ENOENT: 'there is no such file',
  EACCES: 'it may not be read',
  EISDIR: 'it is a folder',
};

async function readProjectFile(file: string): Promise<Buffer> {
  try {
    const info = await stat(file);
    if (info.isDirectory()) throw Object.assign(new Error('a folder'), { code: 'EISDIR' });
    // A pipe or a device would never finish reading.
    if (!info.isFile()) throw new UserError(`Cannot read ${file}: it is not a file`);
    if (info.size > MAX_PROJECT_BYTES) {
      throw new UserError(`${file} is too big to be a MAGDA project`);
    }
    return await readFile(file);
  } catch (error) {
    if (isUserError(error)) throw error;
    log.warn(`Could not read ${file}`, error);
    const reason = READ_REASONS[(error as NodeJS.ErrnoException).code ?? ''];
    throw new UserError(`Cannot read ${file}: ${reason ?? 'the disk reported an error'}`);
  }
}

interface Checked {
  /** Path of a recording that cannot be used, and why. */
  problems: Map<string, string>;
  /** Worth telling about recordings that are used. */
  notes: string[];
}

async function checkRecordings(files: ImportFile[]): Promise<Checked> {
  const problems = new Map<string, string>();
  const notes: string[] = [];
  for (const file of files) {
    try {
      if (!(await stat(file.path)).isFile()) {
        problems.set(file.path, 'is not a file');
        continue;
      }
      const info = await readWavInfo(file.path);
      if (info.frames === 0) problems.set(file.path, 'holds no audio');
      else if (info.needsRepair) {
        problems.set(file.path, 'has an unfinished header (a recording cut short)');
      } else if (info.sampleRate !== file.sampleRate) {
        notes.push(
          `"${basename(file.path)}" is ${info.sampleRate} Hz but the MAGDA project says ` +
            `${file.sampleRate} Hz: check where its clips start`,
        );
      }
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      problems.set(file.path, missing ? 'is missing' : 'is not a WAV file this version can read');
    }
  }
  return { problems, notes };
}

/** Reads a .mgd file and plans it; clips of recordings that cannot be read are left out. */
export async function readMagdaProject(path: string): Promise<ImportPlan> {
  const file = resolve(path);
  const raw = decodeMagdaProject(await readProjectFile(file));
  const dir = dirname(file);
  const first = planMagdaImport(raw, dir, () => null);
  const { problems, notes } = await checkRecordings(first.files);
  // Leaving clips out never brings another recording into play, so one more pass is enough.
  const plan =
    problems.size > 0 ? planMagdaImport(raw, dir, (p) => problems.get(p) ?? null) : first;
  plan.warnings.push(...notes);
  return plan;
}

/**
 * A new song folder holding the plan: recordings copied, song.json written. When that fails the
 * folder is removed again and nothing is imported.
 */
export async function writeImportedSong(
  songsDir: string,
  plan: ImportPlan,
  copy: (from: string, to: string) => Promise<void> = copyFile,
): Promise<string> {
  const dir = await createSongFolder(songsDir, plan.song.name);
  try {
    for (const file of plan.files) await copy(file.path, takePath(dir, file.file));
    await writeSong(dir, plan.song);
  } catch (error) {
    log.error('Import failed while copying the recordings', error);
    await removeNewSongFolder(dir);
    throw new UserError(
      'Could not copy the recordings into a new song (is the disk full?). Nothing was imported',
    );
  }
  return dir;
}
