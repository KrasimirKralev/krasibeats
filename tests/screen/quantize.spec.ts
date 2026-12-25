// QUANTIZE in the drum grid: the hits of the open clip go to the nearest lines of the grid that is
// chosen in its menu, as one command and one undo step.
import type { Page } from '@playwright/test';
import type { DrumClip, DrumId } from '../../core/src/model/types.ts';
import { beatX, expect, laneY, meanwhile, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

/** DRUMS TAKE 1, beats 80 to 96. */
const CLIP = 'c419';
type Hit = [beat: number, drum: DrumId, velocity: number];
/** A little off the lines, as a hand plays. */
const PLAYED: Hit[] = [
  [0.04, 'kick', 110],
  [0.52, 'hatClosed', 70],
  [1.7, 'snare', 100],
  [2.1, 'kick', 90],
];

const clip = (core: MockCore) =>
  core.song.tracks.flatMap((t) => t.clips).find((c) => c.id === CLIP) as DrumClip;
const hits = (core: MockCore) =>
  clip(core).notes.map((n): Hit => [Math.round(n.beat * 1000) / 1000, n.drum, n.velocity]);
// Exactly: the button at the foot is "Undo Quantize" afterwards.
const button = (page: Page) => page.getByRole('button', { name: 'Quantize', exact: true });
const menu = (page: Page) => page.getByRole('menu', { name: 'Quantize' });
const row = (page: Page, name: string) => menu(page).getByRole('menuitem', { name, exact: true });
const notice = (page: Page) => page.locator('.notice');
/** The words that are there now: a word goes by itself after 3 s, so waiting for none proves none. */
const words = (page: Page) => notice(page).allTextContents();

/** Opens the clip in the drum grid with these hits. */
async function open(page: Page, core: MockCore, list = PLAYED): Promise<void> {
  clip(core).notes = list.map(([beat, drum, velocity], i) => ({
    id: `n${i}`,
    beat,
    drum,
    velocity,
  }));
  await openApp(page, core);
  await page
    .locator(`.lanes .clip[data-clip-id="${CLIP}"]`)
    .dblclick({ position: { x: 60, y: 8 } });
  await expect(page.locator('.drums')).toBeVisible();
}

test('QUANTIZE puts the hits on the lines of the chosen grid, in one step, and says how many', async ({
  page,
  core,
}) => {
  await open(page, core);
  await button(page).click();
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    '1/4',
    '1/8',
    '1/8 TRIPLET',
    '1/16',
    '1/16 TRIPLET',
    '1/32',
  ]);
  await row(page, '1/8 TRIPLET').click();
  expect((await core.waitFor('drums.quantize')).args).toEqual({ clipId: CLIP, grid: '1/8T' });
  await expect(menu(page)).toHaveCount(0);
  await expect(notice(page)).toHaveText(
    'Quantized to 1/8 TRIPLET: 4 hits moved · CTRL+Z undoes it',
  );
  expect(hits(core)).toEqual([
    [0, 'kick', 110],
    [0.667, 'hatClosed', 70],
    [1.667, 'snare', 100],
    [2, 'kick', 90],
  ]);
  // The grid shows them where they are now: the kick in the ninth column of sixteenths.
  await expect(page.locator('.dcell[data-drum="kick"][data-col="8"]')).toHaveAttribute(
    'data-velocity',
    '90',
  );
  expect(core.edits().map((c) => c.name)).toEqual(['drums.quantize']);
});

test('Enter opens the menu on the grid that is shown, Enter again takes it; Esc closes only the menu', async ({
  page,
  core,
}) => {
  await open(page, core);
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(row(page, '1/16')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('.drums')).toBeVisible();
  await expect(button(page)).toBeFocused();
  expect(core.edits()).toEqual([]);

  await page.getByRole('group', { name: 'Grid' }).getByRole('button', { name: '1/8' }).click();
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(row(page, '1/8')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, '1/8 TRIPLET')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('drums.quantize')).args.grid).toBe('1/8');
  await expect(button(page)).toBeFocused();
});

test('a second press on QUANTIZE closes its menu, and so does a press elsewhere', async ({
  page,
  core,
}) => {
  await open(page, core);
  await button(page).click();
  await expect(menu(page)).toBeVisible();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
  await button(page).click();
  await expect(menu(page)).toHaveCount(0);
  await page.waitForTimeout(200);
  await expect(menu(page)).toHaveCount(0);
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');

  await button(page).click();
  await expect(menu(page)).toBeVisible();
  await page.locator('.drums .ptitle .disp').click();
  await expect(menu(page)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('Delete in the menu takes no clip that is chosen behind it', async ({ page, core }) => {
  await open(page, core);
  await page.mouse.click(await beatX(page, 98), await laneY(page, 2, 18));
  const lead = page.locator('.lanes .clip[data-clip-id="c180"]');
  await expect(lead).toHaveClass(/sel/);
  await button(page).click();
  await expect(row(page, '1/16')).toBeFocused();
  for (const key of ['Delete', 'Backspace', 'Control+x']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect(core.edits()).toEqual([]);
  await expect(lead).toHaveClass(/sel/);
});

test('two hits of one drum that meet on a line: the louder one stays, and the words say so', async ({
  page,
  core,
}) => {
  await open(page, core, [
    [0.95, 'snare', 40],
    [1.04, 'snare', 110],
    [1.02, 'kick', 90],
  ]);
  await button(page).click();
  await row(page, '1/8').click();
  await expect(notice(page)).toHaveText(
    'Quantized to 1/8: 3 hits moved, 1 dropped where two met · CTRL+Z undoes it',
  );
  expect(new Set(hits(core).map(String))).toEqual(new Set(['1,snare,110', '1,kick,90']));
});

test('hits that sit on the lines: a word says so', async ({ page, core }) => {
  await open(page, core, [
    [0, 'kick', 100],
    [1.25, 'snare', 100],
  ]);
  await button(page).click();
  await row(page, '1/16').click();
  await expect(notice(page)).toHaveText('Every hit is on the 1/16 grid already');
});

test('a hit played just before the end shows in the last column, stays there, and can be removed', async ({
  page,
  core,
}) => {
  await open(page, core, [
    [0, 'kick', 100],
    [15.96, 'kick', 100],
  ]);
  const last = page.locator('.dcell[data-drum="kick"][data-col="63"]');
  await expect(last.locator('.dhit')).toHaveCount(1);
  await button(page).click();
  await row(page, '1/16').click();
  await expect(notice(page)).toHaveText('No hit moved: 1 just before the end stays');
  await last.click();
  await expect(last.locator('.dhit')).toHaveCount(0);
  expect(hits(core)).toEqual([[0, 'kick', 100]]);
});

test('a clip without hits: every row is off and one line says why', async ({ page, core }) => {
  await open(page, core, []);
  await button(page).click();
  const rows = menu(page).getByRole('menuitem');
  await expect(rows).toHaveCount(6);
  for (const r of await rows.all()) await expect(r).toBeDisabled();
  await expect(menu(page).locator('.why')).toHaveText('This clip has no hits yet');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('.drums')).toBeVisible();
});

test('the core refuses while a take runs: its reason is on the screen, and nothing else', async ({
  page,
  core,
}) => {
  await open(page, core);
  core.failNext('drums.quantize', 'Stop recording first');
  await button(page).click();
  await row(page, '1/16').click();
  await expect(page.locator('.toast')).toContainText('Stop recording first');
  expect(await words(page)).toEqual([]);
});

test('another song opened before the answer: nothing is said about the first one in it', async ({
  page,
  core,
}) => {
  await open(page, core);
  core.holdCommand('drums.quantize', true);
  await button(page).click();
  await row(page, '1/16').click();
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  core.holdCommand('drums.quantize', false);
  await core.waitFor('drums.quantize');
  await page.waitForTimeout(400);
  expect(await words(page)).toEqual([]);
});

for (const [width, height] of [
  [1280, 720],
  [1570, 824],
] as const) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('the bar of the grid holds everything, also with a long name, and its menu fits below', async ({
      page,
      core,
    }) => {
      clip(core).name = `${'a very long name of a drum take '.repeat(3)}!`;
      await open(page, core);
      const bar = (await page.locator('.drums .ptitle').boundingBox())!;
      const parts = page.locator('.drums .ptitle > *');
      const boxes = [];
      for (const part of await parts.all()) boxes.push((await part.boundingBox())!);
      expect(boxes.length).toBeGreaterThanOrEqual(5);
      boxes.reduce((left, box) => {
        expect(box.x).toBeGreaterThanOrEqual(left);
        expect(box.height).toBeLessThan(40);
        return box.x + box.width;
      }, bar.x);
      const last = boxes.at(-1)!;
      expect(last.x + last.width).toBeLessThanOrEqual(bar.x + bar.width - 10);

      await button(page).click();
      const at = (await button(page).boundingBox())!;
      const box = (await menu(page).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(at.y + at.height);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      // Nothing lies over its last row: the press gets through.
      await row(page, '1/32').click();
      expect((await core.waitFor('drums.quantize')).args.grid).toBe('1/32');
    });
  });
}
