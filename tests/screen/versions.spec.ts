// EARLIER VERSIONS… in the song menu: the copies the core keeps while you work, and going back to
// one without a question (one undo returns). OPEN SONG says when each song was last changed.
import type { Page } from '@playwright/test';
import { expect, holdTime, openApp, test } from './helpers.ts';
import { keepVersions } from './mock-song.ts';

test.use({ timezoneId: 'UTC' });

const NOW = new Date('2026-01-20T15:04:00Z');
const panel = (page: Page) => page.getByRole('dialog', { name: 'Earlier versions' });
const rows = (page: Page) => panel(page).getByRole('listitem');

/** Three copies: the newest as the song is now, then without VOCALS, then RHYTHM alone. */
const COPIES = [
  { at: '2026-01-20T14:32:10.000Z', tracks: 5, seconds: 72 },
  { at: '2026-01-19T23:10:00.000Z', tracks: 4, seconds: 71.6 },
  { at: '2025-12-18T09:05:00.000Z', tracks: 1, seconds: 3723 },
];

async function openPanel(page: Page): Promise<void> {
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Earlier versions…' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

test('the list says day and time, length, tracks and clips, newest first', async ({
  page,
  core,
}) => {
  keepVersions(core, COPIES);
  await page.clock.setFixedTime(NOW);
  await openApp(page, core);
  await openPanel(page);
  await expect(rows(page)).toHaveCount(3);
  const facts = await rows(page).evaluateAll((els) =>
    els.map((el) => [...el.querySelectorAll('span')].map((s) => s.textContent)),
  );
  const clips = core.song.tracks.map((t) => t.clips.length);
  const sum = (n: number) => clips.slice(0, n).reduce((a, b) => a + b, 0);
  expect(facts).toEqual([
    ['TODAY 14:32', '1:12', `5 tracks · ${sum(5)} clips`],
    ['YESTERDAY 23:10', '1:12', `4 tracks · ${sum(4)} clips`],
    ['18 DEC 2025', '1:02:03', `1 track · ${sum(1)} clips`],
  ]);
  // Looking at the list changes nothing.
  expect(core.edits()).toEqual([]);
});

test('GO BACK TO THIS asks nothing, says how to return, and one undo returns', async ({
  page,
  core,
}) => {
  keepVersions(core, COPIES, NOW.toISOString());
  await page.clock.install({ time: NOW });
  await openApp(page, core);
  await openPanel(page);
  // The toast and the notice go by themselves: held while the test reads them.
  await holdTime(page);
  await rows(page).nth(1).getByRole('button').click();
  expect((await core.waitFor('song.restoreVersion')).args).toEqual({ id: 'v2' });
  await expect(page.locator('.hd')).toHaveCount(4);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveText(
    'The song is as it was YESTERDAY 23:10 · CTRL+Z returns to where you were',
  );
  // What it was before is a version now too, and the row just taken says so.
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0)).toContainText('TODAY 15:04');
  await expect(rows(page).nth(2)).toContainText('YOU ARE HERE');
  await expect(rows(page).nth(2).getByRole('button')).toHaveCount(0);
  // The pressed button is gone: the focus is on the panel's ✕, not on the song behind it.
  await expect(panel(page).getByRole('button', { name: 'Close (Esc)' })).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.hd')).toHaveCount(5);
  await expect(page.locator('.notice')).toContainText('Undone: Go back to an earlier version');
  await expect(panel(page).getByText('YOU ARE HERE')).toHaveCount(0);
});

test('the copy that is the song as it stands: nothing changes and nothing is promised', async ({
  page,
  core,
}) => {
  keepVersions(core, COPIES);
  await page.clock.setFixedTime(NOW);
  await openApp(page, core);
  await openPanel(page);
  await rows(page).nth(0).getByRole('button').click();
  // No step was made, so CTRL+Z would take back something else: the toast does not offer it.
  await expect(page.locator('.toast')).toHaveText('The song already is as it was TODAY 14:32');
  await expect(rows(page).nth(0)).toContainText('YOU ARE HERE');
});

test('a song without copies says when there will be one', async ({ page, core }) => {
  await openApp(page, core);
  await openPanel(page);
  await expect(panel(page)).toContainText('No earlier version yet.');
  await expect(rows(page)).toHaveCount(0);
  // A copy the core keeps while the panel is open shows up by itself.
  keepVersions(core, [{ at: new Date().toISOString(), tracks: 5, seconds: 72 }]);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await expect(rows(page)).toHaveCount(1);
});

test('a refusal is the sentence of the core, and nothing moved', async ({ page, core }) => {
  keepVersions(core, COPIES);
  await openApp(page, core);
  await openPanel(page);
  core.failNext('song.restoreVersion', 'Stop recording first');
  await rows(page).nth(0).getByRole('button').click();
  await expect(page.locator('.toast')).toHaveText('Stop recording first');
  await expect(page.locator('.hd')).toHaveCount(5);
  await expect(rows(page).nth(0).getByRole('button')).toBeEnabled();
  await expect(panel(page).getByText('YOU ARE HERE')).toHaveCount(0);
});

test('by keyboard: the menu, a row, Enter, Esc', async ({ page, core }) => {
  keepVersions(core, COPIES);
  await openApp(page, core);
  await openPanel(page);
  await expect(panel(page).getByRole('button', { name: 'Close (Esc)' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rows(page).nth(0).getByRole('button')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('song.restoreVersion')).args).toEqual({ id: 'v2' });
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.songname')).toBeFocused();
});

test.describe('in the smallest window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('twenty copies fit: the panel stays in the window and its list scrolls', async ({
    page,
    core,
  }) => {
    keepVersions(
      core,
      Array.from({ length: 20 }, (_, i) => ({
        at: new Date(NOW.getTime() - (i + 1) * 3_600_000).toISOString(),
        tracks: 5,
        seconds: 7200,
      })),
    );
    await page.clock.setFixedTime(NOW);
    await openApp(page, core);
    await openPanel(page);
    await expect(rows(page)).toHaveCount(20);
    const box = (await panel(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(720 - 8);
    // Under the song's name, not pushed up over it.
    const name = (await page.locator('.songname').boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(name.y + name.height);
    const last = rows(page).nth(19).getByRole('button');
    await last.scrollIntoViewIfNeeded();
    await last.click();
    expect((await core.waitFor('song.restoreVersion')).args).toEqual({ id: 'v1' });
    const cut = await rows(page).evaluateAll((els) =>
      els.flatMap((el) =>
        [...el.querySelectorAll('span, button')]
          .filter((n) => n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.textContent),
      ),
    );
    expect(cut).toEqual([]);
  });
});

test.describe('OPEN SONG', () => {
  const DIR = '/home/test/Music/KrasiBeats';
  test.use({
    coreOptions: {
      songs: [
        { name: 'Guitar-Test', path: `${DIR}/Guitar-Test`, modified: '2026-01-20T14:32:00.000Z' },
        { name: 'Second Song', path: `${DIR}/Second Song`, modified: '2026-01-19T19:00:00.000Z' },
        { name: 'Old Song', path: `${DIR}/Old Song`, modified: '2025-06-03T19:00:00.000Z' },
      ],
    },
  });

  test('says when each song was last changed, and a click on the time opens it too', async ({
    page,
    core,
  }) => {
    await page.clock.setFixedTime(NOW);
    await openApp(page, core);
    await page.locator('.songname').click();
    await page.getByRole('menuitem', { name: 'Open song' }).click();
    const times = page.locator('.menu .songrow .when');
    await expect(times).toHaveText(['TODAY 14:32', 'YESTERDAY 19:00', '3 JUN 2025']);
    // For screen readers the time belongs to its song.
    await expect(page.getByRole('menuitem', { name: 'Second Song' })).toHaveAccessibleDescription(
      'last changed YESTERDAY 19:00',
    );
    const at = (await times.nth(1).boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    expect((await core.waitFor('song.open')).args).toEqual({ path: `${DIR}/Second Song` });
  });
});
