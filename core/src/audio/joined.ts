// Recordings that are made of others: what has to be there before, and under what name they go.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { UserError } from '../errors.ts';
import { takePath } from '../model/paths.ts';
import { slugify } from '../model/recording.ts';
import { fileStamp } from '../model/time.ts';
import type { Clip } from '../model/types.ts';
import { fileExists, readWavInfo } from './wav.ts';

/**
 * Every recording that goes into a new one must be readable: a missing one plays as silence, and
 * the song would no longer name the file, so bringing it back later (an unplugged drive, a folder
 * copied in part) would not bring the sound back. `kept` says what became of the song instead.
 */
export async function checkRecordings(
  songDir: string,
  clips: readonly Clip[],
  kept: string,
): Promise<void> {
  for (const clip of clips) {
    if (clip.kind !== 'audio') continue;
    const take = clip.takes[clip.activeTake] ?? clip.takes[0];
    if (!take) continue;
    try {
      await readWavInfo(takePath(songDir, take.file));
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError(
        `The recording ${take.file} of clip ${clip.name} is missing or cannot be read. ` +
          `${kept}: bring the file back, or delete that clip first`,
      );
    }
  }
}

/** Names that were given out: their files may still be on the way. */
const given = new Set<string>();

async function take(path: string): Promise<boolean> {
  if ((await fileExists(path)) || given.has(path)) return false;
  given.add(path);
  return true;
}

/**
 * A free audio/<name>-joined-<stamp>.wav, relative to the song's folder. It is given out once:
 * clips can be joined while the engine records tracks for another one, in the same second.
 */
export async function freeJoinedFile(songDir: string, name: string, now: Date): Promise<string> {
  await mkdir(join(songDir, 'audio'), { recursive: true });
  const base = `audio/${slugify(name)}-joined-${fileStamp(now)}`;
  let file = `${base}.wav`;
  for (let n = 2; !(await take(takePath(songDir, file))); n++) file = `${base}-${n}.wav`;
  return file;
}
