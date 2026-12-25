// A solo out of sight made silence with no explanation (the mixer
// hides with M, headers scroll away). While any track is soloed a "SOLO ON · CLEAR" pill shows in
// the status bar, which is always on screen; a click on it unsolos every track.
import type { Page } from '@playwright/test';
import { expect, openApp, test } from './helpers.ts';

const pill = (page: Page) => page.locator('.status .solopill');
/** The header's S button (the mixer strip has one of the same name). */
const solo = (page: Page, name: string) =>
  page
    .locator('.hd')
    .filter({ hasText: name })
    .getByRole('button', { name: `Solo ${name}` });

test('a solo shows SOLO ON with the track; CLEAR unsolos every track', async ({ page, core }) => {
  await openApp(page, core);
  await expect(pill(page)).toHaveCount(0);
  await solo(page, 'VOCALS').click();
  await expect(pill(page)).toHaveText('SOLO ON · VOCALS · CLEAR');
  await expect(pill(page)).toHaveAccessibleName('Solo is on for VOCALS: click to clear every solo');
  await solo(page, 'RHYTHM').click();
  await expect(pill(page)).toHaveText('SOLO ON · RHYTHM +1 · CLEAR');
  await expect(pill(page)).toHaveAttribute(
    'title',
    'Solo is on for RHYTHM and VOCALS: click to clear every solo',
  );
  const before = core.edits().length;
  await pill(page).click();
  // One `track.solo {on: false}` per soloed track, and nothing else.
  await expect.poll(() => core.edits().slice(before).length, { timeout: 2000 }).toBe(2);
  expect(core.edits().slice(before)).toEqual([
    { name: 'track.solo', args: { trackId: 't1', on: false } },
    { name: 'track.solo', args: { trackId: 't99', on: false } },
  ]);
  await expect(pill(page)).toHaveCount(0);
  expect(Object.values(core.song.session.tracks).some((s) => s.solo)).toBe(false);
});

test('a refused unsolo says why and the pill stays', async ({ page, core }) => {
  await openApp(page, core);
  await solo(page, 'VOCALS').click();
  await expect(pill(page)).toBeVisible();
  core.failNext('track.solo', 'The engine said no');
  await pill(page).click();
  await expect(page.locator('.toast')).toContainText('The engine said no');
  await expect(pill(page)).toHaveText('SOLO ON · VOCALS · CLEAR');
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1570, height: 824 },
]) {
  test.describe(`at ${size.width}×${size.height} with 8 tracks`, () => {
    test.use({ viewport: size });
    test('the pill shows with the mixer hidden and the track scrolled away, inside the window', async ({
      page,
      core,
    }) => {
      await openApp(page, core);
      for (let n = await page.locator('.hd').count(); n < 8; n++) {
        await page.locator('.addtrack .sq').first().click();
        await expect(page.locator('.hd')).toHaveCount(n + 1);
      }
      await solo(page, 'RHYTHM').click();
      await page.keyboard.press('m');
      await expect(page.locator('.mixer')).toHaveCount(0);
      await page.locator('.tracks').evaluate((el) => (el.scrollTop = el.scrollHeight));
      await expect(pill(page)).toBeVisible();
      await expect(pill(page)).toContainText('CLEAR');
      for (const el of await page.locator('.status > :not(.hints)').all()) {
        if (!(await el.isVisible())) continue;
        const b = (await el.boundingBox())!;
        expect(b.x + b.width).toBeLessThanOrEqual(size.width);
      }
    });
  });
}
