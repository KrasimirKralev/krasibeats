// Song folders (docs/song-format.md): <songs>/<Song>/song.json, audio/, versions/, exports/,
// .recording.json.
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { cutToBytes, resolveInside } from '../model/paths.ts';
import { loadSong } from '../model/song-load.ts';
import type { Song } from '../model/types.ts';
import { writeFileAtomic } from './atomic.ts';

export const SONG_FILE = 'song.json';

/** Of the 255 a file name may have: an export adds `-<date>-<time>-stems-<n>` to the name. */
const MAX_NAME_BYTES = 200;

/** A folder name from a song name: path pieces, `.`/`..` and control characters dropped. */
export function folderName(name: string, fallback = 'New Song'): string {
  const cleaned = name
    .split(/[\u0000-\u001f/\\:*?"<>|]+/)
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '');
  return cutToBytes(cleaned, MAX_NAME_BYTES).trim() || fallback;
}

/** Creates `<songsDir>/<name>` (then "<name> 2", …) with its subfolders. */
export async function createSongFolder(songsDir: string, name: string): Promise<string> {
  await mkdir(songsDir, { recursive: true });
  const base = folderName(name);
  for (let n = 1; ; n++) {
    const dir = join(songsDir, n === 1 ? base : `${base} ${n}`);
    try {
      await mkdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    await ensureSongDirs(dir);
    return dir;
  }
}

/** For a folder that `createSongFolder` made a moment ago, while no song is open from it yet. */
export async function removeNewSongFolder(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch((error: unknown) =>
    log.warn(`Could not remove the new song folder ${dir}`, error),
  );
}

export async function ensureSongDirs(dir: string): Promise<void> {
  for (const sub of ['audio', 'versions', 'exports']) {
    await mkdir(join(dir, sub), { recursive: true });
  }
}

/** Accepts a song folder or its song.json. */
export function songDirFromPath(path: string): string {
  const full = resolve(path);
  return basename(full) === SONG_FILE ? resolve(full, '..') : full;
}

export async function readSong(dir: string): Promise<Song> {
  let text: string;
  try {
    text = await readFile(join(dir, SONG_FILE), 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new UserError(`No song in ${dir}`);
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new UserError(`song.json in ${dir} is damaged`);
  }
  return loadSong(raw);
}

/** A song without groups says no word of them: a version from before them reads what it knows. */
const noEmptyGroups = (key: string, value: unknown): unknown =>
  key === 'groups' && Object.keys(value as object).length === 0 ? undefined : value;

/** The text of a song file, and of a version of it. */
export function songText(song: Song): string {
  return `${JSON.stringify(song, noEmptyGroups, 2)}\n`;
}

export async function writeSong(dir: string, song: Song): Promise<void> {
  await writeFileAtomic(join(dir, SONG_FILE), songText(song));
}

export interface SongListing {
  name: string;
  path: string;
  modified: string;
}

/** Song folders under the songs dir, newest first. */
export async function listSongs(songsDir: string): Promise<SongListing[]> {
  let entries: string[];
  try {
    entries = await readdir(songsDir);
  } catch {
    return [];
  }
  const songs: (SongListing & { at: number })[] = [];
  for (const entry of entries) {
    const path = join(songsDir, entry);
    try {
      const info = await stat(join(path, SONG_FILE));
      const raw = JSON.parse(await readFile(join(path, SONG_FILE), 'utf8')) as { name?: unknown };
      songs.push({
        name: typeof raw.name === 'string' ? raw.name : entry,
        path,
        modified: info.mtime.toISOString(),
        at: info.mtimeMs,
      });
    } catch {
      // Not a song folder (or unreadable): leave it out of the list.
    }
  }
  return songs.sort((a, b) => b.at - a.at).map(({ at: _at, ...rest }) => rest);
}
