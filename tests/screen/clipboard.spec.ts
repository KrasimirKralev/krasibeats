// Ctrl+C and Ctrl+V beside other programs: what was copied last, here or there, is what is pasted.
import type { Page } from '@playwright/test';
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';
import { button, copiedElsewhere, field, LINK, panel, write } from './record-helpers.ts';

/** The strip with a clip's name: a press on it chooses the clip. */
const BAR = 20;
const NOTE = '1 clip copied in KrasiBeats';

const system = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const chooseClip = async (page: Page) =>
  page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
/** Where nothing is: the cursor goes there, and the hand is on the song. */
const clickSong = async (page: Page) =>
  page.mouse.click(await beatX(page, 70), await laneY(page, 1));

test('a link copied after a clip wins, a clip copied after that wins again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await chooseClip(page);
  await page.keyboard.press('Control+c');
  await copiedElsewhere(page, LINK);
  await clickSong(page);
  await page.keyboard.press('Control+v');
  await expect(field(page)).toHaveValue(LINK);
  expect(core.edits()).toEqual([]);
  await page.keyboard.press('Escape');

  await chooseClip(page);
  await page.keyboard.press('Control+c');
  // What a text field or another program gets from it says what was copied.
  await expect.poll(() => system(page)).toBe(NOTE);
  await clickSong(page);
  await page.keyboard.press('Control+v');
  expect((await core.waitFor('clip.paste')).args).toMatchObject({ trackId: 't3', at: 70 });
  await expect(panel(page)).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(core.edits()).toHaveLength(1);
});

test('text copied elsewhere after a clip does not lose the clip', async ({ page, core }) => {
  await openApp(page, core);
  await chooseClip(page);
  await page.keyboard.press('Control+c');
  await copiedElsewhere(page, 'a line of a letter');
  await clickSong(page);
  await page.keyboard.press('Control+v');
  await core.waitFor('clip.paste');
});

test('COPY in the menu and a stretch of time say it to the other programs too', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await copiedElsewhere(page, LINK);
  await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR), { button: 'right' });
  await page
    .getByRole('menu', { name: 'Edit' })
    .getByRole('menuitem', { name: /^COPY\b/ })
    .click();
  await expect.poll(() => system(page)).toBe(NOTE);

  await copiedElsewhere(page, LINK);
  const y = await laneY(page, 2);
  await drag(page, [await beatX(page, 98), y], [await beatX(page, 106), y]);
  await page.keyboard.press('Control+c');
  await core.waitFor('range.copy');
  await expect.poll(() => system(page)).toBe(NOTE);
});

test('an empty stretch copies nothing: what was there before is still there', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const copyNothing = async () => {
    const y = await laneY(page, 2);
    await drag(page, [await beatX(page, 66), y], [await beatX(page, 74), y]);
    const n = core.commands.filter((c) => c.name === 'range.copy').length;
    await page.keyboard.press('Control+c');
    await core.waitFor('range.copy', n + 1);
    await page.waitForTimeout(150);
  };
  await copiedElsewhere(page, LINK);
  await copyNothing();
  await clickSong(page);
  await page.keyboard.press('Control+v');
  await expect(field(page)).toHaveValue(LINK);
  await page.keyboard.press('Escape');

  await chooseClip(page);
  await page.keyboard.press('Control+c');
  await copyNothing();
  await clickSong(page);
  await page.keyboard.press('Control+v');
  expect((await core.waitFor('clip.paste')).args.clips).toHaveLength(1);
});

test('in the open panel Ctrl+V is for a link, never for clips', async ({ page, core }) => {
  await write(page, core);
  await chooseClip(page);
  await page.keyboard.press('Control+c');
  await button(page, 'A beat later').focus();
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(300);
  expect(core.edits().map((c) => c.name)).toEqual(['drums.fromRecord']);
  await copiedElsewhere(page, LINK);
  await page.keyboard.press('Control+v');
  await expect(field(page)).toHaveValue(LINK);
});

test('two quick Ctrl+V are two, also where the key brings no paste of the browser', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await chooseClip(page);
  await page.keyboard.press('Control+c');
  await clickSong(page);
  // On a keyboard with another letter in the place of V the key comes alone.
  await page.evaluate(() => {
    for (let i = 0; i < 2; i++) {
      const key = { code: 'KeyV', key: 'k', ctrlKey: true, bubbles: true, cancelable: true };
      document.body.dispatchEvent(new KeyboardEvent('keydown', key));
    }
  });
  await core.waitFor('clip.paste', 2);
  await page.waitForTimeout(300);
  expect(core.commands.filter((c) => c.name === 'clip.paste')).toHaveLength(2);
});

test('a held Ctrl+V pastes once', async ({ page, core }) => {
  await openApp(page, core);
  await chooseClip(page);
  await page.keyboard.press('Control+c');
  await clickSong(page);
  await page.keyboard.down('Control');
  for (let i = 0; i < 4; i++) await page.keyboard.down('v');
  await page.keyboard.up('v');
  await page.keyboard.up('Control');
  await core.waitFor('clip.paste');
  await page.waitForTimeout(300);
  expect(core.edits()).toHaveLength(1);
});
