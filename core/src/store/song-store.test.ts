import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { createSong } from '../model/song-factory.ts';
import {
  createSongFolder,
  folderName,
  listSongs,
  readSong,
  songDirFromPath,
  writeSong,
} from './song-store.ts';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('store');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('song folders', () => {
  it.each([
    ['../../evil', 'evil'],
    ['..', 'New Song'],
    ['a/b\\c', 'a b c'],
    ['x\u0000y', 'x y'],
    ['/etc/passwd', 'etc passwd'],
    ['   ', 'New Song'],
  ])('folder name for %j stays a plain name (%j)', (name, expected) => {
    expect(folderName(name)).toBe(expected);
  });

  it.each([
    ['Latin', 'k'.repeat(100), 'k'.repeat(100)],
    ['Cyrillic', 'ж'.repeat(100), 'ж'.repeat(100)],
    ['Japanese', '曲'.repeat(100), '曲'.repeat(66)],
    ['with a sign at the cut', `${'曲'.repeat(66)}🎸`, '曲'.repeat(66)],
  ])('a long name (%s) is cut only where a file name has no room, never in a letter', (_, a, b) => {
    expect(folderName(a)).toBe(b);
  });

  it('creates folders inside the songs dir only, numbering duplicates', async () => {
    const songs = join(dir, 'songs');
    const a = await createSongFolder(songs, '../../evil');
    const b = await createSongFolder(songs, '../../evil');
    expect(a).toBe(join(songs, 'evil'));
    expect(b).toBe(join(songs, 'evil 2'));
    for (const sub of ['audio', 'versions', 'exports']) {
      await expect(
        import('node:fs/promises').then((fs) => fs.stat(join(a, sub))),
      ).resolves.toBeTruthy();
    }
  });

  it('saves atomically and loads back an equal song; lists songs newest first', async () => {
    const songs = join(dir, 'list');
    const first = await createSongFolder(songs, 'First');
    const second = await createSongFolder(songs, 'Second');
    const song = createSong('First');
    await writeSong(first, song);
    await new Promise((r) => setTimeout(r, 20));
    await writeSong(second, createSong('Second'));
    expect(await readSong(first)).toEqual(song);
    expect(songDirFromPath(join(first, 'song.json'))).toBe(first);
    const listed = await listSongs(songs);
    expect(listed.map((s) => s.name)).toEqual(['Second', 'First']);
    expect(listed[0]!.modified).toMatch(/^\d{4}-\d\d-\d\dT/);
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(first)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  it('refuses a missing or damaged song.json with a plain message', async () => {
    const broken = join(dir, 'broken');
    await mkdir(broken, { recursive: true });
    await expect(readSong(broken)).rejects.toThrow(/No song in/);
    await writeFile(join(broken, 'song.json'), '{not json');
    await expect(readSong(broken)).rejects.toThrow(/damaged/);
    // A path that leads through a file.
    await expect(readSong(join(broken, 'song.json'))).rejects.toThrow(/No song in/);
  });
});
