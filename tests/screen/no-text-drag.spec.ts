// A field report: the controls seemed not to respond. Once any text in the window was
// selected (Ctrl+A, or a press-and-drag on a track header), Chrome turned the next press inside
// that selection into a native text drag. That cancels the pointer, so clip, track, tempo and
// header-volume drags sent nothing until a click somewhere dropped the selection.
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';
import type { Locator, Page } from '@playwright/test';

const centre = async (loc: Locator): Promise<[number, number]> => {
  const b = await loc.boundingBox();
  if (!b) throw new Error('not on screen');
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const selectedText = (page: Page) => page.evaluate(() => String(document.getSelection()));
/** A selection over the whole window, however it came about. */
const selectEverything = (page: Page) =>
  page.evaluate(() => document.getSelection()?.selectAllChildren(document.body));

test('a press and drag across the track headers selects no text', async ({ page, core }) => {
  await openApp(page, core);
  const hd = await page.locator('.hd').first().boundingBox();
  if (!hd) throw new Error('no header');
  // Free header surface, between the buttons and the dB readout.
  await page.mouse.move(hd.x + 170, hd.y + 50);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(hd.x + 170 + i * 4, hd.y + 50 + i * 20);
  expect(await selectedText(page)).toBe('');
  await page.mouse.up();
  expect(await selectedText(page)).toBe('');
});

test('a double-click on a mixer readout selects no text', async ({ page, core }) => {
  await openApp(page, core);
  const strip = page.getByRole('group', { name: 'LEAD channel' });
  await strip.locator('.sdb').dblclick();
  await strip.locator('.sname').dblclick();
  expect(await selectedText(page)).toBe('');
});

test('Ctrl+A selects every clip of the song, not the text of the window', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const clips = await page.locator('.clip').count();
  expect(clips).toBeGreaterThan(1);
  await page.keyboard.press('Control+a');
  expect(await selectedText(page)).toBe('');
  await expect(page.locator('.clip.sel')).toHaveCount(clips);
  await page.keyboard.press('Escape');
  await expect(page.locator('.clip.sel')).toHaveCount(0);
});

test.describe('with text selected in the window', () => {
  test('the volume readout on a track header still answers a drag', async ({ page, core }) => {
    await openApp(page, core);
    await selectEverything(page);
    const at = await centre(page.locator('.hdb').first());
    await drag(page, at, [at[0], at[1] - 30], 6);
    const cmd = await core.waitFor('track.setVolume');
    expect(cmd.args.trackId).toBe('t1');
    expect(core.edits().filter((c) => c.name === 'track.setVolume')).toHaveLength(1);
  });

  test('a clip still moves', async ({ page, core }) => {
    await openApp(page, core);
    await selectEverything(page);
    const clip = await page.locator('.clip').first().boundingBox();
    if (!clip) throw new Error('no clip');
    await drag(page, [clip.x + 20, clip.y + 6], [clip.x + 82, clip.y + 6], 8);
    await core.waitFor('clip.move');
  });

  test('a track still moves by its name', async ({ page, core }) => {
    await openApp(page, core);
    await selectEverything(page);
    const name = await page.locator('.hname', { hasText: 'VOCALS' }).boundingBox();
    const head = await page.locator('.headcol').boundingBox();
    if (!name || !head) throw new Error('no header');
    await drag(page, [name.x + 20, name.y + 8], [name.x + 20, head.y + 4], 12);
    expect((await core.waitFor('track.move')).args).toEqual({ trackId: 't99', toIndex: 0 });
  });

  test('the tempo still answers a drag', async ({ page, core }) => {
    await openApp(page, core);
    await selectEverything(page);
    const at = await centre(page.locator('.t-tempo'));
    await drag(page, at, [at[0], at[1] - 40], 6);
    await core.waitFor('song.setTempo');
  });

  test('a time selection can still be drawn in a lane', async ({ page, core }) => {
    await openApp(page, core);
    await selectEverything(page);
    // 30 px into the fifth lane: at 1000 px high the strip under the song covers its lower part.
    const y = await laneY(page, 4, 30);
    await drag(page, [await beatX(page, 70), y], [await beatX(page, 78), y], 6);
    await expect(page.locator('.selrect')).toHaveCount(1);
  });
});

test('text in a field can still be selected and replaced', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.hname', { hasText: 'RHYTHM' }).dblclick();
  const field = page.getByRole('textbox', { name: 'Track name' });
  await field.press('Control+a');
  await field.pressSequentially('LEAD');
  await field.press('Enter');
  expect((await core.waitFor('track.rename')).args).toEqual({ trackId: 't1', name: 'LEAD' });
});

test("the agent's words can still be selected, to copy them", async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  const input = page.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27 on katana');
  await input.press('Enter');
  const mine = page.locator('.agent .me').first();
  await expect(mine).toBeVisible();
  await mine.click({ clickCount: 3 });
  expect(await selectedText(page)).toContain('tighten bars 25-27 on katana');
});
