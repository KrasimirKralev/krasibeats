// KEYS… (?, F1, the song menu): every shortcut in one screen. That the list and the keys agree is
// compared in keys.test.ts; here it is the panel, and the rows that are in no key table.
import type { Page } from '@playwright/test';
import { keyOverview } from '../../screen/src/interaction/keys.ts';
import { grouped } from './group-helpers.ts';
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';

const panel = (page: Page) => page.getByRole('dialog', { name: 'Keys' });

test('? and F1 open the keys and close them again, Esc too; in a text field ? is a letter', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Shift+Slash');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Shift+Slash');
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.press('F1');
  await expect(panel(page)).toBeVisible();
  // The song goes on under it: Space plays, as everywhere.
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: /^Keys…/ }).click();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('F1');
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.press('Control+k');
  const field = page.getByRole('textbox', { name: 'Tell the agent' });
  await field.press('Shift+Slash');
  await expect(field).toHaveValue('?');
  await expect(panel(page)).toHaveCount(0);
});

for (const [width, height] of [
  [1280, 720],
  [1570, 824],
] as const) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('every shortcut is there in one screen: nothing to scroll, nothing cut', async ({
      page,
      core,
    }) => {
      await openApp(page, core);
      await page.keyboard.press('F1');
      await expect(panel(page)).toBeVisible();
      const shown = await panel(page).evaluate((el) => {
        const box = el.getBoundingClientRect();
        const whole = (r: DOMRect) =>
          r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
        return {
          rows: [...el.querySelectorAll('dl > div')].map((row) => ({
            keys: [...row.querySelectorAll('kbd')].map((k) => k.textContent),
            words: row.querySelector('dd')?.textContent,
          })),
          titles: [...el.querySelectorAll('h2')].map((h) => h.textContent),
          scrolls: el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth,
          inWindow: box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
          outside: [...el.querySelectorAll('kbd, dd, h2')]
            .filter((n) => !whole(n.getBoundingClientRect()))
            .map((n) => n.textContent),
          // Keys that run into the words beside them: any chip, also one on a wrapped line.
          into: [...el.querySelectorAll('dl > div')]
            .filter((row) => {
              const words = row.querySelector('dd')!.getBoundingClientRect().left;
              const keys = [...row.querySelectorAll('kbd')];
              return keys.some((k) => k.getBoundingClientRect().right > words);
            })
            .map((row) => row.textContent),
        };
      });
      const all = keyOverview();
      expect(shown.titles).toEqual(all.map((s) => s.title));
      expect(shown.rows).toEqual(all.flatMap((s) => s.rows));
      expect(shown).toMatchObject({ scrolls: false, inWindow: true, outside: [], into: [] });
    });
  });
}

test('the keys of one control, and the mouse with a key held, do what their rows say', async ({
  page,
  core,
}) => {
  const [rhythm] = core.song.tracks;
  core.song.markers = [{ id: 'm1', name: 'CHORUS', beat: 80 }];
  const groupId = grouped(core, ['t5', 't99'], 'BAND');
  await openApp(page, core);
  const words = keyOverview().flatMap((s) => s.rows.map((r) => `${r.keys.join(' ')}: ${r.words}`));

  expect(words).toContain('F2: Rename the track, group or marker');
  const name = page.locator('.hname', { hasText: 'RHYTHM' });
  await name.focus();
  await page.keyboard.press('F2');
  await expect(page.getByRole('textbox', { name: 'Track name' })).toBeFocused();
  await page.keyboard.press('Escape');
  const group = page.locator('.hname', { hasText: 'BAND' });
  await group.focus();
  await page.keyboard.press('F2');
  await expect(page.getByRole('textbox', { name: 'Group name' })).toBeFocused();
  await page.keyboard.press('Escape');
  const marker = page.locator('.marker');
  await marker.focus();
  await page.keyboard.press('F2');
  await expect(page.getByRole('textbox', { name: 'Marker name' })).toBeFocused();
  await page.keyboard.press('Escape');

  expect(words).toContain('ENTER DEL: Go to the marker, remove it');
  await marker.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.t-pos b')).toHaveText('21.1.1');
  await page.keyboard.press('Delete');
  expect((await core.waitFor('marker.remove')).args).toEqual({ markerId: 'm1' });

  expect(words).toContain('ALT+↑ ALT+↓: Move the track or group up, down');
  await name.focus();
  await page.keyboard.press('Alt+ArrowDown');
  expect((await core.waitFor('track.move')).args).toMatchObject({
    trackId: rhythm!.id,
    toIndex: 1,
  });
  await group.focus();
  await page.keyboard.press('Alt+ArrowUp');
  expect((await core.waitFor('group.move')).args).toEqual({ groupId, toIndex: 2 });
  await expect(page.locator('.hname').last()).toHaveText('LEAD');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('.hname').last()).toHaveText('VOCALS');

  expect(words).toContain('↑ ↓: Turn it up, down · SHIFT: finer');
  const fader = page.locator('.fader[aria-label="RHYTHM volume"]');
  const start = Number(await fader.getAttribute('aria-valuenow'));
  await fader.focus();
  await page.keyboard.press('ArrowUp');
  await expect(fader).toHaveAttribute('aria-valuenow', String(start + 0.5));
  await page.keyboard.press('Shift+ArrowDown');
  await expect(fader).toHaveAttribute('aria-valuenow', String(start + 0.4));

  expect(words).toContain('CTRL+WHEEL: Zoom where you point');
  const clip = page.locator('.clip').first();
  const box = async () => (await clip.boundingBox())!;
  const before = await box();
  await page.mouse.move(await beatX(page, 90), await laneY(page, 0));
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await box()).width).toBeGreaterThan(before.width);

  expect(words).toContain('SHIFT+WHEEL: Along the song');
  const zoomed = await box();
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 200);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await box()).x).toBeLessThan(zoomed.x);

  expect(words).toContain('SHIFT+CLICK CTRL+CLICK: Select one more clip');
  // The whole song in the window again (W).
  await page.keyboard.press('w');
  const clips = page.locator('.lane').nth(3).locator('.clip');
  for (const key of ['Shift', 'Control'] as const) {
    await clips.nth(0).click({ position: { x: 6, y: 40 } });
    await expect(page.locator('.clip.sel')).toHaveCount(1);
    await clips.nth(1).click({ position: { x: 6, y: 40 }, modifiers: [key] });
    await expect(page.locator('.clip.sel')).toHaveCount(2);
  }

  expect(words).toContain('CTRL+DRAG: Copy the clips you drag');
  const grab = (await clips.nth(1).boundingBox())!;
  await page.keyboard.down('Control');
  await drag(page, [grab.x + 20, grab.y + 40], [grab.x + 120, grab.y + 40]);
  await page.keyboard.up('Control');
  const { args } = await core.waitFor('clip.move');
  expect(args).toMatchObject({ copy: true, clipIds: [expect.any(String), expect.any(String)] });
});

test('the keys in the drum grid do what their rows say', async ({ page, core }) => {
  await openApp(page, core);
  const words = keyOverview().flatMap((s) => s.rows.map((r) => `${r.keys.join(' ')}: ${r.words}`));
  await page.mouse.dblclick(await beatX(page, 70), await laneY(page, 3, 50));
  const grid = page.getByRole('grid', { name: /^Drum hits/ });
  await grid.focus();
  const at = (drum: string, col: number) =>
    expect(page.locator('.dcell.focus'))
      .toHaveAttribute('data-col', String(col))
      .then(() => expect(page.locator('.dcell.focus')).toHaveAttribute('data-drum', drum));
  await at('kick', 0);

  expect(words).toContain('← → ↑ ↓: Choose a place');
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowDown', 'ArrowUp'])
    await page.keyboard.press(key);
  await at('snare', 1);

  // The same place in the bar, on and back. Bars of 16 columns, four of them.
  expect(words).toContain('PAGE UP PAGE DOWN: A bar back, a bar on');
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  await at('snare', 33);
  await page.keyboard.press('PageUp');
  await at('snare', 17);

  expect(words).toContain('HOME END: To the start, to the end');
  await page.keyboard.press('End');
  await at('snare', 63);
  await page.keyboard.press('Home');
  await at('snare', 0);
  // The song above has not moved: these keys were for the grid.
  await expect(page.locator('.t-pos b')).toHaveText('18.3.1');

  expect(words).toContain('ENTER DEL: Add a hit, take it out');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  await at('tomFloor', 0);
  await page.keyboard.press('Enter');
  expect((await core.waitFor('drums.addNote')).args).toMatchObject({ beat: 0, drum: 'tomFloor' });
  await expect(page.locator('.dcell.focus')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Delete');
  await core.waitFor('drums.removeNote');
});

test('the keys in the notes of a bass do what their rows say', async ({ page, core }) => {
  await openApp(page, core);
  const words = keyOverview().flatMap((s) => s.rows.map((r) => `${r.keys.join(' ')}: ${r.words}`));
  await page.getByRole('button', { name: 'Bass for LEAD' }).click();
  const list = page.getByRole('listbox', { name: /^Bass notes/ });
  const notes = page.locator('.bnote');
  await expect(notes).toHaveCount(16);
  await list.focus();

  expect(words).toContain('← →: Choose a note');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(notes.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(notes.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(notes.nth(1)).toHaveAttribute('aria-selected', 'false');

  expect(words).toContain('↑ ↓: Its pitch · SHIFT: an octave');
  const first = notes.first();
  await expect(first).toHaveAccessibleName('E1 at 25.1.1');
  await page.keyboard.press('ArrowUp');
  await expect(first).toHaveAccessibleName('F1 at 25.1.1');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(first).toHaveAccessibleName('F2 at 25.1.1');
  await page.keyboard.press('ArrowDown');
  await expect(first).toHaveAccessibleName('E2 at 25.1.1');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(first).toHaveAccessibleName('E1 at 25.1.1');

  expect(words).toContain('ALT+← ALT+→: Move it by a sixteenth');
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(first).toHaveAccessibleName('E1 at 25.1.3');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(first).toHaveAccessibleName('E1 at 25.1.2');

  expect(words).toContain('DEL: Take it out');
  await page.keyboard.press('Delete');
  await expect(notes).toHaveCount(15);

  expect(words).toContain('ENTER: Write the changes');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('bass.write')).args.notes).toHaveLength(15);
});
