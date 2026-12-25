// More strips than the mixer is wide (with 7 tracks the strips slid under REVERB and
// MASTER and showed through between them). The track strips scroll in an area of their own that
// ends at a line; REVERB and MASTER stand beside it and never move.
import type { Locator, Page } from '@playwright/test';
import { expect, openApp, test } from './helpers.ts';

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on screen');
  return { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height, width: b.width };
};

async function addTracks(page: Page, upTo: number): Promise<void> {
  for (let n = await page.locator('.hd').count(); n < upTo; n++) {
    await page.locator('.addtrack .sq').first().click();
    await expect(page.locator('.hd')).toHaveCount(n + 1);
  }
}

test.describe('8 tracks in a 1570 px window', () => {
  test.use({ viewport: { width: 1570, height: 824 } });

  test('the strips scroll in their own area and never run under REVERB or MASTER', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await addTracks(page, 8);
    const mixer = page.locator('.mixer');
    const area = page.locator('.mixer .strips');
    const strips = area.locator('.strip');
    const reverb = page.getByRole('group', { name: 'REVERB channel' });
    const master = page.getByRole('group', { name: 'MASTER channel' });
    await expect(strips).toHaveCount(8);
    await expect(mixer).toHaveClass(/crowded/);

    // The scroll area ends where the buses begin; the buses are whole and inside the mixer.
    const a = await box(area);
    const r = await box(reverb);
    const m = await box(master);
    const whole = await box(mixer);
    expect(a.right).toBeLessThanOrEqual(r.left);
    expect(r.right).toBeLessThanOrEqual(m.left);
    expect(m.right).toBeLessThanOrEqual(whole.right);
    expect(r.width).toBe(196);
    expect(m.width).toBe(196);

    // It is the strips' area that scrolls, not the whole mixer.
    const scroll = (l: Locator) =>
      l.evaluate((el) => ({ full: el.scrollWidth, shown: el.clientWidth, at: el.scrollLeft }));
    expect((await scroll(area)).full).toBeGreaterThan((await scroll(area)).shown);
    expect((await scroll(mixer)).full).toBeLessThanOrEqual((await scroll(mixer)).shown);

    // Nothing of a track strip is ever drawn over a bus: at every scroll position the point in the
    // middle of each bus belongs to that bus.
    const owner = (l: Locator) =>
      l.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + 12);
        return hit?.closest('.strip')?.getAttribute('aria-label') ?? null;
      });
    for (const to of [0, 0.5, 1]) {
      await area.evaluate((el, k) => (el.scrollLeft = (el.scrollWidth - el.clientWidth) * k), to);
      expect(await owner(reverb)).toBe('REVERB channel');
      expect(await owner(master)).toBe('MASTER channel');
      // The buses did not move.
      expect((await box(reverb)).left).toBe(r.left);
      expect((await box(master)).left).toBe(m.left);
    }

    // At rest the area shows whole strips only, never a sliver of the next one at the line.
    const wholeOnly = async () => {
      const view = await box(area);
      for (const s of await strips.all()) {
        const b = await box(s);
        const inside = b.left >= view.left - 0.5 && b.right <= view.right + 0.5;
        const outside = b.left >= view.right - 0.5 || b.right <= view.left + 0.5;
        expect(inside || outside, `a strip is cut at ${b.left}..${b.right}`).toBe(true);
      }
    };
    await area.evaluate((el) => (el.scrollLeft = 0));
    await wholeOnly();
    await area.evaluate((el) => el.scrollBy({ left: 300 }));
    await page.waitForTimeout(700);
    await wholeOnly();
    await area.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await page.waitForTimeout(300);
    await wholeOnly();

    // The last strip can be brought fully into the area, clear of REVERB.
    const last = await box(strips.last());
    expect(last.right).toBeLessThanOrEqual(a.right + 0.5);
    expect(last.left).toBeGreaterThanOrEqual(a.left - 0.5);

    // A line stands between what scrolls and what does not.
    const line = await page
      .locator('.mixer .buses')
      .evaluate((el) => parseFloat(getComputedStyle(el).borderLeftWidth));
    expect(line).toBe(3);
  });

  test('choosing a track brings its strip into view', async ({ page, core }) => {
    await openApp(page, core);
    await addTracks(page, 8);
    const area = page.locator('.mixer .strips');
    // A new track is chosen and its strip shown: start from the first track's strip instead.
    await page.locator('[data-track-name]').first().click();
    await expect.poll(() => area.evaluate((el) => el.scrollLeft)).toBe(0);
    const a = await box(area);
    const last = area.locator('.strip').last();
    expect((await box(last)).right).toBeGreaterThan(a.right);
    // A press on the last track's name selects the track.
    await page.locator('[data-track-name]').last().click();
    await expect(page.locator('.hd').last()).toHaveClass(/selected/);
    await expect
      .poll(async () => (await box(last)).right, { timeout: 2000 })
      .toBeLessThanOrEqual(a.right + 0.5);
    // And back to the first.
    await page.locator('[data-track-name]').first().click();
    await expect
      .poll(async () => (await box(area.locator('.strip').first())).left, { timeout: 2000 })
      .toBeGreaterThanOrEqual(a.left - 0.5);
  });
});

test('5 tracks in a 1600 px window: everything fits, nothing scrolls, no line', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const mixer = page.locator('.mixer');
  await expect(mixer).not.toHaveClass(/crowded/);
  const all = mixer.locator('.strip');
  await expect(all).toHaveCount(7);
  // The seven strips stand evenly across the mixer, as designed.
  const lefts: number[] = [];
  for (const s of await all.all()) lefts.push((await box(s)).left);
  const gaps = lefts.slice(1).map((x, i) => x - lefts[i]!);
  for (const g of gaps) expect(Math.abs(g - gaps[0]!)).toBeLessThanOrEqual(1);
  const whole = await box(mixer);
  expect(lefts[0]! - whole.left).toBeCloseTo(17, 0);
  expect(whole.right - (await box(all.last())).right).toBeCloseTo(17, 0);
  const sizes = await mixer.evaluate((el) => ({ full: el.scrollWidth, shown: el.clientWidth }));
  expect(sizes.full).toBeLessThanOrEqual(sizes.shown);
});

test.describe('5 tracks in the smallest window (1280 px)', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test('the strips scroll beside the two buses there too', async ({ page, core }) => {
    await openApp(page, core);
    await expect(page.locator('.mixer')).toHaveClass(/crowded/);
    const a = await box(page.locator('.mixer .strips'));
    const r = await box(page.getByRole('group', { name: 'REVERB channel' }));
    expect(a.right).toBeLessThanOrEqual(r.left);
  });
});
