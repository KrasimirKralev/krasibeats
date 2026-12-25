import { expect, openApp, test } from './helpers.ts';

test('REMOVE TRACK in the header menu removes it in one step; Ctrl+Z brings it back', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const target = core.song.tracks.find((t) => t.name === 'DOUBLE');
  if (!target) throw new Error('no DOUBLE');
  const menu = page.getByRole('combobox', { name: 'DOUBLE input' });
  await expect(menu.locator('option').last()).toHaveText('REMOVE TRACK');
  await menu.selectOption({ label: 'REMOVE TRACK' });
  expect((await core.waitFor('track.remove')).args).toEqual({ trackId: target.id });
  await expect(page.locator('.toast')).toHaveText('DOUBLE deleted · CTRL+Z brings it back');
  await expect(page.locator('.hd')).toHaveCount(4);
  await expect(page.getByRole('combobox', { name: 'DOUBLE input' })).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await core.waitFor('undo');
  await expect(page.locator('.hd')).toHaveCount(5);
  await expect(page.getByRole('combobox', { name: 'DOUBLE input' })).toHaveValue('none');
  expect(core.edits().map((c) => c.name)).toEqual(['track.remove', 'undo']);
});

test('a track’s closed input list: a letter does nothing, an arrow opens it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const list = page.getByRole('combobox', { name: 'RHYTHM input' });
  const isOpen = () => list.evaluate((el) => el.matches(':open'));
  await expect(list).toHaveValue('in1');
  // Opened with the mouse and left with Esc, the list keeps the focus. A browser takes a letter
  // there for the entry that begins with it (R: REMOVE TRACK, N: NO INPUT) and an arrow for the
  // next one, and the window sent either at once.
  await list.click();
  await expect.poll(isOpen).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(isOpen).toBe(false);
  await expect(list).toBeFocused();
  for (const key of ['r', 'Shift+R', 'n', 'i']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect(core.edits()).toEqual([]);
  await expect(list).toHaveValue('in1');
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowRight', 'End', 'Enter', 'Space']) {
    await page.keyboard.press(key);
    await expect.poll(isOpen, `${key} opens it`).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(isOpen).toBe(false);
  }
  expect(core.edits()).toEqual([]);
  // The keys choose in the open list, where the choice is seen before Enter takes it.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('track.setInput')).args).toEqual({ trackId: 't1', input: 'in2' });
});

test('a track that is recording is not removed: the core says why', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(page.locator('.t-rec')).toContainText(/recording/i);
  const menu = page.getByRole('combobox', { name: 'VOCALS input' });
  await menu.selectOption({ label: 'REMOVE TRACK' });
  await core.waitFor('track.remove');
  await expect(page.locator('.toast')).toContainText(
    'That track is recording; stop recording first',
  );
  await expect(page.locator('.hd')).toHaveCount(5);
  await expect(menu).toHaveValue('in2');
});

test('a track that arrives late leaves the choice to the track clicked meanwhile', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  core.holdCommand('track.add', true);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await core.waitFor('track.add');
  await page.locator('[data-track-name="t1"]').click();
  core.holdCommand('track.add', false);
  await expect(page.locator('.hd')).toHaveCount(6);
  await page.waitForTimeout(300);
  await expect(page.locator('.hd.selected')).toHaveCount(1);
  await expect(page.locator('.hd.selected')).toContainText('RHYTHM');
});
