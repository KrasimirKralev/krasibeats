// The two styles, Cream and Night; autosave (≤ 2 s) and versions (≥ 60 s apart, 20 kept),
// without waiting a minute: versions are spaced by the newest file's stamp, so the test ages it.
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileStamp, parseFileStamp } from '../../core/src/model/time.ts';
import { expect, openWindow, test } from './fixture.ts';
import { sleep, until } from './stack.ts';

const BG = {
  cream: 'rgb(255, 246, 229)',
  night: 'rgb(31, 30, 27)',
};
const INK = {
  cream: 'rgb(17, 17, 17)',
  night: 'rgb(207, 199, 183)',
};

test('Cream and Night switch the look, stay after a restart, leave the song', async ({ stack }) => {
  const { songDir } = await stack.song();
  const songFile = join(songDir, 'song.json');
  const mtime = statSync(songFile).mtimeMs;
  const rev = (await stack.waitEvent('hello')).rev;
  const screen = await openWindow(stack);
  let page = screen.page;
  const bg = () => page.locator('.app').evaluate((el) => getComputedStyle(el).backgroundColor);
  const ink = () =>
    page
      .locator('.hd')
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopColor);
  await expect(page.locator('body')).toHaveClass(/style-cream/);
  expect(await bg()).toBe(BG.cream);
  expect(await ink()).toBe(INK.cream);
  const styles = () => page.getByRole('group', { name: 'Style' });
  // Two styles and no third (Paper was taken out).
  await expect(styles().getByRole('button')).toHaveText(['CREAM', 'NIGHT']);

  await styles().getByRole('button', { name: 'NIGHT' }).click();
  await expect(page.locator('body')).toHaveClass(/style-night/);
  await expect(styles().getByRole('button', { name: 'NIGHT' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await bg()).toBe(BG.night);
  expect(await ink()).toBe(INK.night);

  // Closed and opened again: still Night.
  await stack.closeWindow();
  page = await stack.launchWindow();
  await expect(page.locator('body')).toHaveClass(/style-night/);
  expect(await bg()).toBe(BG.night);
  await expect(styles().getByRole('button', { name: 'NIGHT' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // And back: Cream is the look it started with.
  await styles().getByRole('button', { name: 'CREAM' }).click();
  await expect(page.locator('body')).toHaveClass(/style-cream/);
  expect(await bg()).toBe(BG.cream);
  expect(await ink()).toBe(INK.cream);
  await styles().getByRole('button', { name: 'NIGHT' }).click();
  await expect(page.locator('body')).toHaveClass(/style-night/);

  // A look is not a song edit: no command, no save.
  await sleep(2500);
  expect(statSync(songFile).mtimeMs).toBe(mtime);
  const latest = stack.events.filter((e) => e.type === 'song').at(-1)?.data.rev;
  expect(latest).toBe(rev);
  expect(stack.consoleLines).toEqual([]);
});

test('autosave within 2 s, versions every ≥ 60 s, newest 20 kept', async ({ stack }) => {
  const { songDir } = await stack.song();
  const versionsDir = join(songDir, 'versions');
  const versions = () => stack.files(versionsDir).filter((f) => /^song-\d{8}-\d{6}\.json$/.test(f));
  const songText = () => readFileSync(join(songDir, 'song.json'), 'utf8');
  const screen = await openWindow(stack);
  const page = screen.page;
  expect(versions()).toEqual([]);

  // An edit by hand reaches song.json on disk within 2 s (and SAVED shows again).
  const tracks = (await stack.songOnDisk()).tracks.length;
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await until(
    async () => (await stack.songOnDisk()).tracks.length === tracks + 1,
    'the new track on disk',
    4000,
    25,
  );
  const took = Date.now() - t0;
  expect(took).toBeLessThan(2000);
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
  // The first save also made the first version, a copy of what was saved.
  await until(() => versions().length === 1, 'the first version');
  const first = versions()[0]!;
  expect(readFileSync(join(versionsDir, first), 'utf8')).toBe(songText());

  // Another edit seconds later: saved, but no second version (they are ≥ 60 s apart).
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await stack.diskSong((s) => s.tracks.length === tracks + 2, 'the second new track');
  await sleep(500);
  expect(versions()).toEqual([first]);

  // Age the newest version by 61 s: the next save makes a new one.
  const aged = `song-${fileStamp(new Date(parseFileStamp(first.slice(5, 20)) - 61_000))}.json`;
  renameSync(join(versionsDir, first), join(versionsDir, aged));
  await page.getByRole('button', { name: 'Add a drum track' }).click();
  await stack.diskSong((s) => s.tracks.length === tracks + 3, 'the drum track');
  await until(() => versions().length === 2, 'a second version');
  const newest = versions().at(-1)!;
  expect(newest).not.toBe(aged);
  expect(readFileSync(join(versionsDir, newest), 'utf8')).toBe(songText());

  // 25 versions on disk, the newest an hour ago: the next save keeps the newest 20.
  for (let h = 2; h <= 24; h++) {
    const stamp = fileStamp(new Date(Date.now() - h * 3_600_000));
    writeFileSync(join(versionsDir, `song-${stamp}.json`), '{}');
  }
  renameSync(
    join(versionsDir, newest),
    join(versionsDir, `song-${fileStamp(new Date(Date.now() - 3_600_000))}.json`),
  );
  const before = versions();
  expect(before.length).toBe(25);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Song name' }).fill('Kept Twenty');
  await page.getByRole('textbox', { name: 'Song name' }).press('Enter');
  await stack.diskSong((s) => s.name === 'Kept Twenty', 'the rename');
  // A name alone is nothing to go back to: no version for it, and none goes.
  await sleep(500);
  expect(versions()).toEqual(before);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await stack.diskSong((s) => s.tracks.length === tracks + 4, 'one more track');
  await until(() => versions().length === 20 && versions().at(-1) !== before.at(-1), '20 versions');
  const kept = versions();
  // The oldest went; the newest is the save just made.
  expect(kept.slice(0, 19)).toEqual(before.slice(-19));
  expect(JSON.parse(readFileSync(join(versionsDir, kept.at(-1)!), 'utf8')).name).toBe(
    'Kept Twenty',
  );
  // Atomic writes leave no temp files behind.
  expect(stack.files(songDir).filter((f) => f.includes('.tmp'))).toEqual([]);
});
