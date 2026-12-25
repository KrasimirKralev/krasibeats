// The play line in the drum grid: it stands at the same beat as the one in the song while that is
// in the open clip, and a grid wider than its window turns its page with it, as FOLLOW says.
import type { Page } from '@playwright/test';
import type { DrumRes } from '../../screen/src/interaction/drum-grid.ts';
import { DRUM_STEPS } from '../../screen/src/interaction/drum-grid.ts';
import { expect, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

/** DRUMS TAKE 1. */
const CLIP = 'c419';
const START = 80;
const END = 96;
const VIEW = { start: 64, pxPerBeat: 15.5 };

const line = (page: Page) => page.locator('.dplay');
const follow = (page: Page) => page.getByRole('button', { name: 'FOLLOW' });
const scrolled = (page: Page) => page.locator('.dscroll').evaluate((el) => el.scrollLeft);
const scrollBy = (page: Page, dx: number) =>
  page.locator('.dscroll').evaluate((el, dx) => el.scrollBy(dx, 0), dx);

/** Opens the clip in the grid, with the cursor of the stopped song at a beat. */
async function open(page: Page, core: MockCore, cursor: number, res: DrumRes = '1/16') {
  await openApp(page, core, { place: { ...VIEW, cursor } });
  await page
    .locator(`.lanes .clip[data-clip-id="${CLIP}"]`)
    .dblclick({ position: { x: 60, y: 8 } });
  await expect(page.locator('.drums')).toBeVisible();
  await page
    .getByRole('group', { name: 'Grid' })
    .getByRole('button', { name: res, exact: true })
    .click();
}

/** The song at a beat, as the engine reports it: it plays on from there by itself for 250 ms. */
const at = (core: MockCore, beat: number, playing = true) =>
  core.emit('transport', { playing, recording: false, countIn: false, looping: false, beat });

/** Where the two lines stand in one frame, in beats, read from the lanes and from the columns. */
const beats = (page: Page, res: DrumRes = '1/16') =>
  page.evaluate(
    ({ view, start, step }) => {
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      // Each line is 3 px wide and stands around its place, from 1 px before it.
      const song = view.start + (box('.playline').x + 1 - box('.lanes').x) / view.pxPerBeat;
      const el = document.querySelector<HTMLElement>('.dplay');
      if (!el || el.hidden) return { song, grid: null };
      const column = box('.dcell[data-col="0"]');
      return { song, grid: start + ((box('.dplay').x + 1 - column.x) / column.width) * step };
    },
    { view: VIEW, start: START, step: DRUM_STEPS[res] },
  );

/** True when the line is among the columns that show, right of the drums' names. */
const inSight = (page: Page) =>
  page.evaluate(() => {
    const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
    const { x } = box('.dplay');
    return x >= box('.dlabel').right - 2 && x <= box('.dscroll').right - 4;
  });

test('stopped, the line stands in the grid at the cursor while that is in the clip', async ({
  page,
  core,
}) => {
  await open(page, core, 88);
  await expect(line(page)).toBeVisible();
  const { song, grid } = await beats(page);
  expect(song).toBeCloseTo(88, 1);
  expect(grid).toBeCloseTo(88, 1);
  // The cursor goes to bar 1: the song starts there, not in this clip.
  await page.keyboard.press('Home');
  await expect(line(page)).toBeHidden();
});

test('while the song plays, the line crosses the grid together with the one in the song', async ({
  page,
  core,
}) => {
  await open(page, core, 82);
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  let last = 82;
  for (let i = 0; i < 5; i++) {
    await expect.poll(async () => (await beats(page)).grid ?? 0).toBeGreaterThan(last + 0.2);
    const now = await beats(page);
    expect(Math.abs(now.grid! - now.song)).toBeLessThan(0.05);
    last = now.grid!;
  }
});

test('the line leaves the grid with the end of the clip and is back when the loop comes round', async ({
  page,
  core,
}) => {
  await open(page, core, START);
  at(core, END - 0.1);
  await expect(line(page)).toBeHidden();
  at(core, START + 1);
  await expect(line(page)).toBeVisible();
  // Before the clip there is no line in its grid either.
  at(core, START - 4);
  await expect(line(page)).toBeHidden();
});

test('a press on the line is a press on the grid under it', async ({ page, core }) => {
  await open(page, core, 88);
  const cell = (await page.locator('.dcell[data-drum="ride"][data-col="32"]').boundingBox())!;
  const on = (await line(page).boundingBox())!;
  expect(on.x + 2).toBeGreaterThan(cell.x);
  await page.mouse.click(on.x + 2, cell.y + cell.height / 2);
  expect((await core.waitFor('drums.addNote')).args).toMatchObject({ beat: 8, drum: 'ride' });
});

test.describe('a grid wider than its window', () => {
  test('turns its page with the line, and back when the loop comes round', async ({
    page,
    core,
  }) => {
    await open(page, core, START, '1/32');
    at(core, START + 1);
    await expect(follow(page)).toBeEnabled();
    expect(await scrolled(page)).toBe(0);
    at(core, START + 12);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(100);
    expect(await inSight(page)).toBe(true);
    const { song, grid } = await beats(page, '1/32');
    expect(Math.abs(grid! - song)).toBeLessThan(0.05);
    // A page puts the line a little inside the left edge, as one of the song does.
    at(core, START + 0.5);
    await expect.poll(() => scrolled(page)).toBeLessThan(150);
    expect(await inSight(page)).toBe(true);
    // The line's own pages are not a hand on the grid.
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('scrolled by hand while the song plays, it lets go of FOLLOW and stays there', async ({
    page,
    core,
  }) => {
    await open(page, core, START, '1/32');
    at(core, START + 1);
    await expect(follow(page)).toBeEnabled();
    await scrollBy(page, 400);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'false');
    // The song goes through what is in sight, round the loop and on: the hits stay put.
    for (const beat of [6, 15, 0.5, 2]) {
      at(core, START + beat);
      await page.waitForTimeout(60);
      expect(await scrolled(page)).toBe(400);
    }
    // FOLLOW brings the line back.
    expect(await inSight(page)).toBe(false);
    await follow(page).click();
    await expect.poll(() => inSight(page)).toBe(true);
  });

  test('scrolled by hand while the song is stopped, it stays; the next play goes to the line', async ({
    page,
    core,
  }) => {
    await open(page, core, START, '1/32');
    await scrollBy(page, 400);
    await page.waitForTimeout(100);
    expect(await scrolled(page)).toBe(400);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await core.waitFor('transport.play');
    await expect.poll(() => scrolled(page)).toBeLessThan(150);
    expect(await inSight(page)).toBe(true);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('does not run back in a count-in: the place of the take stays in sight', async ({
    page,
    core,
  }) => {
    await open(page, core, START + 12, '1/32');
    await scrollBy(page, 600);
    const roll = (beat: number, countIn: boolean) =>
      core.emit('transport', { playing: true, recording: true, countIn, looping: false, beat });
    roll(START + 2, true);
    await expect(follow(page)).toBeEnabled();
    await page.waitForTimeout(150);
    expect(await scrolled(page)).toBe(600);
    // The take itself is followed as a song that plays is.
    roll(START + 2, false);
    await expect.poll(() => inSight(page)).toBe(true);
  });

  test('stays still while a hit is in the hand', async ({ page, core }) => {
    await open(page, core, START, '1/32');
    at(core, START + 1);
    await expect(follow(page)).toBeEnabled();
    const hit = page.locator('.dcell[aria-selected="true"]').first();
    const box = (await hit.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y - 10, { steps: 3 });
    at(core, START + 12);
    await page.waitForTimeout(150);
    expect(await scrolled(page)).toBe(0);
    await page.mouse.up();
    at(core, START + 12);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(100);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('a finer grid opens where the song is', async ({ page, core }) => {
    await open(page, core, START, '1/16');
    at(core, START + 14);
    await expect(line(page)).toBeVisible();
    await page.getByRole('button', { name: '1/32', exact: true }).click();
    at(core, START + 14);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(100);
    expect(await inSight(page)).toBe(true);
    // And a coarse one again: the browser takes the scroll back, which is no hand either.
    await page.getByRole('button', { name: '1/16', exact: true }).click();
    at(core, START + 14);
    await expect.poll(() => scrolled(page)).toBe(0);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('a window made wider is no hand on the grid', async ({ page, core }) => {
    await open(page, core, START, '1/32');
    at(core, START + 14);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(500);
    await page.setViewportSize({ width: 1800, height: 1000 });
    await expect.poll(() => scrolled(page)).toBeLessThan(500);
    await page.waitForTimeout(100);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
    at(core, START + 1);
    await expect.poll(() => scrolled(page)).toBeLessThan(200);
  });
});
