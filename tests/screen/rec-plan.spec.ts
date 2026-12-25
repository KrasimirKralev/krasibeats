// Before a take the REC button says which tracks F9 will record and
// from where. F9 records every armed track that has an input, also one scrolled out of view, and
// with the loop on it starts at the loop start, not where the click was (recorder.ts, recordArgs).
import type { Page } from '@playwright/test';
import { beatX, expect, laneY, openApp, test } from './helpers.ts';

const rec = (page: Page) => page.locator('.t-rec');
const arm = (page: Page, name: string) =>
  page.getByRole('button', { name: `Arm ${name} for recording`, exact: true });

test('REC says where the take starts: the loop, or the cursor once the loop is off', async ({
  page,
  core,
}) => {
  // The fixture: VOCALS armed on IN 2, the loop on over bars 31-32, the cursor at bar 25.
  await openApp(page, core);
  await expect(rec(page)).toContainText('→ VOCALS');
  await expect(rec(page)).toContainText(/loop 31–32/i);
  await expect(rec(page)).toHaveAttribute('title', /VOCALS in the loop, bars 31–32/);
  await page.getByRole('button', { name: 'Loop (L)' }).click();
  await expect(rec(page)).toContainText(/from bar 25/i);
  // The start follows the cursor.
  await page.mouse.click(await beatX(page, 81), await laneY(page, 2));
  await expect(rec(page)).toContainText(/from 21\.2/i);
  await expect(rec(page)).toHaveAttribute(
    'title',
    'F9 records VOCALS from 21.2, after a 1-bar count-in',
  );
  // Showing it is not an edit.
  expect(core.edits().map((c) => c.name)).toEqual(['loop.set']);
});

test('REC names every track F9 records, and says when nothing will', async ({ page, core }) => {
  await openApp(page, core);
  await arm(page, 'RHYTHM').click();
  await expect(rec(page)).toContainText('→ RHYTHM +1');
  await expect(rec(page)).toHaveAttribute('title', /^F9 records RHYTHM and VOCALS /);
  // An armed track with NO INPUT records nothing (the core skips it): the label says so.
  await arm(page, 'DOUBLE').click();
  await expect(rec(page)).toContainText('→ RHYTHM +1');
  await expect(rec(page)).toHaveAttribute('title', /; DOUBLE is armed with no input$/);
  await arm(page, 'RHYTHM').click();
  await arm(page, 'VOCALS').click();
  await expect(rec(page)).toContainText(/nothing to record/i);
  await expect(rec(page)).toHaveAttribute(
    'title',
    'Nothing will record: DOUBLE is armed with no input',
  );
  // The button keeps its name for the keyboard and the screen reader; the plan describes it.
  await expect(page.getByRole('button', { name: 'Record (F9)' })).toHaveAccessibleDescription(
    /nothing to record/i,
  );
});

test('F9 and REC record exactly as before; during the take REC names its tracks', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 80), await laneY(page, 2));
  await page.keyboard.press('F9');
  expect((await core.waitFor('transport.record')).args).toEqual({ from: 120 });
  await expect(rec(page)).toContainText(/take 4 · recording/i);
  await expect(rec(page)).toContainText('→ VOCALS');
  await page.keyboard.press('F9');
  await core.waitFor('transport.stop');
  await expect(rec(page)).toContainText(/loop 31–32/i);
  await page.getByRole('button', { name: 'Record (F9)' }).click();
  expect((await core.waitFor('transport.record', 2)).args).toEqual({ from: 120 });
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1570, height: 824 },
]) {
  test.describe(`at ${size.width}×${size.height} with 8 tracks`, () => {
    test.use({ viewport: size });
    test('the plan fits inside REC and the top bar stays inside the window', async ({
      page,
      core,
    }) => {
      const vocals = core.song.tracks.find((t) => t.name === 'VOCALS')!;
      vocals.name = 'LEAD VOCALS DOUBLE TAKE';
      core.song.session.tracks.t1!.armed = true;
      await openApp(page, core);
      for (let n = await page.locator('.hd').count(); n < 8; n++) {
        await page.locator('.addtrack .sq').first().click();
        await expect(page.locator('.hd')).toHaveCount(n + 1);
      }
      await expect(rec(page)).toContainText('→ RHYTHM +1');
      const button = (await rec(page).boundingBox())!;
      // The "+1" of the second armed track shows whole, however long the first name is.
      const more = (await rec(page).locator('.rmore').boundingBox())!;
      expect(more.width).toBeGreaterThan(8);
      expect(more.x + more.width).toBeLessThanOrEqual(button.x + button.width - 3);
      for (const line of await rec(page).locator('.lbl').all()) {
        const b = (await line.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(button.x);
        expect(b.x + b.width).toBeLessThanOrEqual(button.x + button.width);
        expect(b.y + b.height).toBeLessThanOrEqual(button.y + button.height);
      }
      for (const child of await page.locator('.topbar > *').all()) {
        if (!(await child.isVisible())) continue;
        const b = (await child.boundingBox())!;
        expect(b.x + b.width).toBeLessThanOrEqual(size.width);
      }
    });
  });
}
