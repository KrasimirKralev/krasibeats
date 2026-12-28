import { B1_PLACE, beatX, expect, laneY, meanwhile, openApp, test } from './helpers.ts';

/** Screen x of the ruler's label for a 1-based bar. */
const barLabelX = async (page: import('@playwright/test').Page, bar: number) => {
  const label = page.locator('.ruler .bnum').filter({ hasText: new RegExp(`^${bar}$`) });
  const box = await label.boundingBox();
  if (!box) throw new Error(`no label for bar ${bar}`);
  return box.x;
};

test('the time signature next to the tempo: 9/8 and 6/8 move the bars and the drum grid', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const sig = page.getByRole('button', { name: /^Time signature/ });
  await expect(sig).toHaveText(/4\/4/);
  await sig.click();
  const num = page.getByRole('spinbutton', { name: 'Beats per bar' });
  const den = page.getByRole('combobox', { name: 'Beat note value' });
  await expect(num).toBeFocused();
  await expect(num).toHaveValue('4');
  await expect(den.locator('option')).toHaveText(['2', '4', '8', '16']);
  await num.fill('9');
  await den.selectOption('8');
  await den.press('Enter');
  expect((await core.waitFor('song.setTimeSig')).args).toEqual({ num: 9, den: 8 });
  await expect(sig).toHaveText(/9\/8/);
  // 9/8 is 4.5 quarter notes to the bar: bar 16 starts at beat 67.5.
  const lanes = await page.locator('.lanes').boundingBox();
  if (!lanes) throw new Error('no lanes');
  expect(Math.round(await barLabelX(page, 16))).toBe(
    Math.round(lanes.x + (67.5 - B1_PLACE.start) * B1_PLACE.pxPerBeat + 5),
  );
  // The drum grid draws a bar line every 18 sixteenths, where the song has them: the clip starts at
  // beat 80, and bar 19 at 81.
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  const cell = (col: number) => page.locator(`.drums [data-drum="kick"][data-col="${col}"]`);
  await expect(cell(3)).toHaveClass(/\bbar\b/);
  await expect(cell(21)).toHaveClass(/\bbar\b/);
  await expect(cell(15)).not.toHaveClass(/\bbar\b/);
  await expect(page.locator('.dbar').nth(1)).toHaveText('19');

  await sig.click();
  await num.fill('6');
  await num.press('Enter');
  expect((await core.waitFor('song.setTimeSig', 2)).args).toEqual({ num: 6, den: 8 });
  await expect(sig).toHaveText(/6\/8/);
  // Bars of three beats: 28 starts at 81, 29 at 84.
  await expect(cell(15)).toHaveClass(/\bbar\b/);
  await expect(cell(21)).not.toHaveClass(/\bbar\b/);
  expect(Math.round(await barLabelX(page, 24))).toBe(
    Math.round(lanes.x + (69 - B1_PLACE.start) * B1_PLACE.pxPerBeat + 5),
  );
});

test('Esc cancels the time signature; a refusal keeps the old one', async ({ page, core }) => {
  await openApp(page, core);
  // A selected clip: the Esc that cancels the editor must not also clear it.
  await page.mouse.click(await beatX(page, 100), await laneY(page, 2, 50));
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);
  const sig = page.getByRole('button', { name: /^Time signature/ });
  await sig.click();
  const num = page.getByRole('spinbutton', { name: 'Beats per bar' });
  await num.fill('3');
  await num.press('Escape');
  await expect(num).toHaveCount(0);
  await expect(sig).toHaveText(/4\/4/);
  await expect(sig).toBeFocused();
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);
  expect(core.edits()).toEqual([]);

  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(page.locator('.t-rec')).toContainText(/recording/i);
  await sig.click();
  await num.fill('3');
  await num.press('Enter');
  await core.waitFor('song.setTimeSig');
  await expect(page.locator('.toast')).toContainText(
    'Stop recording before changing the time signature',
  );
  await expect(sig).toHaveText(/4\/4/);
  expect(core.song.timeSig).toEqual([4, 4]);
});

test('a number being typed goes with its song when another one opens', async ({ page, core }) => {
  await openApp(page, core);
  await page.getByRole('button', { name: /^Time signature/ }).click();
  const num = page.getByRole('spinbutton', { name: 'Beats per bar' });
  await num.fill('7');
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await expect(num).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
});
