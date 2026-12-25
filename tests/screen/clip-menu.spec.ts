// The clip's own part of the right-click menu (name, gain, fades, normalize, takes) and the fade
// handles in a clip's upper corners.
import type { Locator, Page } from '@playwright/test';
import type { AudioClip } from '../../core/src/model/types.ts';
import { beatX, drag, expect, holdTime, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const BAR = 20;
const BODY = 50;
/** Inside the fade handles: under the clip's bar, above the middle of the clip. */
const HANDLE = 34;
const menu = (page: Page) => page.getByRole('menu', { name: 'Edit' });
const item = (page: Page, name: string) =>
  menu(page).getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });
const field = (page: Page, name: string) => menu(page).getByRole('spinbutton', { name });
const clipEl = (page: Page, id: string) => page.locator(`.clip[data-clip-id="${id}"]`);
const clip = (core: MockCore, id: string): AudioClip =>
  core.song.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as AudioClip;

/** Right-click on a clip's body. LEAD (row 2) holds c180 (beats 96-112) and c505 (from 120). */
async function openOn(page: Page, beat: number, row: number): Promise<void> {
  await page.mouse.click(await beatX(page, beat), await laneY(page, row, BODY), {
    button: 'right',
  });
  await expect(menu(page)).toBeVisible();
}

test('on a recording the menu also has the clip’s name, sound and NORMALIZE, before DELETE', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openOn(page, 104, 2);
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^COPY/,
    /^CUT/,
    /^PASTE/,
    /^DUPLICATE/,
    /^SPLIT/,
    /^RENAME$/,
    /^NORMALIZE\s*TO −1 DB$/,
    /^DELETE/,
  ]);
  const part = menu(page).getByRole('group', { name: `Clip ${clip(core, 'c180').name}` });
  await expect(part.getByRole('spinbutton')).toHaveCount(3);
  await expect(field(page, 'Gain')).toHaveText('0.0');
  await expect(field(page, 'Fade in')).toHaveText('0');
  await expect(field(page, 'Fade out')).toHaveText('0');
  // One take: nothing to choose, nothing to remove.
  await expect(menu(page).getByRole('menuitemradio')).toHaveCount(0);
  await expect(item(page, 'REMOVE TAKE')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // An empty lane and a time selection have no clip to speak of: the six rows only.
  await openOn(page, 70, 2);
  await expect(menu(page).getByRole('menuitem')).toHaveCount(6);
  await page.keyboard.press('Escape');

  // A drum clip has a name; it has no gain and no fades.
  const beat = core.song.tracks[3]!.clips[0]!.start + 2;
  await openOn(page, beat, 3);
  await expect(menu(page).getByRole('menuitem')).toHaveCount(7);
  await expect(item(page, 'RENAME')).toBeEnabled();
  await expect(menu(page).getByRole('spinbutton')).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('RENAME opens the name on the clip itself; Enter keeps it, Esc and an empty name do not', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openOn(page, 104, 2);
  await item(page, 'RENAME').click();
  await expect(menu(page)).toHaveCount(0);
  const name = page.getByRole('textbox', { name: 'Clip name' });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(clip(core, 'c180').name);
  // On its clip, not somewhere in the window.
  const at = (await name.boundingBox())!;
  const on = (await clipEl(page, 'c180').boundingBox())!;
  expect(Math.abs(at.x - on.x)).toBeLessThanOrEqual(6);
  expect(Math.abs(at.y - on.y)).toBeLessThanOrEqual(6);
  // Letters are letters here: M does not hide the mixer, Space does not play.
  await page.keyboard.press('Control+a');
  await page.keyboard.type('My solo');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('clip.rename')).args).toEqual({ clipId: 'c180', name: 'My solo' });
  await expect(clipEl(page, 'c180')).toHaveAttribute('aria-label', 'My solo, selected');
  await expect(page.locator('.mixer')).toBeVisible();

  for (const [typed, key] of [
    ['nothing of this', 'Escape'],
    ['   ', 'Enter'],
  ] as const) {
    await openOn(page, 104, 2);
    await item(page, 'RENAME').click();
    await name.fill(typed);
    await name.press(key);
    await expect(name).toHaveCount(0);
    // Esc left the name only: the clip is still selected.
    await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
  }
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['clip.rename']);
});

test('GAIN: − and + show each press at once and send one command; the menu stays open', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await openOn(page, 104, 2);
  const gain = field(page, 'Gain');
  const louder = menu(page).getByRole('button', { name: 'Gain up' });
  const softer = menu(page).getByRole('button', { name: 'Gain down' });
  core.holdSongEvents(true);
  const go = await holdTime(page);
  for (let i = 0; i < 3; i++) await louder.click();
  await softer.click();
  await expect(gain).toHaveText('+2.0');
  expect(core.edits()).toEqual([]);
  await go();
  expect((await core.waitFor('clip.setGain')).args).toEqual({ clipId: 'c180', db: 2 });
  core.holdSongEvents(false);
  await page.waitForTimeout(500);
  expect(core.edits().map((c) => c.name)).toEqual(['clip.setGain']);
  await expect(menu(page)).toBeVisible();
  await expect(gain).toHaveText('+2.0');

  // Typed: a comma is a point, and a value past the end stops there.
  await gain.click();
  const typing = menu(page).getByRole('textbox', { name: 'Gain' });
  await expect(typing).toBeFocused();
  await page.keyboard.type('-3,5');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('clip.setGain', 2)).args).toEqual({ clipId: 'c180', db: -3.5 });
  await expect(gain).toHaveText('-3.5');
  await gain.click();
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('clip.setGain', 3)).args.db).toBe(12);
  // Esc in the typing box leaves the box, not the menu, and sends nothing.
  await gain.click();
  await page.keyboard.type('1');
  await page.keyboard.press('Escape');
  await expect(gain).toHaveText('+12.0');
  await expect(menu(page)).toBeVisible();
  await page.waitForTimeout(400);
  expect(core.edits()).toHaveLength(3);
});

test('a refused gain goes back to the clip’s own and says why', async ({ page, core }) => {
  await openApp(page, core);
  core.failNext('clip.setGain', 'Stop recording first');
  await openOn(page, 104, 2);
  await menu(page).getByRole('button', { name: 'Gain up' }).click();
  await expect(field(page, 'Gain')).toHaveText('+1.0');
  await expect(page.locator('.toast')).toContainText('Stop recording first');
  await expect(field(page, 'Gain')).toHaveText('0.0');
});

test('a press on + is not lost when the menu closes right after it, and Esc takes it back', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await openOn(page, 104, 2);
  let go = await holdTime(page);
  await menu(page).getByRole('button', { name: 'Gain up' }).click();
  await page.mouse.click(await beatX(page, 70), await laneY(page, 2, BODY));
  await expect(menu(page)).toHaveCount(0);
  // The click itself sent it, long before the hand would have rested.
  expect((await core.waitFor('clip.setGain')).args).toEqual({ clipId: 'c180', db: 1 });
  await go();

  await openOn(page, 104, 2);
  await expect(field(page, 'Gain')).toHaveText('+1.0');
  go = await holdTime(page);
  await menu(page).getByRole('button', { name: 'Gain up' }).click();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await go();
  await page.waitForTimeout(500);
  expect(core.edits()).toHaveLength(1);
});

test('a press on + ends with its song: nothing lands on a copy opened meanwhile', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await openOn(page, 104, 2);
  const go = await holdTime(page);
  await menu(page).getByRole('button', { name: 'Gain up' }).click();
  const res = await fetch(`${core.url}/api/cmd`, {
    method: 'POST',
    headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'song.open', args: { path: '/home/test/Music/Copy' } }),
  });
  expect(res.ok).toBe(true);
  await expect(page.locator('.songname')).toContainText('COPY');
  await go();
  await page.waitForTimeout(600);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
});

test('FADE IN and FADE OUT take seconds and stop at each other', async ({ page, core }) => {
  await page.clock.install();
  await openApp(page, core);
  await openOn(page, 104, 2);
  // Two presses are one command, however long the machine takes for them.
  const go = await holdTime(page);
  await menu(page).getByRole('button', { name: 'Fade in up' }).click();
  await menu(page).getByRole('button', { name: 'Fade in up' }).click();
  await expect(field(page, 'Fade in')).toHaveText('0.2');
  await go();
  expect((await core.waitFor('clip.setFades')).args).toEqual({ clipId: 'c180', fadeIn: 0.2 });
  await field(page, 'Fade out').click();
  await page.keyboard.type('100');
  await page.keyboard.press('Enter');
  // 16 beats at 120 BPM are 8 s, and the fade-in has 0.2 of them.
  expect((await core.waitFor('clip.setFades', 2)).args).toEqual({ clipId: 'c180', fadeOut: 7.8 });
  await expect(field(page, 'Fade out')).toHaveText('7.8');
  expect(clip(core, 'c180')).toMatchObject({ fadeIn: 0.2, fadeOut: 7.8 });
});

for (const [name, args] of [
  ['Gain', { db: 4 }],
  ['Fade in', { fadeIn: 4 }],
  ['Fade out', { fadeOut: 4 }],
] as const)
  test(`Backspace and Delete on ${name} open the number to type over; the clip stays`, async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await openOn(page, 104, 2);
    const box = menu(page).getByRole('textbox', { name });
    for (const key of ['Delete', 'Backspace']) {
      await field(page, name).focus();
      await page.keyboard.press(key);
      await expect(box, key).toBeFocused();
      if (key === 'Delete') await page.keyboard.press('Escape');
    }
    await page.keyboard.type('4');
    await page.keyboard.press('Enter');
    const command = name === 'Gain' ? 'clip.setGain' : 'clip.setFades';
    expect((await core.waitFor(command)).args).toEqual({ clipId: 'c180', ...args });
    expect(core.edits().map((c) => c.name)).toEqual([command]);
    await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
  });

test('with Shift held a press on Gain is a small step; the menu stays open', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await openOn(page, 104, 2);
  await field(page, 'Gain').focus();
  const go = await holdTime(page);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.down('Shift');
  await menu(page).getByRole('button', { name: 'Gain up' }).click();
  await page.keyboard.up('Shift');
  await expect(field(page, 'Gain')).toHaveText('+0.2');
  await go();
  expect((await core.waitFor('clip.setGain')).args).toEqual({ clipId: 'c180', db: 0.2 });
});

test('NORMALIZE says the new gain; with several clips it takes them all and the rest is off', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openOn(page, 104, 2);
  await item(page, 'NORMALIZE').click();
  expect((await core.waitFor('clip.normalize')).args).toEqual({ clipIds: ['c180'] });
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText(
    new RegExp(`^${clip(core, 'c180').name}: gain [+-]\\d+\\.\\d dB · CTRL\\+Z undoes it`),
  );

  await page.mouse.click(await beatX(page, 100), await laneY(page, 0, BAR));
  await page.keyboard.down('Shift');
  await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
  await page.keyboard.up('Shift');
  await openOn(page, 104, 2);
  await expect(menu(page)).toContainText('Name, gain and fades: one clip at a time');
  await expect(item(page, 'RENAME')).toBeDisabled();
  await expect(field(page, 'Gain')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu(page).getByRole('button', { name: 'Gain up' })).toBeDisabled();
  await item(page, 'NORMALIZE').click();
  expect((await core.waitFor('clip.normalize', 2)).args).toEqual({ clipIds: ['c516', 'c180'] });
  await expect(page.locator('.toast').last()).toContainText('2 clips normalized');
});

test('a clip with takes: choose one, remove the one that plays', async ({ page, core }) => {
  await openApp(page, core);
  await openOn(page, 88, 4);
  const takes = menu(page).getByRole('menuitemradio');
  await expect(takes).toHaveCount(3);
  await expect(menu(page).getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(
    'Take 3',
  );
  await menu(page).getByRole('menuitemradio', { name: 'Take 1' }).click();
  expect((await core.waitFor('clip.setTake')).args).toEqual({ clipId: 'c990', take: 0 });
  await expect(menu(page)).toHaveCount(0);

  await openOn(page, 88, 4);
  await expect(menu(page).getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(
    'Take 1',
  );
  // The take that plays already: nothing to send.
  await menu(page).getByRole('menuitemradio', { name: 'Take 1' }).click();
  await openOn(page, 88, 4);
  await item(page, 'REMOVE TAKE 1').click();
  expect((await core.waitFor('clip.removeTake')).args).toEqual({ clipId: 'c990', take: 0 });
  await expect(clipEl(page, 'c990').locator('.takebadge')).toHaveText('TAKE 1/2');
  expect(core.edits().map((c) => c.name)).toEqual(['clip.setTake', 'clip.removeTake']);
});

test('the keyboard does all of it: the menu key opens the menu on the selected clip', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
  // The pointer is somewhere else entirely by then.
  await page.mouse.move(20, 20);
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  const at = (await menu(page).boundingBox())!;
  const on = (await clipEl(page, 'c180').boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(on.x);
  expect(at.x).toBeLessThanOrEqual(on.x + on.width);

  // PASTE is off; from COPY down to the clip's part and through its fields.
  await expect(item(page, 'COPY')).toBeFocused();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
  await expect(item(page, 'RENAME')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const gain = field(page, 'Gain');
  await expect(gain).toBeFocused();
  // Three presses are one command, however long the machine takes for them.
  const go = await holdTime(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(gain).toHaveText('+1.0');
  await go();
  expect((await core.waitFor('clip.setGain')).args.db).toBe(1);
  // Enter opens the number; M in it is not the mixer's M.
  await page.keyboard.press('Enter');
  await page.keyboard.type('2m');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('clip.setGain', 2)).args.db).toBe(2);
  await expect(gain).toBeFocused();
  await expect(page.locator('.mixer')).toBeVisible();
  // The row is not a text field: Ctrl+Z is the song's undo, and closes the menu.
  await page.keyboard.press('Control+z');
  await core.waitFor('undo');
  await expect(menu(page)).toHaveCount(0);
});

test('the menu key without a selected clip opens nothing', async ({ page, core }) => {
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 70), await laneY(page, 2, BODY));
  await page.keyboard.press('Shift+F10');
  await page.waitForTimeout(200);
  await expect(menu(page)).toHaveCount(0);
});

/** The middle of a fade handle, once its clip is hovered. */
async function handleAt(page: Page, id: string, edge: 'in' | 'out'): Promise<[number, number]> {
  const box = (await clipEl(page, id).locator(`[data-fade-grip="${edge}"]`).boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

const opacity = (el: Locator) => el.evaluate((e) => getComputedStyle(e).opacity);

test.describe('the fade handles', () => {
  test('show on the clip under the pointer and on a selected one, never on drums', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const grip = clipEl(page, 'c180').locator('[data-fade-grip="in"]');
    await page.mouse.move(5, 5);
    await expect.poll(() => opacity(grip)).toBe('0');
    await page.mouse.move(await beatX(page, 104), await laneY(page, 2, BODY));
    await expect.poll(() => opacity(grip)).toBe('1');
    await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
    await page.mouse.move(5, 5);
    await expect.poll(() => opacity(grip)).toBe('1');
    await expect(page.locator('[data-lane="t5"] [data-fade-grip]')).toHaveCount(0);
  });

  test('dragging one is one command, shown from the first pixel to the song’s answer', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.mouse.move(await beatX(page, 104), await laneY(page, 2, BODY));
    const from = await handleAt(page, 'c180', 'in');
    // 15.5 px are a beat, a beat is half a second: 62 px are 2 s.
    core.holdSongEvents(true);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + 31, from[1] + 9, { steps: 4 });
    await expect(clipEl(page, 'c180').locator('.fadetag')).toHaveText('1 s');
    await page.mouse.move(from[0] + 62, from[1] + 30, { steps: 4 });
    expect(core.edits()).toEqual([]);
    await page.mouse.up();
    expect((await core.waitFor('clip.setFades')).args).toEqual({ clipId: 'c180', fadeIn: 2 });
    // The song has not said so yet; the handle stays where it was let go.
    const rest = await handleAt(page, 'c180', 'in');
    expect(Math.abs(rest[0] - (from[0] + 62))).toBeLessThanOrEqual(8);
    core.holdSongEvents(false);
    await expect.poll(async () => (await handleAt(page, 'c180', 'in'))[0]).toBeCloseTo(rest[0], 0);

    const out = await handleAt(page, 'c180', 'out');
    await drag(page, out, [out[0] - 31, out[1]]);
    expect((await core.waitFor('clip.setFades', 2)).args).toEqual({ clipId: 'c180', fadeOut: 1 });
    expect(core.edits()).toHaveLength(2);
    // The clip itself stayed where it was, as long as it was.
    expect(clip(core, 'c180')).toMatchObject({ start: 96, length: 16, fadeIn: 2, fadeOut: 1 });
  });

  test('a fade let go stays where it is while its song event takes 3 s', async ({ page, core }) => {
    await openApp(page, core);
    await page.mouse.move(await beatX(page, 104), await laneY(page, 2, BODY));
    const from = await handleAt(page, 'c180', 'in');
    core.holdSongEvents(true);
    await drag(page, from, [from[0] + 62, from[1]]);
    await core.waitFor('clip.setFades');
    await page.waitForTimeout(3000);
    expect((await handleAt(page, 'c180', 'in'))[0]).toBeCloseTo(from[0] + 62, 0);
    core.holdSongEvents(false);
    await page.waitForTimeout(300);
    expect((await handleAt(page, 'c180', 'in'))[0]).toBeCloseTo(from[0] + 62, 0);
  });

  test('Esc lets go without a command; a double-click takes the fade away', async ({
    page,
    core,
  }) => {
    clip(core, 'c180').fadeIn = 2;
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
    const at = await handleAt(page, 'c180', 'in');
    await page.mouse.move(...at);
    await page.mouse.down();
    await page.mouse.move(at[0] + 40, at[1], { steps: 4 });
    await expect(clipEl(page, 'c180').locator('.fadetag')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(clipEl(page, 'c180').locator('.fadetag')).toHaveCount(0);
    expect((await handleAt(page, 'c180', 'in'))[0]).toBeCloseTo(at[0], 0);
    await page.mouse.up();
    // Esc was the drag's: the clip is still selected.
    await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
    await page.waitForTimeout(200);
    expect(core.edits()).toEqual([]);
    await page.mouse.dblclick(...at);
    expect((await core.waitFor('clip.setFades')).args).toEqual({ clipId: 'c180', fadeIn: 0 });
    expect(core.edits()).toHaveLength(1);
  });

  test('a refused fade goes back; the edges under the handles still trim, the bar still moves', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.failNext('clip.setFades', 'Stop recording first');
    await page.mouse.move(await beatX(page, 104), await laneY(page, 2, BODY));
    const at = await handleAt(page, 'c180', 'in');
    await drag(page, at, [at[0] + 62, at[1]]);
    await expect(page.locator('.toast')).toContainText('Stop recording first');
    await expect.poll(async () => (await handleAt(page, 'c180', 'in'))[0]).toBeCloseTo(at[0], 0);

    const x = (await beatX(page, 112)) - 5;
    await drag(page, [x, await laneY(page, 2, BODY)], [x - 62, await laneY(page, 2, BODY)]);
    expect((await core.waitFor('clip.trim')).args).toMatchObject({ clipId: 'c180', edge: 'end' });
    await drag(
      page,
      [await beatX(page, 100), await laneY(page, 2, BAR)],
      [await beatX(page, 104), await laneY(page, 2, BAR)],
    );
    expect((await core.waitFor('clip.move')).args).toEqual({ clipIds: ['c180'], delta: 4 });
  });

  test('the handles do not reach into the clip’s bar or its lower half', async ({ page, core }) => {
    await openApp(page, core);
    const on = await laneY(page, 2, 0);
    for (const edge of ['in', 'out'] as const) {
      const box = (await clipEl(page, 'c180').locator(`[data-fade-grip="${edge}"]`).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(on + 8 + 3 + 18);
      expect(box.y + box.height).toBeLessThanOrEqual(on + 42);
      expect(box.y).toBeLessThanOrEqual(on + HANDLE);
    }
  });
});

test('a trim that stopped early says why, in the core’s words', async ({ page, core }) => {
  await openApp(page, core);
  const y = await laneY(page, 2, BODY);
  await drag(page, [(await beatX(page, 96)) + 4, y], [(await beatX(page, 92)) + 4, y]);
  await core.waitFor('clip.trim');
  await expect(page.locator('.notice, .toast')).toContainText(
    'The recording starts here, so the clip cannot start earlier',
  );
});
