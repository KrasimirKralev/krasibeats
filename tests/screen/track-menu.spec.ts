// The right-click menu on a track (its header in the song, its name in the mixer): rename,
// colour, move and DELETE TRACK, where the hand already is.
import { beatX, expect, laneY, meanwhile, openApp, test } from './helpers.ts';
import type { Locator, Page } from '@playwright/test';

const menu = (page: Page) => page.getByRole('menu', { name: /^Track / });
const item = (page: Page, name: string) =>
  menu(page).getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });
const header = (page: Page, trackId: string): Locator =>
  page.locator('.hd', { has: page.locator(`[data-track-name="${trackId}"]`) });
const names = (page: Page) =>
  page.locator('[data-track-name]').evaluateAll((els) => els.map((e) => e.textContent));
/** A right-click on the header's name: the plainest place on it. */
const rightClickTrack = (page: Page, trackId: string) =>
  page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });

test('right-click a track: its menu opens at the pointer and the track is chosen', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const name = page.locator('[data-track-name="t24"]');
  const box = (await name.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + 10, { button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAccessibleName('Track LEAD');
  // Its own seven, then (an audio track) what can be made from its recording.
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^RENAME\s*F2$/,
    /^MOVE UP\s*ALT\+↑$/,
    /^MOVE DOWN\s*ALT\+↓$/,
    /^GROUP TRACKS…$/,
    /^DUPLICATE TRACK$/,
    /^DOUBLE TRACK$/,
    /^DELETE TRACK$/,
    /^MAKE DRUMS FROM THIS$/,
    /^MAKE BASS FROM THIS$/,
    /^CONSOLIDATE CLIPS$/,
    /^CHECK SYNC…$/,
  ]);
  await expect(menu(page).getByRole('menuitemradio')).toHaveCount(5);
  const at = (await menu(page).boundingBox())!;
  expect(Math.abs(at.x - (box.x + 20))).toBeLessThanOrEqual(4);
  expect(Math.abs(at.y - (box.y + 10))).toBeLessThanOrEqual(4);
  // The menu acts on the track under the pointer, and shows it.
  await expect(header(page, 't24')).toHaveClass(/selected/);
  // Opening a menu is not an edit.
  expect(core.edits()).toEqual([]);
});

test('DELETE TRACK removes the track and says how to get it back', async ({ page, core }) => {
  await openApp(page, core);
  await expect(page.locator('.hd')).toHaveCount(5);
  await rightClickTrack(page, 't24');
  await item(page, 'DELETE TRACK').click();
  const cmd = await core.waitFor('track.remove');
  expect(cmd.args).toEqual({ trackId: 't24' });
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('.hd')).toHaveCount(4);
  expect(await names(page)).not.toContain('LEAD');
  await expect(page.locator('.toast')).toContainText('LEAD deleted');
  await expect(page.locator('.toast')).toContainText('CTRL+Z');
  // And Ctrl+Z does bring it back.
  await page.keyboard.press('Control+z');
  await expect(page.locator('.hd')).toHaveCount(5);
  expect(await names(page)).toContain('LEAD');
});

test('a refused delete says why and deletes nothing', async ({ page, core }) => {
  await openApp(page, core);
  core.failNext('track.remove', 'That track is recording; stop recording first');
  await rightClickTrack(page, 't24');
  await item(page, 'DELETE TRACK').click();
  await core.waitFor('track.remove');
  await expect(page.locator('.toast')).toContainText('stop recording first');
  await expect(page.locator('.toast')).not.toContainText('deleted');
  await expect(page.locator('.hd')).toHaveCount(5);
});

test('RENAME opens the name for typing', async ({ page, core }) => {
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  await item(page, 'RENAME').click();
  const input = page.getByRole('textbox', { name: 'Track name' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('LEAD');
  await input.fill('SOLO GUITAR');
  await input.press('Enter');
  const cmd = await core.waitFor('track.rename');
  expect(cmd.args).toEqual({ trackId: 't24', name: 'SOLO GUITAR' });
  expect(await names(page)).toContain('SOLO GUITAR');
});

test('a colour in the menu recolours the track', async ({ page, core }) => {
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  const colours = menu(page).getByRole('menuitemradio');
  await expect(colours).toHaveCount(5);
  // The track's own colour is the one ticked.
  await expect(menu(page).getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(
    'Colour pink',
  );
  await menu(page).getByRole('menuitemradio', { name: 'Colour green' }).click();
  const cmd = await core.waitFor('track.setColor');
  expect(cmd.args).toEqual({ trackId: 't24', color: 'green' });
  await expect(menu(page)).toHaveCount(0);
  const stripe = header(page, 't24').locator('.stripe');
  const green = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.background = 'var(--c-green)';
    document.body.append(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  });
  await expect(stripe).toHaveCSS('background-color', green);
});

test('MOVE UP and MOVE DOWN move the track; the ends are off', async ({ page, core }) => {
  await openApp(page, core);
  const before = await names(page);
  await rightClickTrack(page, 't1');
  await expect(item(page, 'MOVE UP')).toBeDisabled();
  await expect(item(page, 'MOVE DOWN')).toBeEnabled();
  await item(page, 'MOVE DOWN').click();
  const cmd = await core.waitFor('track.move');
  expect(cmd.args).toEqual({ trackId: 't1', toIndex: 1 });
  await expect.poll(() => names(page)).toEqual([before[1], before[0], ...before.slice(2)]);

  const lastId = await page.locator('[data-track-name]').last().getAttribute('data-track-name');
  await rightClickTrack(page, lastId!);
  await expect(item(page, 'MOVE DOWN')).toBeDisabled();
  await expect(item(page, 'MOVE UP')).toBeEnabled();
});

test('DUPLICATE TRACK: the copy with its clips right below, chosen; one Ctrl+Z takes it out', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const before = await names(page);
  const clips = await page.locator('[data-lane="t24"] .clip').count();
  await rightClickTrack(page, 't24');
  await item(page, 'DUPLICATE TRACK').click();
  expect((await core.waitFor('track.duplicate')).args).toEqual({ trackId: 't24' });
  await expect(menu(page)).toHaveCount(0);
  await expect
    .poll(() => names(page))
    .toEqual(['RHYTHM', 'DOUBLE', 'LEAD', 'LEAD 2', 'DRUMS', 'VOCALS']);
  await expect(page.locator('.hd').nth(3)).toHaveClass(/selected/);
  await expect(page.locator('.lane').nth(3).locator('.clip')).toHaveCount(clips);
  await page.keyboard.press('Control+z');
  await expect.poll(() => names(page)).toEqual(before);
});

test('DOUBLE TRACK: an empty track with the same sound, the two panned apart, the new one armed', async ({
  page,
  core,
}) => {
  core.song.session.tracks.t24!.input = 'in1';
  await openApp(page, core);
  await page.getByRole('button', { name: 'Arm LEAD for recording' }).click();
  await core.waitFor('track.arm');
  await rightClickTrack(page, 't24');
  await expect(item(page, 'DOUBLE TRACK')).toHaveAccessibleDescription(
    'Same sound on a new track, panned apart, armed for your second take',
  );
  await item(page, 'DOUBLE TRACK').click();
  expect((await core.waitFor('track.double')).args).toEqual({ trackId: 't24' });
  await expect
    .poll(() => names(page))
    .toEqual(['RHYTHM', 'DOUBLE', 'LEAD', 'LEAD 2', 'DRUMS', 'VOCALS']);
  await expect(page.locator('.hd').nth(3)).toHaveClass(/selected/);
  await expect(page.locator('.lane').nth(3).locator('.clip')).toHaveCount(0);
  const armed = (name: string) =>
    page.getByRole('button', { name: `Arm ${name} for recording`, exact: true });
  await expect(armed('LEAD 2')).toHaveAttribute('aria-pressed', 'true');
  await expect(armed('LEAD')).toHaveAttribute('aria-pressed', 'false');
  const pan = (name: string) =>
    page
      .getByRole('group', { name: `${name} channel`, exact: true })
      .getByRole('slider', { name: 'PAN' });
  await expect(pan('LEAD')).toHaveAttribute('aria-valuetext', 'L70');
  await expect(pan('LEAD 2')).toHaveAttribute('aria-valuetext', 'R70');
  // The first track changed as well, perhaps with the mixer hidden: a word on it.
  await expect(page.locator('.notice')).toHaveText(
    'LEAD 2 is armed for your second take · LEAD and LEAD 2 are panned apart',
  );
});

test('DOUBLE TRACK on a track without an input says that the new one needs one', async ({
  page,
  core,
}) => {
  core.song.session.tracks.t24!.input = 'none';
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  await item(page, 'DOUBLE TRACK').click();
  // It has the first one's input, so none: armed or not, nothing would be recorded on it.
  await expect(page.locator('.notice')).toHaveText(
    'LEAD 2 needs an input for your second take · LEAD and LEAD 2 are panned apart',
  );
});

for (const [row, command] of [
  ['DUPLICATE TRACK', 'track.duplicate'],
  ['DOUBLE TRACK', 'track.double'],
] as const)
  test(`${row}: a track clicked before the new one is there stays the chosen one`, async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.holdCommand(command, true);
    await rightClickTrack(page, 't24');
    await item(page, row).click();
    await core.waitFor(command);
    await page.locator('[data-track-name="t1"]').click();
    core.holdCommand(command, false);
    await expect(page.locator('.hd')).toHaveCount(6);
    await page.waitForTimeout(300);
    await expect(page.locator('.hd.selected')).toHaveCount(1);
    await expect(page.locator('.hd.selected')).toContainText('RHYTHM');
  });

test('DOUBLE TRACK: nothing is said about the new track in another song opened meanwhile', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  core.holdCommand('track.double', true);
  await rightClickTrack(page, 't24');
  await item(page, 'DOUBLE TRACK').click();
  await core.waitFor('track.double');
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  core.holdCommand('track.double', false);
  await page.waitForTimeout(400);
  expect(await page.locator('.notice').allTextContents()).toEqual([]);
});

test('on a drum track DOUBLE TRACK is greyed and says why; DUPLICATE TRACK copies it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't5');
  await expect(item(page, 'DOUBLE TRACK')).toBeDisabled();
  await expect(item(page, 'DOUBLE TRACK')).toHaveAccessibleDescription(
    'Only an audio track can be doubled',
  );
  await item(page, 'DUPLICATE TRACK').click();
  await core.waitFor('track.duplicate');
  await expect
    .poll(() => names(page))
    .toEqual(['RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'DRUMS 2', 'VOCALS']);
});

test('refused during a take, both rows say why in the core’s words and nothing changes', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  for (const [row, command] of [
    ['DUPLICATE TRACK', 'track.duplicate'],
    ['DOUBLE TRACK', 'track.double'],
  ] as const) {
    core.failNext(command, `${command}: stop recording first`);
    await rightClickTrack(page, 't24');
    await item(page, row).click();
    await expect(page.locator('.toasts')).toContainText(`${command}: stop recording first`);
  }
  await expect(page.locator('.hd')).toHaveCount(5);
  // Now, not within the next seconds: a word goes by itself.
  expect(await page.locator('.notice').count()).toBe(0);
});

test('the same menu opens on a right-click on the track name in the mixer', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page
    .getByRole('group', { name: 'LEAD channel' })
    .locator('.sname')
    .click({ button: 'right' });
  await expect(menu(page)).toHaveAccessibleName('Track LEAD');
  await item(page, 'DELETE TRACK').click();
  expect((await core.waitFor('track.remove')).args).toEqual({ trackId: 't24' });
});

test('keys in the menu: arrows walk it, Enter picks, Esc closes and nothing else', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  await expect(item(page, 'RENAME')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'MOVE UP')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item(page, 'CHECK SYNC')).toBeFocused();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
  await expect(item(page, 'DELETE TRACK')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
  await expect(page.locator('.hd')).toHaveCount(5);
});

test('only one menu at a time: a right-click on the lanes swaps the track menu for EDIT', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(await beatX(page, 70), await laneY(page, 0), { button: 'right' });
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByRole('menu', { name: 'Edit' })).toBeVisible();
  // And back: the track menu takes the place of EDIT.
  await rightClickTrack(page, 't1');
  await expect(page.getByRole('menu', { name: 'Edit' })).toHaveCount(0);
  await expect(menu(page)).toHaveAccessibleName('Track RHYTHM');
  // A plain click elsewhere closes it.
  await page.mouse.click(await beatX(page, 70), await laneY(page, 2));
  await expect(menu(page)).toHaveCount(0);
});

test('the keyboard opens it too: the menu key on a track name', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('[data-track-name="t24"]').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toHaveAccessibleName('Track LEAD');
  const at = (await menu(page).boundingBox())!;
  const head = (await header(page, 't24').boundingBox())!;
  // Next to its track, not in a corner of the window.
  expect(at.x).toBeGreaterThanOrEqual(head.x);
  expect(at.x).toBeLessThanOrEqual(head.x + head.width);
  expect(at.y).toBeGreaterThanOrEqual(head.y);
  expect(at.y).toBeLessThanOrEqual(head.y + head.height);
  // Closed by a key, the focus is back on the name: from there the keyboard goes on.
  for (const key of ['Escape', 'Tab']) {
    await page.keyboard.press(key);
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator('[data-track-name="t24"]')).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await expect(menu(page)).toBeVisible();
  }
});

test.describe('in the smallest window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('the whole menu fits, no word of it is cut, and the line stays under its row', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page
      .getByRole('group', { name: 'LEAD channel' })
      .locator('.sname')
      .click({ button: 'right' });
    const seen = await menu(page).evaluate((el) => {
      const box = el.getBoundingClientRect();
      const row = [...el.querySelectorAll('[role=menuitem]')].find((b) =>
        b.textContent?.startsWith('DOUBLE TRACK'),
      )!;
      const line = document.getElementById(row.getAttribute('aria-describedby') ?? '');
      const at = line?.getBoundingClientRect();
      return {
        inWindow: box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
        whole: el.scrollHeight <= el.clientHeight,
        cut: [...el.querySelectorAll('*')]
          .filter((n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0)
          .map((n) => n.textContent),
        under: at ? at.top - row.getBoundingClientRect().bottom : null,
        // The words wrap, in two lines: neither a wide menu nor a paragraph.
        wide: box.width,
        lines: line
          ? Math.round((at!.height - 8) / parseFloat(getComputedStyle(line).lineHeight))
          : 0,
      };
    });
    expect(seen).toMatchObject({ inWindow: true, whole: true, cut: [] });
    expect(Math.abs(seen.under ?? 99)).toBeLessThanOrEqual(6);
    expect(seen.wide).toBeLessThan(300);
    expect(seen.lines).toBe(2);
  });
});

test.describe('with more tracks than the song area shows', () => {
  test.use({ viewport: { width: 1570, height: 824 } });

  test('a track made from the mixer’s menu comes into view', async ({ page, core }) => {
    await openApp(page, core);
    const view = (await page.locator('.tracks').boundingBox())!;
    await page
      .getByRole('group', { name: 'VOCALS channel' })
      .locator('.sname')
      .click({ button: 'right' });
    await item(page, 'DOUBLE TRACK').click();
    await core.waitFor('track.double');
    const made = page.locator('.hd').last();
    await expect(made.locator('.hname')).toHaveText('VOCALS 2');
    await expect
      .poll(async () => {
        const b = (await made.boundingBox())!;
        return b.y >= view.y && b.y + b.height <= view.y + view.height + 1;
      })
      .toBe(true);
  });

  test('RENAME from the mixer shows the name field of a track that was scrolled away', async ({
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
    const hidden = (await header(page, 't1').boundingBox())!;
    // RHYTHM's header is above the song area now.
    expect(hidden.y + hidden.height).toBeLessThanOrEqual(view.y + 1);

    await page
      .getByRole('group', { name: 'RHYTHM channel' })
      .locator('.sname')
      .click({ button: 'right' });
    await item(page, 'RENAME').click();
    const input = page.getByRole('textbox', { name: 'Track name' });
    await expect(input).toBeFocused();
    await expect
      .poll(async () => {
        const b = (await input.boundingBox())!;
        return b.y >= view.y && b.y + b.height <= view.y + view.height;
      })
      .toBe(true);

    // Only the track list moved: the header still sits beside its own lane, and no other box
    // (the page, the song area, the lanes) was scrolled to bring the field into view.
    const row = (await page.locator('.hcell').first().boundingBox())!;
    const lane = (await page.locator('[data-lane="t1"]').boundingBox())!;
    expect(Math.abs(row.y - lane.y)).toBeLessThanOrEqual(1);
    const moved = await input.evaluate((el) => {
      const out: string[] = [];
      for (let p = el.parentElement; p; p = p.parentElement) {
        const own = p.classList.contains('tracks');
        if (p.scrollLeft !== 0 || (!own && p.scrollTop !== 0)) out.push(p.className || p.tagName);
      }
      if (window.scrollX !== 0 || window.scrollY !== 0) out.push('window');
      return out;
    });
    expect(moved).toEqual([]);

    await input.fill('CRUNCH');
    await input.press('Enter');
    expect((await core.waitFor('track.rename')).args).toEqual({ trackId: 't1', name: 'CRUNCH' });
  });
});
