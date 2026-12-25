import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

it('opening a song clears what a crash left of an export, an import or a join, and only that', async () => {
  const { songDir } = h.core;
  const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const put = async (name: string, when?: Date) => {
    const path = join(songDir, name);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, 'x');
    if (when) await utimes(path, when, when);
  };
  await put('exports/.render-20260101-101010-abcdef/01 GUITAR.wav', lastWeek);
  await utimes(join(songDir, 'exports/.render-20260101-101010-abcdef'), lastWeek, lastWeek);
  await put('exports/.render-20260101-101011-abcdef.wav', lastWeek);
  await put('exports/.render-20260101-101011-abcdef-out.mp3', lastWeek);
  await put('audio/.import-01234567.wav', lastWeek);
  await put('audio/guitar-joined-20260101-101010.wav.tmp-01234567', lastWeek);
  // Of an export that began since the core started: it may still run.
  await put('exports/.render-20260108-101010-abcdef/01 GUITAR.wav');
  // The player's own, however old.
  const own = [
    'audio/guitar-joined-20260101-101010.wav',
    'audio/guitar-take-1-20260101-101010.wav',
    'exports/.notes.txt',
    'exports/New Song-20260101-101010-stems/01 GUITAR.wav',
    'exports/New Song-20260101-101010.mp3',
  ];
  for (const name of own) await put(name, lastWeek);

  const left = async () => {
    const names = await readdir(songDir, { recursive: true });
    return names.filter((name) => /^(audio|exports)\//.test(name)).sort();
  };
  await h.run('song.new', { name: 'Other' });
  await h.run('song.open', { path: songDir });
  await expect
    .poll(left, { timeout: 5000 })
    .toEqual([
      'audio/guitar-joined-20260101-101010.wav',
      'audio/guitar-take-1-20260101-101010.wav',
      'exports/.notes.txt',
      'exports/.render-20260108-101010-abcdef',
      'exports/.render-20260108-101010-abcdef/01 GUITAR.wav',
      'exports/New Song-20260101-101010-stems',
      'exports/New Song-20260101-101010-stems/01 GUITAR.wav',
      'exports/New Song-20260101-101010.mp3',
    ]);
});
