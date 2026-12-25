import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { listVersions, maybeSaveVersion, VERSIONS_KEPT } from './versions.ts';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('versions');
  await mkdir(join(dir, 'versions'));
  await writeFile(join(dir, 'song.json'), '{"v":1}');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('versions', () => {
  it('copies only when the newest version is 60 s old or more, keeps the newest 20', async () => {
    const t0 = new Date(2026, 11, 15, 10, 0, 0).getTime();
    expect(await maybeSaveVersion(dir, t0)).toBe('song-20261215-100000.json');
    expect(await maybeSaveVersion(dir, t0 + 30_000)).toBeNull();
    expect(await maybeSaveVersion(dir, t0 + 59_999)).toBeNull();
    expect(await maybeSaveVersion(dir, t0 + 60_000)).toBe('song-20261215-100100.json');
    for (let i = 2; i < 30; i++) await maybeSaveVersion(dir, t0 + i * 61_000);
    const files = (await readdir(join(dir, 'versions'))).sort();
    expect(files).toHaveLength(VERSIONS_KEPT);
    const listed = await listVersions(dir);
    expect(listed[listed.length - 1]!.at).toBe(t0 + 29 * 61_000);
    // 30 copies made, the 10 oldest pruned: the oldest kept is the 11th (t0 + 10·61 s).
    expect(files[0]).toBe('song-20261215-101010.json');
  });
});
