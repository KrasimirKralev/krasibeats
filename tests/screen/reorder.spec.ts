import { drag, expect, openApp, test } from './helpers.ts';

/** Track names top to bottom, as the page shows them. */
const names = (page: import('@playwright/test').Page) =>
  page.locator('.hd .hname').allTextContents();

test('drag a track by its name down to a new place', async ({ page, core }) => {
  await openApp(page, core);
  expect(await names(page)).toEqual(['RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS']);
  const name = await page.locator('.hname', { hasText: 'RHYTHM' }).boundingBox();
  const head = await page.locator('.headcol').boundingBox();
  if (!name || !head) throw new Error('no header');
  const from: [number, number] = [name.x + name.width / 2, name.y + name.height / 2];
  // Below LEAD: the line between rows 3 and 4 (slot 3).
  await page.mouse.move(...from);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++)
    await page.mouse.move(from[0], from[1] + ((head.y + 3 * 85 + 6 - from[1]) * i) / 10);
  await expect(page.locator('.reorderline')).toBeVisible();
  await page.mouse.up();
  const cmd = await core.waitFor('track.move');
  expect(cmd.args).toEqual({ trackId: 't1', toIndex: 2 });
  await expect.poll(() => names(page)).toEqual(['DOUBLE', 'LEAD', 'RHYTHM', 'DRUMS', 'VOCALS']);
  expect(core.edits().filter((c) => c.name === 'track.move')).toHaveLength(1);
});

test('drag a track by its name up to the top', async ({ page, core }) => {
  await openApp(page, core);
  const name = await page.locator('.hname', { hasText: 'VOCALS' }).boundingBox();
  const head = await page.locator('.headcol').boundingBox();
  if (!name || !head) throw new Error('no header');
  await drag(page, [name.x + 20, name.y + 8], [name.x + 20, head.y + 4], 12);
  const cmd = await core.waitFor('track.move');
  expect(cmd.args).toEqual({ trackId: 't99', toIndex: 0 });
  await expect.poll(() => names(page)).toEqual(['VOCALS', 'RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS']);
});

test('a click on the name selects the track and sends nothing', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.hname', { hasText: 'DRUMS' }).click();
  await expect(page.locator('.hd.selected .hname')).toHaveText('DRUMS');
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
});

test('Alt+Down on a focused name moves the track for keyboard users', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.hname', { hasText: 'DOUBLE' }).focus();
  await page.keyboard.press('Alt+ArrowDown');
  expect((await core.waitFor('track.move')).args).toEqual({ trackId: 't3', toIndex: 2 });
});

test('drag a track by any free part of its header, not only its name', async ({ page, core }) => {
  await openApp(page, core);
  const hd = await page.locator('.hd').first().boundingBox();
  const head = await page.locator('.headcol').boundingBox();
  if (!hd || !head) throw new Error('no header');
  // Free header surface, between the buttons and the dB readout.
  const last = await page.getByRole('button', { name: 'Bass for RHYTHM' }).boundingBox();
  if (!last) throw new Error('no BASS button');
  const from: [number, number] = [last.x + last.width + 5, hd.y + 50];
  await page.mouse.move(...from);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++)
    await page.mouse.move(from[0], from[1] + ((head.y + 3 * 85 + 6 - from[1]) * i) / 10);
  await expect(page.locator('.reorderline')).toBeVisible();
  await page.mouse.up();
  expect((await core.waitFor('track.move')).args).toEqual({ trackId: 't1', toIndex: 2 });
  await expect.poll(() => names(page)).toEqual(['DOUBLE', 'LEAD', 'RHYTHM', 'DRUMS', 'VOCALS']);
  expect(await page.evaluate(() => String(document.getSelection()))).toBe('');
});

test('a drag that starts on a header button moves nothing, and the buttons still work', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const mute = page.getByRole('button', { name: 'Mute RHYTHM' }).first();
  const b = await mute.boundingBox();
  if (!b) throw new Error('no mute button');
  await drag(page, [b.x + b.width / 2, b.y + b.height / 2], [b.x + b.width / 2, b.y + 200], 10);
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
  await expect(page.locator('.reorderline')).toHaveCount(0);

  await mute.click();
  expect((await core.waitFor('track.mute')).args).toEqual({ trackId: 't1', on: true });
  await page.getByRole('button', { name: 'Solo RHYTHM' }).first().click();
  expect((await core.waitFor('track.solo')).args).toEqual({ trackId: 't1', on: true });
  await page.getByRole('button', { name: 'Arm RHYTHM for recording' }).click();
  await core.waitFor('track.arm');
  await page.getByRole('combobox', { name: 'RHYTHM input' }).selectOption('in2');
  expect((await core.waitFor('track.setInput')).args).toEqual({ trackId: 't1', input: 'in2' });
  expect(core.edits().filter((c) => c.name === 'track.move')).toEqual([]);
});

test('a double-click on the name still renames after the header became the handle', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.locator('.hname', { hasText: 'DRUMS' }).dblclick();
  const field = page.getByRole('textbox', { name: 'Track name' });
  await field.fill('KIT');
  await field.press('Enter');
  expect((await core.waitFor('track.rename')).args.name).toBe('KIT');
});

test('a press on a header that leaves it in one jump is not a reorder waiting to happen', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const hd = await page.locator('.hd').first().boundingBox();
  const lanes = await page.locator('.lanes').boundingBox();
  if (!hd || !lanes) throw new Error('no header');
  await page.mouse.move(hd.x + 170, hd.y + 50);
  await page.mouse.down();
  // One jump out of the header column: the column sees no move and no release.
  await page.mouse.move(lanes.x + 300, hd.y + 50, { steps: 1 });
  await page.mouse.up();
  // Back over the headers, three rows down, with no button held, then a click there.
  await page.mouse.move(hd.x + 170, hd.y + 50 + 3 * 85, { steps: 6 });
  await expect(page.locator('.reorderline')).toHaveCount(0);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(core.edits().filter((c) => c.name === 'track.move')).toEqual([]);
});
