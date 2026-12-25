// What a crash or a power cut leaves of an export, an import or a join: files under a name that is
// nobody's yet, for the stems of a long song hundreds of MB, which no window ever shows.
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from '../log.ts';

const LEFTOVERS: [folder: string, name: RegExp][] = [
  ['exports', /^\.render-/],
  ['audio', /^\.import-|-joined-.*\.wav\.tmp-[0-9a-f]+$/],
];

/**
 * Removes them from a song's folder. Only what is older than `since`, the start of this core: an
 * export into that folder may still run while the song is opened again.
 */
export async function removeLeftovers(songDir: string, since: number): Promise<void> {
  for (const [folder, name] of LEFTOVERS) {
    const dir = join(songDir, folder);
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const left of names.filter((entry) => name.test(entry))) {
      const path = join(dir, left);
      try {
        if ((await lstat(path)).mtimeMs >= since) continue;
        await rm(path, { recursive: true, force: true });
        log.info(`Removed ${folder}/${left}, which was never finished`);
      } catch (error) {
        log.warn(`Could not remove ${folder}/${left}, which was never finished`, error);
      }
    }
  }
}
