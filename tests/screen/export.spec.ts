// EXPORT… (the song menu, Ctrl+Shift+E): MP3, WAV or STEMS of the whole song, the selection or
// the loop, as mixed or at streaming loudness. The one-click MP3 row keeps its own specs
// (shell.spec.ts).
import type { Page } from '@playwright/test';
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';

const DIR = '/home/test/Music/KrasiBeats/Guitar-Test/exports';
const panel = (page: Page) => page.getByRole('dialog', { name: 'Export' });
const choice = (page: Page, name: string) =>
  panel(page).getByRole('radio', { name: new RegExp(`^${name}\\b`) });
const exportsSent = (commands: { name: string }[]) =>
  commands.filter((c) => c.name.startsWith('export.')).map((c) => c.name);

/** The KrasiBeats window's shell, which can show a file in the file manager. */
async function withShell(page: Page): Promise<() => Promise<string>> {
  await page.addInitScript(() => {
    (window as unknown as { kbShell: unknown }).kbShell = {
      showItem: (p: string) => ((window as unknown as { shown: string }).shown = p),
    };
  });
  return () => page.evaluate(() => (window as unknown as { shown: string }).shown);
}

test('EXPORT… starts as the one-click MP3 would, and says what came out', async ({
  page,
  core,
}) => {
  const shown = await withShell(page);
  await openApp(page, core);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: /^Export…/ }).click();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
  // The fixture's loop is on, so the loop is what goes out.
  await expect(choice(page, 'MP3')).toBeChecked();
  await expect(choice(page, 'LOOP')).toBeChecked();
  await expect(choice(page, 'AS MIXED')).toBeChecked();
  await expect(panel(page)).toContainText('Bars 31–32.');
  await panel(page).getByRole('button', { name: 'Export MP3' }).click();
  expect((await core.waitFor('export.mp3')).args).toEqual({ start: 120, end: 128 });
  await expect(panel(page)).toContainText('Saved: Guitar-Test-2026-01-15.mp3');
  await expect(panel(page)).toContainText('Loudness −9.3 LUFS · peak −0.4 dB');
  await panel(page).getByRole('button', { name: 'Show in folder' }).click();
  expect(await shown()).toBe(`${DIR}/Guitar-Test-2026-01-15.mp3`);
  // Its result is on the panel: no toast says it a second time.
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('a WAV of the whole song at streaming loudness', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('Control+Shift+E');
  await panel(page).getByText('WAV', { exact: true }).click();
  await panel(page).getByText('WHOLE SONG', { exact: true }).click();
  await panel(page).getByText('STREAMING', { exact: true }).click();
  await panel(page).getByRole('button', { name: 'Export WAV' }).click();
  expect((await core.waitFor('export.wav')).args).toEqual({ loudness: 'streaming' });
  await expect(panel(page)).toContainText('Loudness −14.0 LUFS · peak −1.0 dB');
  // A plain browser has no file manager to open: the whole path is there to read instead.
  await expect(panel(page)).toContainText(`Saved: ${DIR}/Guitar-Test-2026-01-15.wav`);
  await expect(panel(page).getByRole('button', { name: 'Show in folder' })).toHaveCount(0);
});

test('STEMS: a WAV per track that has clips, always as mixed', async ({ page, core }) => {
  const shown = await withShell(page);
  // A track with nothing on it makes no file.
  core.song.tracks[1]!.clips = [];
  await openApp(page, core);
  await page.keyboard.press('Control+Shift+E');
  await panel(page).getByText('STREAMING', { exact: true }).click();
  await panel(page).getByText('STEMS', { exact: true }).click();
  await expect(choice(page, 'AS MIXED')).toBeDisabled();
  await expect(choice(page, 'AS MIXED')).toBeChecked();
  await expect(choice(page, 'STREAMING')).toBeDisabled();
  await expect(panel(page)).toContainText('Stems keep the loudness of your mix.');
  await panel(page).getByRole('button', { name: 'Export stems' }).click();
  expect((await core.waitFor('export.stems')).args).toEqual({ start: 120, end: 128 });
  await expect(panel(page)).toContainText('Saved: 4 stems in Guitar-Test-2026-01-15-stems');
  await expect(panel(page)).not.toContainText('LUFS ·');
  // The folder opens on its files, not on the folder above it.
  await panel(page).getByRole('button', { name: 'Show in folder' }).click();
  expect(await shown()).toBe(`${DIR}/Guitar-Test-2026-01-15-stems/RHYTHM.wav`);
  // Back to a file with one loudness: the choice made before is still there.
  await panel(page).getByText('MP3', { exact: true }).click();
  await expect(choice(page, 'STREAMING')).toBeChecked();
});

test('SELECTION follows what is selected while the panel is open, and says so without one', async ({
  page,
  core,
}) => {
  core.song.session.loop.on = false;
  await openApp(page, core);
  await page.keyboard.press('Control+Shift+E');
  await expect(choice(page, 'WHOLE SONG')).toBeChecked();
  await expect(choice(page, 'SELECTION')).toBeDisabled();
  await expect(panel(page)).toContainText('Nothing selected. Drag across the song to select.');
  await drag(
    page,
    [await beatX(page, 108), await laneY(page, 0)],
    [await beatX(page, 116), await laneY(page, 0)],
  );
  // Not modal: the song was selected with the panel open, and that is now what goes out.
  await expect(choice(page, 'SELECTION')).toBeChecked();
  await expect(panel(page)).toContainText('Bars 28–29.');
  await panel(page).getByRole('button', { name: 'Export MP3' }).click();
  expect((await core.waitFor('export.mp3')).args).toEqual({ start: 108, end: 116 });
  // A choice made by hand stays; one that is gone falls back.
  await panel(page).getByText('LOOP', { exact: true }).click();
  await expect(choice(page, 'LOOP')).toBeChecked();
  await panel(page).getByText('SELECTION', { exact: true }).click();
  await page.mouse.click(await beatX(page, 100), await laneY(page, 0, 80));
  await expect(choice(page, 'SELECTION')).toBeDisabled();
  await expect(choice(page, 'WHOLE SONG')).toBeChecked();
});

test('while it renders the button waits, the menu says so, and a closed panel ends in a toast', async ({
  page,
  core,
}) => {
  const shown = await withShell(page);
  await openApp(page, core);
  core.holdCommand('export.wav', true);
  await page.keyboard.press('Control+Shift+E');
  await panel(page).getByText('WAV', { exact: true }).click();
  await panel(page).getByRole('button', { name: 'Export WAV' }).click();
  await expect(panel(page).getByRole('status')).toHaveText(
    'EXPORTING WAV… (the loop (bars 31–32))',
  );
  await expect(panel(page).getByRole('button', { name: 'Export WAV' })).toBeDisabled();
  // The rest of the window goes on, and the panel may be closed meanwhile.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await page.locator('.songname').click();
  await expect(page.locator('.menu .item.busy')).toHaveText(
    'Exporting WAV… · the loop (bars 31–32)',
  );
  await page.keyboard.press('Escape');
  core.holdCommand('export.wav', false);
  const toast = page.locator('.toast').filter({ hasText: 'WAV saved' });
  await expect(toast).toContainText(`WAV saved: ${DIR}/Guitar-Test-2026-01-15.wav`);
  await toast.getByRole('button', { name: 'Show in folder' }).click();
  expect(await shown()).toBe(`${DIR}/Guitar-Test-2026-01-15.wav`);
  expect(exportsSent(core.commands)).toEqual(['export.wav']);
  // Opened again it is ready for the next one, with no old result on it.
  await page.keyboard.press('Control+Shift+E');
  await expect(panel(page).getByRole('button', { name: 'Export MP3' })).toBeEnabled();
  await expect(panel(page)).not.toContainText('Saved:');
});

test('by keyboard alone: Ctrl+Shift+E, the arrows, Enter; Esc gives the focus back', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Control+Shift+E');
  await expect(choice(page, 'MP3')).toBeFocused();
  const cursor = await page.locator('.t-pos b').textContent();
  await page.keyboard.press('ArrowDown');
  await expect(choice(page, 'WAV')).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(choice(page, 'LOOP')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  // SELECTION is greyed, so the arrow goes past it, round to WHOLE SONG.
  await expect(choice(page, 'WHOLE SONG')).toBeChecked();
  // Space is play and stop here as everywhere, and the arrows moved no cursor.
  await page.keyboard.press('Space');
  await expect(page.locator('.t-play')).toContainText(/stop/i);
  await page.keyboard.press('Space');
  await core.waitFor('transport.stop');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('export.wav')).args).toEqual({});
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.songname')).toBeFocused();
  await expect(page.locator('.t-pos b')).toHaveText(cursor!);
  // The key closes it too, and it never split a clip on the way.
  await page.keyboard.press('Control+Shift+E');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Control+Shift+E');
  await expect(panel(page)).toHaveCount(0);
  expect(core.edits().filter((c) => c.name.startsWith('clip.'))).toEqual([]);
});

test('a refusal is the sentence of the core, and the panel is ready again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Control+Shift+E');
  core.failNext('export.mp3', 'Stop recording first');
  await panel(page).getByRole('button', { name: 'Export MP3' }).click();
  await expect(page.locator('.toast')).toContainText('Stop recording first');
  await expect(panel(page)).toContainText('The export did not finish.');
  await expect(panel(page).getByRole('button', { name: 'Export MP3' })).toBeEnabled();
});

test.describe('in the smallest window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('every row of the song menu is inside the window and nothing lies over it', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.locator('.songname').click();
    const rows = page.getByRole('menuitem');
    await expect(rows.first()).toBeVisible();
    await page.waitForTimeout(250);
    const hidden = await rows.evaluateAll((els) =>
      els
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const inside = r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
          return ![6, r.width / 2, r.width - 6].every((x) =>
            [3, r.height - 3].every((y) =>
              el.contains(document.elementFromPoint(r.left + x, r.top + y)),
            ),
          )
            ? true
            : !inside;
        })
        .map((el) => el.textContent),
    );
    expect(hidden).toEqual([]);
    expect(await rows.count()).toBeGreaterThanOrEqual(6);
  });

  test('the panel stands whole in the window, with its result on it and no word cut', async ({
    page,
    core,
  }) => {
    await withShell(page);
    await openApp(page, core);
    await page.keyboard.press('Control+Shift+E');
    await panel(page).getByRole('button', { name: 'Export MP3' }).click();
    await expect(panel(page)).toContainText('Loudness');
    const box = (await panel(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(720 - 8);
    expect(box.x + box.width).toBeLessThanOrEqual(1280 - 8);
    const cut = await panel(page).evaluate((el) =>
      [...el.querySelectorAll('*')]
        .filter((n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0)
        .map((n) => `${n.tagName}.${n.className}: ${n.textContent}`),
    );
    expect(cut).toEqual([]);
  });
});

test('a core from before the loudness numbers: the file is told, no number is made up', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.route('**/api/cmd', async (route) => {
    const body = route.request().postDataJSON() as { name?: string } | null;
    if (body?.name !== 'export.mp3') return route.fallback();
    await route.fulfill({ json: { ok: true, rev: 1, result: { file: `${DIR}/Old.mp3` } } });
  });
  await page.keyboard.press('Control+Shift+E');
  await panel(page).getByRole('button', { name: 'Export MP3' }).click();
  await expect(panel(page)).toContainText(`Saved: ${DIR}/Old.mp3`);
  await expect(panel(page).getByText(/^Loudness /)).toHaveCount(0);
});
