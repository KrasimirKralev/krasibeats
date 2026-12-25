// Undo and redo are visible. Ctrl+Z / Ctrl+Y show a short notice with
// the step's label, and two buttons in the status bar (↶ ↷) say what they would undo or redo and
// do exactly what the keys do.
import type { Page } from '@playwright/test';
import { expect, holdTime, openApp, test } from './helpers.ts';

const notice = (page: Page) => page.locator('.notice');
const undoBtn = (page: Page) => page.locator('.status .histbtn.undo');
const redoBtn = (page: Page) => page.locator('.status .histbtn.redo');

async function addAudioTrack(page: Page): Promise<void> {
  const n = await page.locator('.hd').count();
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await expect(page.locator('.hd')).toHaveCount(n + 1);
}

test('Ctrl+Z and Ctrl+Y say which step they took back and brought again', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await addAudioTrack(page);
  // A notice goes after three seconds: the page's time stands still while the test reads it.
  await holdTime(page);
  await page.keyboard.press('Control+z');
  expect((await core.waitFor('undo')).args).toEqual({});
  await expect(page.locator('.hd')).toHaveCount(5);
  await expect(notice(page)).toHaveText('Undone: add track · CTRL+Y redoes it');
  await page.keyboard.press('Control+y');
  expect((await core.waitFor('redo')).args).toEqual({});
  await expect(page.locator('.hd')).toHaveCount(6);
  // One notice, replaced, never a pile.
  await expect(notice(page)).toHaveCount(1);
  await expect(notice(page)).toHaveText('Redone: add track · CTRL+Z undoes it');
  // It is short: gone after a few seconds.
  await page.clock.runFor(5000);
  await expect(notice(page)).toHaveCount(0);
});

test('a refused undo shows the reason and no notice', async ({ page, core }) => {
  await openApp(page, core);
  await addAudioTrack(page);
  core.failNext('undo', 'Stop recording first');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.toast')).toContainText('Stop recording first');
  await expect(notice(page)).toHaveCount(0);
  await expect(page.locator('.hd')).toHaveCount(6);
});

test('the ↶ ↷ buttons say what they would do and do what the keys do', async ({ page, core }) => {
  await openApp(page, core);
  await expect(undoBtn(page)).toBeDisabled();
  await expect(undoBtn(page)).toHaveAccessibleName('Nothing to undo');
  await expect(redoBtn(page)).toBeDisabled();
  await expect(redoBtn(page)).toHaveAccessibleName('Nothing to redo');
  await addAudioTrack(page);
  await expect(undoBtn(page)).toBeEnabled();
  await expect(undoBtn(page)).toHaveAccessibleName('Undo add track (Ctrl+Z)');
  await expect(undoBtn(page)).toHaveAttribute('title', 'Undo add track (Ctrl+Z)');
  await expect(undoBtn(page)).toContainText('add track');
  await undoBtn(page).click();
  expect((await core.waitFor('undo')).args).toEqual({});
  await expect(notice(page)).toHaveText('Undone: add track · CTRL+Y redoes it');
  await expect(undoBtn(page)).toBeDisabled();
  await expect(redoBtn(page)).toHaveAccessibleName('Redo add track (Ctrl+Y)');
  await redoBtn(page).click();
  expect((await core.waitFor('redo')).args).toEqual({});
  await expect(notice(page)).toHaveText('Redone: add track · CTRL+Z undoes it');
  await expect(page.locator('.hd')).toHaveCount(6);
  // Space still plays, even with a history button focused.
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  expect(core.commands.filter((c) => c.name === 'redo')).toHaveLength(1);
});

test('after a reload the button still names the step (from the history)', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await addAudioTrack(page);
  await page.reload();
  await expect(page.locator('.hd')).toHaveCount(6);
  await expect(undoBtn(page)).toHaveAccessibleName('Undo add track (Ctrl+Z)');
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1570, height: 824 },
]) {
  test.describe(`at ${size.width}×${size.height} with 8 tracks`, () => {
    test.use({ viewport: size });
    test('the buttons and the notice stay inside the window', async ({ page, core }) => {
      await page.clock.install();
      await openApp(page, core);
      for (let n = await page.locator('.hd').count(); n < 8; n++) await addAudioTrack(page);
      // Held, or the notice is gone before a slow machine has measured it.
      await holdTime(page);
      await page.keyboard.press('Control+z');
      await expect(notice(page)).toBeVisible();
      await expect(page.locator('.hd')).toHaveCount(7);
      // The window asks for the history 120 ms after the step.
      await page.clock.runFor(200);
      await expect(redoBtn(page)).toBeEnabled();
      const inside = async (sel: string) => {
        for (const el of await page.locator(sel).all()) {
          if (!(await el.isVisible())) continue;
          const b = (await el.boundingBox())!;
          expect(b.x, sel).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, sel).toBeLessThanOrEqual(size.width);
          expect(b.y + b.height, sel).toBeLessThanOrEqual(size.height);
        }
      };
      await inside('.status > :not(.hints)');
      await inside('.status .histbtn');
      await inside('.notice');
    });
  });
}
