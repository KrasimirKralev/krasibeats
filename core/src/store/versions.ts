// versions/song-YYYYMMDD-HHMMSS.json: a copy when the newest is at least 60 s old and no version
// holds the same state yet; newest 20 kept.
// Read back at start, when song.json cannot be opened (`rescueSong`), and when the player goes back
// to one of them (`openVersion`).
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { clipEnd } from '../model/lookup.ts';
import { undoableJson } from '../model/song-factory.ts';
import { loadSong } from '../model/song-load.ts';
import { beatsToSeconds, clean, fileStamp, parseFileStamp } from '../model/time.ts';
import type { Song } from '../model/types.ts';
import { writeFileAtomic } from './atomic.ts';
import { SONG_FILE, songText, writeSong } from './song-store.ts';

export const VERSION_SPACING_MS = 60_000;
export const VERSIONS_KEPT = 20;
const PATTERN = /^song-(\d{8}-\d{6})\.json$/;

export async function listVersions(songDir: string): Promise<{ file: string; at: number }[]> {
  let names: string[];
  try {
    names = await readdir(join(songDir, 'versions'));
  } catch {
    return [];
  }
  return names
    .map((file) => ({ file, at: parseFileStamp(PATTERN.exec(file)?.[1] ?? '') }))
    .filter((v) => Number.isFinite(v.at))
    .sort((a, b) => a.at - b.at);
}

/** Copies song.json into versions/ when due; returns the new file name or null. */
export async function maybeSaveVersion(songDir: string, now = Date.now()): Promise<string | null> {
  const versions = await listVersions(songDir);
  const newest = versions[versions.length - 1];
  if (newest && now - newest.at < VERSION_SPACING_MS) return null;
  const file = `song-${fileStamp(new Date(now))}.json`;
  if (versions.some((v) => v.file === file)) return null;
  const present = await readSong(join(songDir, SONG_FILE)).catch(() => null);
  if (present && (await isKept(songDir, versions, present))) return null;
  await mkdir(join(songDir, 'versions'), { recursive: true });
  await copyFile(join(songDir, SONG_FILE), join(songDir, 'versions', file));
  await dropOldest(songDir, versions.length + 1 - VERSIONS_KEPT, versions);
  return file;
}

async function dropOldest(songDir: string, count: number, versions: { file: string }[]) {
  for (const old of versions.slice(0, Math.max(0, count))) {
    const path = join(songDir, 'versions', old.file);
    await unlink(path).catch(() => {});
    states.delete(path);
  }
}

async function readSong(path: string): Promise<Song> {
  return loadSong(JSON.parse(await readFile(path, 'utf8')));
}

const readVersion = (songDir: string, file: string) => readSong(join(songDir, 'versions', file));

/** The state each version holds, by its path: read once, as a version is never written over. */
const states = new Map<string, string | null>();

function stateOf(song: Song): string {
  // Going back keeps the song's name, so versions from before a rename are still the same state.
  return createHash('sha256')
    .update(undoableJson({ ...song, name: '' }))
    .digest('hex');
}

/**
 * Whether a version holds the state of `song`. A second copy would push the oldest one out: who
 * tried the versions one after the other, looking for the right one, lost the older half that way.
 */
async function isKept(songDir: string, versions: { file: string }[], song: Song) {
  const wanted = stateOf(song);
  for (const { file } of versions.toReversed()) {
    const path = join(songDir, 'versions', file);
    // One that does not open holds no state.
    if (!states.has(path)) states.set(path, await readSong(path).then(stateOf, () => null));
    if (states.get(path) === wanted) return true;
  }
  return false;
}

/**
 * Keeps `song` as the newest version now, whatever the spacing: the state before a command whose
 * loss would be a big one, as undo is gone once another song is opened. Not when a version holds
 * the same already. Without the copy that command must not go on.
 */
export async function keepVersion(songDir: string, song: Song, now = Date.now()): Promise<void> {
  try {
    await writeVersion(songDir, song, now);
  } catch (error) {
    log.error('Could not keep the present state as a version', error);
    throw new UserError(
      'Could not keep the song as it is now, so nothing was changed. ' +
        'Free disk space and try again',
    );
  }
}

async function writeVersion(songDir: string, song: Song, now: number): Promise<void> {
  const versions = await listVersions(songDir);
  if (await isKept(songDir, versions, song)) return;
  const newest = versions[versions.length - 1];
  // The names count whole seconds: a second version of the same second takes the next one.
  const at = Math.max(now, newest ? newest.at + 1000 : now);
  const file = `song-${fileStamp(new Date(at))}.json`;
  await mkdir(join(songDir, 'versions'), { recursive: true });
  await writeFileAtomic(join(songDir, 'versions', file), songText(song));
  await dropOldest(songDir, versions.length + 1 - VERSIONS_KEPT, versions);
}

export interface VersionInfo {
  /** The stamp in its file name. */
  id: string;
  /** When it was saved, ISO. */
  at: string;
  tracks: number;
  clips: number;
  /** Up to the end of the last clip. */
  seconds: number;
}

/** What each version holds, newest first; one that does not open cannot be gone back to. */
export async function versionInfos(songDir: string): Promise<VersionInfo[]> {
  const infos: VersionInfo[] = [];
  for (const { file, at } of (await listVersions(songDir)).reverse()) {
    try {
      const song = await readVersion(songDir, file);
      const clips = song.tracks.flatMap((t) => t.clips);
      const end = Math.max(0, ...clips.map(clipEnd));
      infos.push({
        id: PATTERN.exec(file)![1]!,
        at: new Date(at).toISOString(),
        tracks: song.tracks.length,
        clips: clips.length,
        seconds: clean(beatsToSeconds(end, song.tempo)),
      });
    } catch (error) {
      log.warn(`Version ${file} does not open, so it is not listed`, error);
    }
  }
  return infos;
}

/** The song as version `id` holds it. */
export async function openVersion(songDir: string, id: string): Promise<Song> {
  // Only a name from the folder is ever opened: an id cannot reach outside it.
  const wanted = (await listVersions(songDir)).find((v) => PATTERN.exec(v.file)?.[1] === id);
  if (!wanted) {
    throw new UserError('That version is not in this song any more: open the list again');
  }
  try {
    return await readVersion(songDir, wanted.file);
  } catch (error) {
    log.warn(`Version ${wanted.file} does not open`, error);
    throw new UserError('That version is damaged and cannot be opened');
  }
}

export interface Rescue {
  song: Song;
  /** `versions/song-….json` that was opened. */
  version: string;
  /** Where the damaged song.json was kept (`song.damaged-<stamp>.json`); null if there was none. */
  damagedCopy: string | null;
}

/**
 * song.json of `songDir` cannot be opened: finds the newest version that loads, keeps the damaged
 * song.json beside it under a name that says so (never over an existing file), then writes the
 * version as song.json. Null when no version loads; then nothing is touched.
 */
export async function rescueSong(songDir: string, now = Date.now()): Promise<Rescue | null> {
  const versions = await listVersions(songDir);
  for (const v of versions.reverse()) {
    const song = await readVersion(songDir, v.file).catch(() => null);
    if (!song) continue;
    // The copy is on disk before song.json is replaced: a crash in between loses neither.
    const damagedCopy = await keepDamaged(songDir, now);
    await writeSong(songDir, song);
    return { song, version: `versions/${v.file}`, damagedCopy };
  }
  return null;
}

async function keepDamaged(songDir: string, now: number): Promise<string | null> {
  const base = `song.damaged-${fileStamp(new Date(now))}`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}.json` : `${base}-${n}.json`;
    try {
      await copyFile(join(songDir, SONG_FILE), join(songDir, name), constants.COPYFILE_EXCL);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (code === 'ENOENT') return null;
      throw error;
    }
    const fh = await open(join(songDir, name), 'r');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
    return name;
  }
}
