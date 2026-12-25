import { chmod, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../test/helpers.ts';
import { writeFileAtomic } from './atomic.ts';

let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('atomic');
});
afterAll(async () => {
  await chmod(dir, 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

describe('writeFileAtomic', () => {
  it('replaces by rename: an open reader keeps the old content, no temp left', async () => {
    const path = join(dir, 'song.json');
    await writeFile(path, 'old');
    const before = (await stat(path)).ino;
    const reader = await open(path, 'r');
    await writeFileAtomic(path, 'new content');
    expect(await reader.readFile('utf8')).toBe('old');
    await reader.close();
    expect(await readFile(path, 'utf8')).toBe('new content');
    expect((await stat(path)).ino).not.toBe(before);
    expect((await readdir(dir)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  it('a failed write leaves the previous file intact', async () => {
    const sub = join(dir, 'locked');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(sub);
    const path = join(sub, 'song.json');
    await writeFile(path, '{"ok":true}');
    await chmod(sub, 0o500);
    await expect(writeFileAtomic(path, '{"half":')).rejects.toThrow();
    await chmod(sub, 0o700);
    expect(await readFile(path, 'utf8')).toBe('{"ok":true}');
    expect((await readdir(sub)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });
});
