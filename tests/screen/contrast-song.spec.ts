// The words of the song menu's panels are readable in both styles (WCAG AA), in every state.
import { lowIn } from './contrast-audit.ts';
import { beatX, drag, expect, holdTime, laneY, openApp, test } from './helpers.ts';
import { keepVersions, setAgent } from './mock-song.ts';

for (const style of ['cream', 'night'] as const) {
  test(`${style}: the export panel is readable in every state (AA)`, async ({ page, core }) => {
    await page.addInitScript(() => {
      (window as unknown as { kbShell: unknown }).kbShell = { showItem: () => undefined };
    });
    await openApp(page, core, { style });
    const low: string[] = [];
    const panel = page.getByRole('dialog', { name: 'Export' });
    await page.keyboard.press('Control+Shift+E');
    await expect(panel).toBeVisible();
    // SELECTION is greyed here and says why, the chosen rows are filled.
    low.push(...(await lowIn(page, 'the export panel')));
    core.holdCommand('export.stems', true);
    await panel.getByText('STEMS', { exact: true }).click();
    await panel.getByRole('button', { name: 'Export stems' }).click();
    await expect(panel.getByRole('status')).toContainText('EXPORTING STEMS…');
    low.push(...(await lowIn(page, 'the export panel rendering stems, loudness greyed')));
    core.holdCommand('export.stems', false);
    await expect(panel).toContainText('Saved: 5 stems in');
    low.push(...(await lowIn(page, 'the export panel with its result')));
    core.failNext('export.stems', 'Stop recording first');
    await panel.getByRole('button', { name: 'Export stems' }).click();
    await expect(panel).toContainText('The export did not finish.');
    low.push(...(await lowIn(page, 'the export panel after a refusal')));
    expect(low).toEqual([]);
  });

  test(`${style}: the empty song's card is readable (AA)`, async ({ page, core }) => {
    for (const track of core.song.tracks) track.clips = [];
    await openApp(page, core, { style, empty: true });
    await expect(page.getByRole('region', { name: 'Empty song' })).toBeVisible();
    expect(await lowIn(page, 'an empty song')).toEqual([]);
  });

  test(`${style}: the agent's model, what is selected, and no agent are readable (AA)`, async ({
    page,
    core,
  }) => {
    core.song.tracks[1]!.clips = [];
    await openApp(page, core, { style });
    const y = await laneY(page, 1);
    await drag(page, [await beatX(page, 80), y], [await beatX(page, 88), y]);
    await page.keyboard.press('Control+k');
    const agent = page.getByRole('dialog', { name: 'Agent' });
    await expect(agent.getByRole('group', { name: 'Selected in the song' })).toBeVisible();
    await expect(agent.getByRole('group', { name: 'Model' })).toBeVisible();
    const low = await lowIn(page, 'the agent with bars selected');
    setAgent(core, { available: false, why: 'The agent runs on a program that is not here.' });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(agent.getByRole('button', { name: 'Check again' })).toBeVisible();
    low.push(...(await lowIn(page, 'the agent that cannot run')));
    expect(low).toEqual([]);
  });

  test(`${style}: the agent in its own window is readable, a refusal too (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    const win = await page.context().newPage();
    await win.setViewportSize({ width: 520, height: 760 });
    await win.clock.install();
    await win.goto(`${core.url}/#view=agent&t=${core.token}`);
    const agent = win.getByRole('dialog', { name: 'Agent' });
    await expect(agent.getByRole('button', { name: 'OPUS' })).toBeVisible();
    core.failNext('agent.setModel', 'Could not save the settings: the disk is full');
    // Held: a toast that is gone when the words are measured would pass unread.
    await holdTime(win);
    await agent.getByRole('button', { name: 'OPUS' }).click();
    // It has no song window around it: the core's sentence needs a place of its own there.
    await expect(win.locator('.toast')).toContainText('the disk is full');
    expect(await lowIn(win, 'the agent window')).toEqual([]);
  });

  test(`${style}: earlier versions and the song list are readable (AA)`, async ({ page, core }) => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    await openApp(page, core, { style });
    const low: string[] = [];
    const panel = page.getByRole('dialog', { name: 'Earlier versions' });
    const open = async (row: string) => {
      await page.locator('.songname').click();
      await page.getByRole('menuitem', { name: row }).click();
    };
    await open('Earlier versions…');
    await expect(panel).toContainText('No earlier version yet.');
    low.push(...(await lowIn(page, 'no earlier version yet')));
    await page.keyboard.press('Escape');
    keepVersions(core, [
      { at: minutesAgo(1), tracks: 5, seconds: 72 },
      { at: minutesAgo(3000), tracks: 3, seconds: 60 },
    ]);
    await open('Earlier versions…');
    await panel
      .getByRole('button', { name: /^Go back to this/ })
      .last()
      .click();
    await expect(panel.getByText('YOU ARE HERE')).toBeVisible();
    low.push(...(await lowIn(page, 'the earlier versions, one just taken')));
    core.failNext('song.versions', 'the disk is full');
    await page.keyboard.press('Escape');
    await open('Earlier versions…');
    await expect(panel.getByRole('alert')).toContainText('Could not read the earlier versions');
    low.push(...(await lowIn(page, 'the earlier versions could not be read')));
    await page.keyboard.press('Escape');
    // The times beside the songs: on the open song's fill, on the plain rows, under the pointer.
    await open('Open song');
    await expect(page.locator('.songrow .when').first()).toBeVisible();
    low.push(...(await lowIn(page, 'the song list with its times')));
    await page.locator('.songrow').last().hover();
    low.push(...(await lowIn(page, 'the song list, a row under the pointer')));
    expect(low).toEqual([]);
  });

  test(`${style}: the keys overview is readable (AA)`, async ({ page, core }) => {
    await openApp(page, core, { style });
    await page.keyboard.press('F1');
    await expect(page.getByRole('dialog', { name: 'Keys' })).toBeVisible();
    expect(await lowIn(page, 'the keys overview')).toEqual([]);
  });

  test(`${style}: the song menu is readable, its version too (AA)`, async ({ page, core }) => {
    await openApp(page, core, { style });
    const open = async () => {
      await page.locator('.songname').click();
      await expect(page.locator('.songmenu .ver')).toHaveText('KrasiBeats 1.0.0');
    };
    await open();
    const low = await lowIn(page, 'the song menu');
    // A line with its key, under the pointer.
    await page.getByRole('menuitem', { name: /^Keys…/ }).hover();
    low.push(...(await lowIn(page, 'the song menu, a line under the pointer')));
    core.holdCommand('export.mp3', true);
    await page.getByRole('menuitem', { name: 'Export MP3' }).click();
    await page.keyboard.press('Escape');
    await open();
    await expect(page.locator('.songmenu')).toContainText('Exporting MP3…');
    low.push(...(await lowIn(page, 'the song menu while it exports')));
    core.holdCommand('export.mp3', false);
    expect(low).toEqual([]);
  });
}
