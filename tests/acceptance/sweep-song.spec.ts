// Sweep, the song menu: NEW SONG and OPEN SONG on the real window with the real core; the
// song-file notice and its OK.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, openWindow, test } from './fixture.ts';
import { expectQuiet, snap, track } from './sweep-kit.ts';
import { until } from './stack.ts';

test('NEW SONG makes an empty song and opens it; OPEN SONG lists both and opens the first', async ({
  stack,
}) => {
  const first = await snap(stack);
  await stack.cmd('song.rename', { name: 'Sweep One' });
  await stack.placeTone(track(first.song, 'GUITAR').id, 4, 4);
  const { songDir: firstDir } = await stack.song();
  const screen = await openWindow(stack);
  const page = screen.page;
  const songName = page.locator('.songname');
  await expect(songName).toContainText('SWEEP ONE');

  await songName.click();
  await page.getByRole('menuitem', { name: 'New song' }).click();
  const field = page.getByRole('textbox', { name: 'New song name' });
  await field.fill('Sweep Two');
  await page.getByRole('button', { name: 'Create' }).click();
  const made = await until(async () => {
    const s = await stack.song();
    return s.song.name === 'Sweep Two' ? s : null;
  }, 'the new song open');
  expect(made.songDir).not.toBe(firstDir);
  expect(made.song.tracks.map((t) => t.name)).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  expect(made.song.tracks.every((t) => t.clips.length === 0)).toBe(true);
  expect((await snap(stack)).undo).toEqual([]);
  await expect(songName).toContainText('SWEEP TWO');
  await expect(page.locator('.clip')).toHaveCount(0);

  await songName.click();
  await page.getByRole('menuitem', { name: 'Open song' }).click();
  const one = page.getByRole('menuitem', { name: /^Sweep One/ });
  const two = page.getByRole('menuitem', { name: /^Sweep Two/ });
  await expect(one).toBeVisible();
  // The open one is marked.
  await expect(two).toHaveClass(/\bhot\b/);
  await expect(one).not.toHaveClass(/\bhot\b/);
  await one.click();
  const back = await until(async () => {
    const s = await stack.song();
    return s.songDir === firstDir ? s : null;
  }, 'the first song open again');
  expect(back.song.name).toBe('Sweep One');
  expect(track(back.song, 'GUITAR').clips).toHaveLength(1);
  await expect(songName).toContainText('SWEEP ONE');
  await expect(page.locator('.clip')).toHaveCount(1);
  await expectQuiet(stack, screen);
});

test('song.json damaged while the core was down: the window says so; OK closes the notice', async ({
  stack,
}) => {
  await stack.cmd('song.rename', { name: 'Sweep One' });
  const { songDir } = await stack.song();
  // The first save keeps a version: what the rescue opens.
  await until(() => {
    const dir = join(songDir, 'versions');
    return existsSync(dir) && readdirSync(dir).length > 0;
  }, 'a saved version');
  const screen = await openWindow(stack);
  const page = screen.page;

  const port = stack.port;
  await stack.killCore();
  writeFileSync(join(songDir, 'song.json'), '{ "name": "Sweep One", "tracks": [');
  await stack.startCore({ port });

  const notice = page.getByRole('alert').filter({ hasText: 'File problem' });
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(notice).toContainText('Could not open "Sweep One"');
  await expect(notice).toContainText('Opened its last saved version');
  const back = await stack.song();
  expect(back.songDir).toBe(songDir);
  expect(back.song.name).toBe('Sweep One');
  expect(readdirSync(songDir).some((f) => f.startsWith('song.damaged-'))).toBe(true);

  await notice.getByRole('button', { name: 'OK, close this notice' }).click();
  await expect(notice).toHaveCount(0);
  // The killed core cut the window's event stream mid-chunk: that line is the kill, not a fault.
  await expectQuiet(stack, screen, [/ERR_INCOMPLETE_CHUNKED_ENCODING/]);
});
