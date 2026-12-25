// The scroll strip under the song, the way to scroll sideways that can be seen:
// a bar with a thumb, arrows and pages, FOLLOW while the song plays, PageUp/PageDown, and the
// wheel over the ruler. Shift+wheel and a sideways swipe scrolled the song before, with nothing
// on screen to say so, and the play line pulled the view back whenever it ran out of sight.
import type { Page } from '@playwright/test';
import { drag, expect, openApp, test } from './helpers.ts';

/** The bar number at the left edge: the first label of the ruler. */
const firstBar = async (page: Page): Promise<number> =>
  Number(await page.locator('.ruler .bnum').first().innerText());

const thumb = (page: Page) => page.getByRole('scrollbar', { name: 'Scroll the song sideways' });
const follow = (page: Page) => page.getByRole('button', { name: 'FOLLOW' });

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).boundingBox();
  if (!b) throw new Error(`no ${selector}`);
  return b;
}

/** A beat from the right edge of the design's view, the play line runs out of sight in a second. */
const NEAR_THE_EDGE = { start: 64, pxPerBeat: 15.5, cursor: 142 };

test.describe('the bar', () => {
  test('sits under the song, as wide as the lanes, with a thumb that shows where the view stands', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const strip = await box(page, '.hstrip');
    const tracks = await box(page, '.tracks');
    const lanes = await box(page, '.lanes');
    const track = await box(page, '.hs-track');
    expect(strip.y).toBeGreaterThanOrEqual(tracks.y + tracks.height - 0.5);
    expect(track.x).toBeGreaterThanOrEqual(lanes.x - 0.5);
    expect(track.x + track.width).toBeLessThanOrEqual(lanes.x + lanes.width + 0.5);
    const t = (await thumb(page).boundingBox())!;
    expect(t.x).toBeGreaterThanOrEqual(track.x - 0.5);
    expect(t.x + t.width).toBeLessThanOrEqual(track.x + track.width + 0.5);
    // The design's view starts at bar 17 of 36: the thumb is well off the left end, and not the
    // whole bar.
    expect(t.x).toBeGreaterThan(track.x + 20);
    expect(t.width).toBeLessThan(track.width - 20);
    await expect(thumb(page)).toHaveAttribute('aria-orientation', 'horizontal');
    await expect(thumb(page)).toHaveAttribute('aria-controls', 'song-lanes');
    await expect(page.locator('#song-lanes')).toBeVisible();
  });

  test('dragging the thumb scrolls the song, and the thumb stays under the pointer', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const before = await firstBar(page);
    const t0 = (await thumb(page).boundingBox())!;
    const y = t0.y + t0.height / 2;
    const x = t0.x + t0.width / 2;
    await drag(page, [x, y], [x - 150, y]);
    expect(await firstBar(page)).toBeLessThan(before);
    const t1 = (await thumb(page).boundingBox())!;
    expect(Math.abs(t1.x - (t0.x - 150))).toBeLessThan(2);
    // Past the left end it stops at bar 1 instead of going negative.
    await drag(page, [t1.x + t1.width / 2, y], [t1.x - 600, y]);
    expect(await firstBar(page)).toBe(1);
  });

  for (const lost of ['pointercancel', 'lostpointercapture'] as const) {
    test(`a ${lost} in the middle of a drag lets go of the thumb`, async ({ page, core }) => {
      await openApp(page, core);
      const t0 = (await thumb(page).boundingBox())!;
      const x = t0.x + t0.width / 2;
      const y = t0.y + t0.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 60, y, { steps: 4 });
      const mid = await firstBar(page);
      expect(mid).toBeLessThan(17);
      // The browser takes the gesture away (a palm, a system dialog): no button-up ever comes.
      await page.evaluate((type) => {
        document
          .querySelector('.hs-thumb')!
          .dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true }));
      }, lost);
      await page.mouse.move(x - 300, y, { steps: 4 });
      expect(await firstBar(page)).toBe(mid);
      await page.mouse.up();
    });
  }

  test('a click on the empty track pages toward the click, to the ends and no further', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const before = await firstBar(page);
    const track = await box(page, '.hs-track');
    const y = track.y + track.height / 2;
    await page.mouse.click(track.x + 8, y);
    // A page back from bar 17 shows 20 bars: it lands on bar 1 and stops there.
    expect(await firstBar(page)).toBe(1);
    await page.mouse.click(track.x + track.width - 8, y);
    expect(await firstBar(page)).toBeGreaterThan(before);
    await page.mouse.click(track.x + track.width - 8, y);
    const end = await thumb(page).boundingBox();
    expect(Math.abs(end!.x + end!.width - (track.x + track.width))).toBeLessThan(4);
  });

  test('the arrows step by whole bars', async ({ page, core }) => {
    await openApp(page, core);
    const before = await firstBar(page);
    await page.getByRole('button', { name: 'Scroll left' }).click();
    const left = await firstBar(page);
    expect(before - left).toBeGreaterThanOrEqual(1);
    await page.getByRole('button', { name: 'Scroll right' }).click();
    expect(await firstBar(page)).toBe(before);
  });

  test('FIT shows the whole song from bar 1', async ({ page, core }) => {
    await openApp(page, core);
    await page.getByRole('button', { name: 'FIT' }).click();
    expect(await firstBar(page)).toBe(1);
    const track = await box(page, '.hs-track');
    const t = (await thumb(page).boundingBox())!;
    expect(t.width).toBeGreaterThan(track.width * 0.9);
  });
});

test.describe('the keys', () => {
  test('PageUp and PageDown scroll a page sideways', async ({ page, core }) => {
    await openApp(page, core);
    const before = await firstBar(page);
    await page.keyboard.press('PageUp');
    expect(await firstBar(page)).toBe(1);
    await page.keyboard.press('PageDown');
    expect(await firstBar(page)).toBeGreaterThan(before - 1);
  });

  test('on the thumb the arrows scroll it and leave the cursor alone; Space still plays', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await thumb(page).focus();
    const readout = await page.locator('.t-pos b').innerText();
    const before = await firstBar(page);
    await page.keyboard.press('ArrowLeft');
    expect(await firstBar(page)).toBeLessThan(before);
    await page.keyboard.press('ArrowRight');
    expect(await firstBar(page)).toBe(before);
    await expect(page.locator('.t-pos b')).toHaveText(readout);
    await page.keyboard.press('Space');
    await expect(page.locator('.t-play')).toHaveClass(/pressed/);
  });
});

test.describe('the thumb and the mouse', () => {
  test('after a mouse press on the thumb the arrows move the cursor again', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const t = (await thumb(page).boundingBox())!;
    await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2);
    // A press focuses the thumb; letting go gives the keys back (Tab to the thumb keeps them).
    await expect(thumb(page)).not.toBeFocused();
    const readout = await page.locator('.t-pos b').innerText();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.t-pos b')).not.toHaveText(readout);
  });
});

test.describe('the wheel', () => {
  test('over the ruler it scrolls the song sideways; over the lanes it stays vertical', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const ruler = await box(page, '.ruler');
    const lanes = await box(page, '.lanes');
    const before = await firstBar(page);
    await page.mouse.move(ruler.x + 300, ruler.y + 12);
    await page.mouse.wheel(0, -400);
    const left = await firstBar(page);
    expect(left).toBeLessThan(before);
    await page.mouse.wheel(0, 400);
    expect(await firstBar(page)).toBeGreaterThan(left);
    await page.mouse.move(lanes.x + 300, lanes.y + 40);
    const here = await firstBar(page);
    await page.mouse.wheel(0, 400);
    expect(await firstBar(page)).toBe(here);
  });

  test('a sideways swipe on the lanes still scrolls, and Ctrl zooms on the ruler as on the lanes', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const ruler = await box(page, '.ruler');
    const lanes = await box(page, '.lanes');
    const before = await firstBar(page);
    await page.mouse.move(lanes.x + 300, lanes.y + 40);
    await page.mouse.wheel(-400, 0);
    expect(await firstBar(page)).toBeLessThan(before);
    const ticks = () => page.locator('.ruler .tick').count();
    const wide = await ticks();
    await page.mouse.move(ruler.x + 300, ruler.y + 12);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Control');
    // Zoomed in: fewer bars across the same lane.
    expect(await ticks()).toBeLessThan(wide);
  });

  test('the wheel and the swipe stop at the end of the song, as the bar does', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const ruler = await box(page, '.ruler');
    const lanes = await box(page, '.lanes');
    const track = await box(page, '.hs-track');
    await page.mouse.move(ruler.x + 300, ruler.y + 12);
    await page.mouse.wheel(0, 20000);
    const end = await firstBar(page);
    const t = (await thumb(page).boundingBox())!;
    expect(Math.abs(t.x + t.width - (track.x + track.width))).toBeLessThan(4);
    // A sideways swipe on the lanes panned without a limit before the bar; now it ends here too.
    await page.mouse.move(lanes.x + 300, lanes.y + 40);
    await page.mouse.wheel(20000, 0);
    expect(await firstBar(page)).toBe(end);
  });

  test('over the scroll bar it scrolls too', async ({ page, core }) => {
    await openApp(page, core);
    const before = await firstBar(page);
    const track = await box(page, '.hs-track');
    await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
    await page.mouse.wheel(0, -400);
    expect(await firstBar(page)).toBeLessThan(before);
  });
});

test.describe('FOLLOW', () => {
  test('waits while the song is stopped, and is lit while it plays', async ({ page, core }) => {
    await openApp(page, core);
    await expect(follow(page)).toBeDisabled();
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeEnabled();
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeDisabled();
  });

  test('a page of the song comes by itself when the play line runs out of the view', async ({
    page,
    core,
  }) => {
    await openApp(page, core, { place: NEAR_THE_EDGE });
    await page.keyboard.press('Space');
    await expect.poll(() => firstBar(page)).toBeGreaterThan(30);
  });

  test('scrolling by hand while it plays turns FOLLOW off, and the view stays put', async ({
    page,
    core,
  }) => {
    await openApp(page, core, { place: NEAR_THE_EDGE });
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeEnabled();
    const ruler = await box(page, '.ruler');
    await page.mouse.move(ruler.x + 300, ruler.y + 12);
    // Far to the left: the play line is out of sight, to the right.
    await page.mouse.wheel(0, -3000);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'false');
    await page.waitForTimeout(1800);
    expect(await firstBar(page)).toBe(1);
    // FOLLOW brings the line back into view.
    await follow(page).click();
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => firstBar(page)).toBeGreaterThan(30);
  });

  test('the next play follows again, and scrolling a stopped song leaves FOLLOW alone', async ({
    page,
    core,
  }) => {
    await openApp(page, core, { place: NEAR_THE_EDGE });
    const ruler = await box(page, '.ruler');
    await page.mouse.move(ruler.x + 300, ruler.y + 12);
    await page.mouse.wheel(0, -3000);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeEnabled();
    await page.mouse.wheel(0, -300);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeDisabled();
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeEnabled();
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('going to bar 1 follows again too', async ({ page, core }) => {
    await openApp(page, core, { place: NEAR_THE_EDGE });
    await page.keyboard.press('Space');
    await expect(follow(page)).toBeEnabled();
    const ruler = await box(page, '.ruler');
    await page.mouse.move(ruler.x + 300, ruler.y + 12);
    await page.mouse.wheel(0, -300);
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: 'Go to bar 1 (Home)' }).click();
    await expect(follow(page)).toHaveAttribute('aria-pressed', 'true');
    expect(await firstBar(page)).toBe(1);
  });
});

test.describe('the room it takes', () => {
  // A maximized window is probably about 1011 px high (1080 minus the GNOME bar and a title
  // bar: an estimate, not measured). With the mixer open, five whole tracks have to fit there,
  // with no pixel to spare: a 32 px strip cut the fifth one short.
  test('five whole tracks still fit with the mixer open in a 1920 x 1011 window', async ({
    page,
    core,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1011 });
    await openApp(page, core);
    await expect(page.locator('.headcol .hd')).toHaveCount(5);
    await expect(page.locator('.lower')).toBeVisible();
    const room = await page
      .locator('.tracks')
      .evaluate((el) => ({ scroll: el.scrollHeight, shown: el.clientHeight }));
    expect(room.scroll).toBeLessThanOrEqual(room.shown);
  });
});
