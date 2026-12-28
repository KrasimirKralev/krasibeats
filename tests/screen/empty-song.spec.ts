// A song without a single clip says how to begin: one sentence and four buttons in the middle of
// the lanes. It covers no track header, takes no keys, and goes with the first clip or take.
import type { Page } from '@playwright/test';
import { expect, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const card = (page: Page) => page.getByRole('region', { name: 'Empty song' });

/** The fixture's five tracks with nothing on them, the view at bar 1. */
async function openEmpty(page: Page, core: MockCore): Promise<void> {
  for (const track of core.song.tracks) track.clips = [];
  core.song.session.loop.on = false;
  await openApp(page, core, { empty: true, place: { start: 0, pxPerBeat: 15.5, cursor: 0 } });
}

test('a song without a clip says how to begin; one with a clip does not', async ({
  page,
  core,
}) => {
  await openEmpty(page, core);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(/^Arm a track.*, press.*REC.*, play\./i);
  await expect(card(page).getByRole('button')).toHaveText([
    'Open the demo song',
    'Import audio…',
    'Drums from a link…',
    'Audio settings',
  ]);
  // The first clip takes it away, and undoing that clip brings it back.
  await page.mouse.dblclick(1200, await laneY(page, 3));
  await expect(page.locator('.clip')).toHaveCount(1);
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.clip')).toHaveCount(0);
  await expect(card(page)).toBeVisible();
});

test('a song with clips never shows it', async ({ page, core }) => {
  await openApp(page, core);
  await expect(card(page)).toHaveCount(0);
});

test('OPEN THE DEMO SONG opens it, one press only while it is made', async ({ page, core }) => {
  await openEmpty(page, core);
  core.holdCommand('song.demo', true);
  await card(page).getByRole('button', { name: 'Open the demo song' }).click();
  const busy = card(page).getByRole('button', { name: 'Opening the demo song…' });
  await expect(busy).toBeDisabled();
  core.holdCommand('song.demo', false);
  await expect(page.locator('.songname')).toContainText('DEMO SONG');
  await expect(page.locator('.clip').first()).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  expect(core.edits()).toEqual([{ name: 'song.demo', args: {} }]);
});

test('a refused demo song is the sentence of the core, and can be tried again', async ({
  page,
  core,
}) => {
  await openEmpty(page, core);
  core.failNext('song.demo', 'Could not make the demo song: the disk is full');
  await card(page).getByRole('button', { name: 'Open the demo song' }).click();
  await expect(page.locator('.toast')).toContainText('the disk is full');
  await expect(card(page).getByRole('button', { name: 'Open the demo song' })).toBeEnabled();
});

test('it is away while a take counts in and records, and back when the take left nothing', async ({
  page,
  core,
}) => {
  await openEmpty(page, core);
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(card(page)).toHaveCount(0);
  // The card goes with the first word of the take. That the song rolls comes 33 ms later here, and a
  // Space before that would be PLAY.
  await expect(page.locator('.t-play')).toContainText(/stop/i);
  await page.keyboard.press('Space');
  await core.waitFor('transport.stop');
  core.emit('recorded', { clipIds: [], takeNumber: 1, nothing: 'empty' });
  await expect(card(page)).toBeVisible();
});

test('it takes no focus and no key, and the lanes beside it answer the mouse', async ({
  page,
  core,
}) => {
  await openEmpty(page, core);
  await expect(card(page)).toBeVisible();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press('Space');
  await expect(page.locator('.t-play')).toContainText(/stop/i);
  await page.keyboard.press('Space');
  await core.waitFor('transport.stop');
  // Left of the card, on the lanes its box spans: a click still puts the cursor there.
  const box = (await card(page).boundingBox())!;
  const lanes = (await page.locator('.lanes').boundingBox())!;
  await page.mouse.click(lanes.x + 4 * 15.5 + 1, box.y + box.height / 2);
  await expect(page.locator('.t-pos b')).toHaveText('2.1.1');
  // A press on the card's own words is not a press on the song under them.
  await page.mouse.click(box.x + box.width - 6, box.y + 6);
  await expect(page.locator('.t-pos b')).toHaveText('2.1.1');
  // The buttons are reached with Tab, and Space on one of them plays, as everywhere.
  await card(page).getByRole('button', { name: 'Audio settings' }).focus();
  await page.keyboard.press('Space');
  await core.waitFor('transport.play', 2);
});

test('without a single track it says to add one first', async ({ page, core }) => {
  core.song.tracks = [];
  await openApp(page, core, { empty: true });
  await expect(card(page)).toContainText(/^Add a track with \+ AUDIO, then arm it/i);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await expect(card(page)).toContainText(/^Arm a track/i);
});

for (const [width, height] of [
  [1280, 720],
  [1570, 824],
] as const) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('it stands whole on the lanes, clear of every track header', async ({ page, core }) => {
      await openEmpty(page, core);
      await expect(card(page)).toBeVisible();
      const seen = await page.evaluate(() => {
        const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const [c, tracks, heads] = [box('.emptysong .es-card'), box('.tracks'), box('.headcol')];
        return {
          // Its hard shadow (4 px) included.
          inLanes:
            c.top >= tracks.top && c.bottom + 4 <= tracks.bottom && c.right + 4 <= innerWidth,
          clearOfHeaders: c.left >= heads.right,
          centred: Math.abs((c.left + c.right) / 2 - (heads.right + tracks.right) / 2) < 12,
          cut: [...document.querySelectorAll('.emptysong *')]
            .filter((n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0)
            .map((n) => n.textContent),
        };
      });
      expect(seen).toEqual({ inLanes: true, clearOfHeaders: true, centred: true, cut: [] });
      // The headers are the ones that answer where they are.
      await page.getByRole('button', { name: 'Arm RHYTHM for recording' }).click();
      await core.waitFor('track.arm');
    });
  });
}
