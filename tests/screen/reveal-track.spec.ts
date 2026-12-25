// A track chosen outside the song comes into view in it. A new track
// (+ AUDIO, + DRUMS) is chosen and shown; a track picked in the mixer while its lane is scrolled
// away is shown. Only the track list scrolls, never the page, and a click in the song itself never
// moves the view under the user's hand.
import type { Locator, Page } from '@playwright/test';
import { expect, openApp, test } from './helpers.ts';

const menu = (page: Page) => page.getByRole('menu', { name: /^Track / });
const header = (page: Page, trackId: string): Locator =>
  page.locator('.hd', { has: page.locator(`[data-track-name="${trackId}"]`) });

async function addTracks(page: Page, upTo: number): Promise<void> {
  for (let n = await page.locator('.hd').count(); n < upTo; n++) {
    await page.locator('.addtrack .sq').first().click();
    await expect(page.locator('.hd')).toHaveCount(n + 1);
  }
}

/** The whole of `el` stands inside the song area's track list. */
async function inSongView(page: Page, el: Locator): Promise<boolean> {
  const view = (await page.locator('.tracks').boundingBox())!;
  const b = (await el.boundingBox())!;
  return b.y >= view.y - 0.5 && b.y + b.height <= view.y + view.height + 0.5;
}

/** Every box that scrolled, other than the track list (and the mixer's strips, sideways). */
const scrolledElsewhere = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (el.classList.contains('tracks') || el.classList.contains('strips')) continue;
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) out.push(el.className || el.tagName);
    }
    if (window.scrollX !== 0 || window.scrollY !== 0) out.push('window');
    return out;
  });

test.describe('with more tracks than the song area shows', () => {
  test.use({ viewport: { width: 1570, height: 824 } });

  test('a right-click on a track in the mixer shows that track in the song too', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    for (let n = await page.locator('.hd').count(); n < 8; n++) {
      await page.locator('.addtrack .sq').first().click();
      await expect(page.locator('.hd')).toHaveCount(n + 1);
    }
    const tracks = page.locator('.tracks');
    await tracks.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const view = (await tracks.boundingBox())!;
    await page
      .getByRole('group', { name: 'RHYTHM channel' })
      .locator('.sname')
      .click({ button: 'right' });
    await expect(menu(page)).toHaveAccessibleName('Track RHYTHM');
    await expect
      .poll(async () => {
        const b = (await header(page, 't1').boundingBox())!;
        return b.y >= view.y - 0.5 && b.y + b.height <= view.y + view.height + 0.5;
      })
      .toBe(true);
    await expect(header(page, 't1')).toHaveClass(/selected/);
    // Only the track list moved, and the header still sits beside its own lane.
    expect(await scrolledElsewhere(page)).toEqual([]);
    const row = (await page.locator('.hcell').first().boundingBox())!;
    const lane = (await page.locator('[data-lane="t1"]').boundingBox())!;
    expect(Math.abs(row.y - lane.y)).toBeLessThanOrEqual(1);
    // Opening the menu is still not an edit.
    expect(core.edits().filter((c) => c.name !== 'track.add')).toEqual([]);
  });

  test('+ AUDIO and + DRUMS choose the new track and show it in the song', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await addTracks(page, 7);
    const tracks = page.locator('.tracks');
    for (const [button, kind] of [
      ['Add an audio track', 'audio'],
      ['Add a drum track', 'drums'],
    ] as const) {
      await tracks.evaluate((el) => (el.scrollTop = 0));
      const count = await page.locator('.hd').count();
      await page.getByRole('button', { name: button }).click();
      // What the button sends is unchanged.
      const sent = core.commands.filter((c) => c.name === 'track.add').at(-1)!;
      expect(sent.args).toEqual({ kind });
      await expect(page.locator('.hd')).toHaveCount(count + 1);
      const added = page.locator('.hd').last();
      await expect(added).toHaveClass(/selected/);
      await expect.poll(() => inSongView(page, added)).toBe(true);
      expect(await scrolledElsewhere(page)).toEqual([]);
    }
  });

  test('a click in the song itself never moves the view', async ({ page, core }) => {
    await openApp(page, core);
    await addTracks(page, 8);
    const tracks = page.locator('.tracks');
    // The third track's header is cut in half by the top of the song area.
    await tracks.evaluate((el) => (el.scrollTop = 85 * 2 + 42));
    const top = await tracks.evaluate((el) => el.scrollTop);
    const third = page.locator('.hd').nth(2);
    const b = (await third.boundingBox())!;
    // A press on its colour stripe (no control there) chooses it.
    await page.mouse.click(b.x + 4, b.y + b.height - 8);
    await expect(third).toHaveClass(/selected/);
    // Its own menu, from the header, leaves the view where it is too.
    await page.mouse.click(b.x + 4, b.y + b.height - 8, { button: 'right' });
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('Escape');
    // So does a click on a lane that is half out of view.
    const lane = (await page.locator('.lane').nth(2).boundingBox())!;
    await page.mouse.click(lane.x + 200, lane.y + lane.height - 10);
    await page.waitForTimeout(300);
    expect(await tracks.evaluate((el) => el.scrollTop)).toBe(top);
  });
});
