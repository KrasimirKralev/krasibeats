// The mixer can be put away (status bar button or the key M) so the song gets the whole height.
import { beatX, expect, laneY, openApp, test } from './helpers.ts';
import type { Page } from '@playwright/test';

const height = async (page: Page, sel: string): Promise<number> =>
  (await page.locator(sel).boundingBox())?.height ?? 0;

test('the MIXER button under the mixer hides it and gives the song the room', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await expect(page.locator('.mixer')).toBeVisible();
  const before = await height(page, '.tracks');
  const hide = page.getByRole('button', { name: 'Hide the mixer (M)' });
  await expect(hide).toHaveAttribute('aria-expanded', 'true');
  await hide.click();

  await expect(page.locator('.mixer')).toHaveCount(0);
  await expect(page.locator('.lower')).toHaveCount(0);
  const show = page.getByRole('button', { name: 'Show the mixer (M)' });
  await expect(show).toHaveAttribute('aria-expanded', 'false');
  // The lanes take over what the mixer had (336 px and the 14 px gap at this size).
  await expect.poll(() => height(page, '.tracks')).toBeGreaterThanOrEqual(before + 340);
  // All five tracks of the song are now in view at once.
  const tracks = await page.locator('.tracks').boundingBox();
  const last = await page.locator('.hd').last().boundingBox();
  expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(
    (tracks?.y ?? 0) + (tracks?.height ?? 0),
  );

  await show.click();
  await expect(page.locator('.mixer')).toBeVisible();
  await expect.poll(() => height(page, '.tracks')).toBe(before);
  expect(core.edits()).toEqual([]);
});

test('the key M hides and shows the mixer, but not while typing a name', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('m');
  await expect(page.locator('.mixer')).toHaveCount(0);
  await page.keyboard.press('m');
  await expect(page.locator('.mixer')).toBeVisible();

  await page.locator('.hname', { hasText: 'RHYTHM' }).dblclick();
  const field = page.getByRole('textbox', { name: 'Track name' });
  await field.fill('');
  await field.pressSequentially('mmm');
  await expect(page.locator('.mixer')).toBeVisible();
  await field.press('Enter');
  expect((await core.waitFor('track.rename')).args.name).toBe('mmm');
});

test('a hidden mixer is still hidden after the window is opened again', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('m');
  await expect(page.locator('.mixer')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.clip').first()).toBeVisible();
  await expect(page.locator('.mixer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the mixer (M)' }).click();
  await page.reload();
  await expect(page.locator('.mixer')).toBeVisible();
});

test('with the mixer hidden a drum clip still opens its grid; Esc puts both away', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('m');
  await expect(page.locator('.lower')).toHaveCount(0);
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  await expect(page.locator('.drums')).toBeVisible();
  await expect(page.locator('.mixer')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.drums')).toHaveCount(0);
  await expect(page.locator('.lower')).toHaveCount(0);
});

test.describe('smallest window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test('the MIXER button and the key hint fit in the status bar at 1280 wide', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const button = page.getByRole('button', { name: 'Hide the mixer (M)' });
    const b = await button.boundingBox();
    const bar = await page.locator('.status').boundingBox();
    if (!b || !bar) throw new Error('no status bar');
    expect(b.x).toBeGreaterThanOrEqual(bar.x);
    expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width);
    expect(b.height).toBeGreaterThanOrEqual(20);
    await button.click();
    await expect(page.locator('.mixer')).toHaveCount(0);
    const page2 = await page.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
    }));
    expect(page2.w).toBeLessThanOrEqual(1280);
    expect(page2.h).toBeLessThanOrEqual(720);
  });
});
