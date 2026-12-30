// The name of a recording that is made of others.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fileStamp } from '../model/time.ts';
import { freeJoinedFile } from './joined.ts';

const now = new Date(2026, 11, 15, 10, 11, 12);
const base = `audio/big-riff-joined-${fileStamp(now)}`;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kb-joined-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

it('is not that of a file that is there', async () => {
  await mkdir(join(dir, 'audio'));
  for (const file of [`${base}.wav`, `${base}-2.wav`]) await writeFile(join(dir, file), '');
  expect(await freeJoinedFile(dir, 'Big Riff', now)).toBe(`${base}-3.wav`);
});

it('is given out once, also to two that ask before either of them has written', async () => {
  const names = await Promise.all([1, 2, 3].map(() => freeJoinedFile(dir, 'Big Riff', now)));
  expect(names.sort()).toEqual([`${base}-2.wav`, `${base}-3.wav`, `${base}.wav`]);
});
