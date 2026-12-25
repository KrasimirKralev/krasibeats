// The right-click menu on the lanes: COPY, CUT and PASTE where the hand already is.
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';
import type { Page } from '@playwright/test';

const BAR = 20;
const BODY = 50;
const menu = (page: Page) => page.getByRole('menu', { name: 'Edit' });
const item = (page: Page, name: string) =>
  menu(page).getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });
const rightClick = (page: Page, x: number, y: number) =>
  page.mouse.click(x, y, { button: 'right' });

test('right-click a clip and COPY, right-click an empty lane and PASTE: it lands there', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClick(page, await beatX(page, 104), await laneY(page, 2, BODY));
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^COPY\s*CTRL\+C$/,
    /^CUT\s*CTRL\+X$/,
    /^PASTE\s*CTRL\+V$/,
    /^DUPLICATE\s*CTRL\+D$/,
    /^SPLIT\s*CTRL\+E$/,
    // The clip's own rows (clip-menu.spec.ts); DELETE stays the last one, with them or without.
    /^RENAME$/,
    /^NORMALIZE/,
    /^DELETE\s*DEL$/,
  ]);
  // The clip under the pointer is what the menu acts on.
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);
  await expect(item(page, 'PASTE')).toBeDisabled();
  await item(page, 'COPY').click();
  await expect(menu(page)).toHaveCount(0);

  // LEAD has nothing before bar 25.
  await rightClick(page, await beatX(page, 70), await laneY(page, 2));
  await expect(page.locator('.clip.sel')).toHaveCount(0);
  await expect(item(page, 'PASTE')).toBeEnabled();
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^COPY/,
    /^CUT/,
    /^PASTE/,
    /^DUPLICATE/,
    /^SPLIT/,
    /^DELETE/,
  ]);
  // Nothing is selected on an empty lane, so there is nothing to copy or delete.
  await expect(item(page, 'COPY')).toBeDisabled();
  await expect(item(page, 'DELETE')).toBeDisabled();
  await item(page, 'PASTE').click();
  const cmd = await core.waitFor('clip.paste');
  expect(cmd.args.trackId).toBe('t24');
  expect(cmd.args.at).toBe(70);
  expect(cmd.args.clips).toHaveLength(1);
  expect(cmd.args.clips[0]).toMatchObject({ id: 'c180', start: 0, length: 16 });
  await expect(menu(page)).toHaveCount(0);
  expect(core.edits().map((c) => c.name)).toEqual(['clip.paste']);
});

test('the menu opens with its corner at the pointer', async ({ page, core }) => {
  await openApp(page, core);
  const x = await beatX(page, 70);
  const y = await laneY(page, 2);
  await rightClick(page, x, y);
  const box = await menu(page).boundingBox();
  expect(Math.abs((box?.x ?? 0) - x)).toBeLessThanOrEqual(4);
  expect(Math.abs((box?.y ?? 0) - y)).toBeLessThanOrEqual(4);
});

test('right-click inside a time selection keeps it: COPY copies that time, CUT removes it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await drag(
    page,
    [await beatX(page, 100), await laneY(page, 0, BODY)],
    [await beatX(page, 104), await laneY(page, 1, BODY)],
  );
  await expect(page.locator('.selrect')).toHaveCount(2);
  await rightClick(page, await beatX(page, 102), await laneY(page, 1, BODY));
  await expect(page.locator('.selrect')).toHaveCount(2);
  await item(page, 'COPY').click();
  expect((await core.waitFor('range.copy')).args).toEqual({
    trackIds: ['t1', 't3'],
    start: 100,
    end: 104,
  });
  await rightClick(page, await beatX(page, 101), await laneY(page, 0, BODY));
  await item(page, 'CUT').click();
  await core.waitFor('range.copy', 2);
  expect((await core.waitFor('range.delete')).args).toEqual({
    trackIds: ['t1', 't3'],
    start: 100,
    end: 104,
  });
});

test('right-click one of several selected clips keeps them all; DELETE removes them', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 100), await laneY(page, 0, BAR));
  await page.keyboard.down('Shift');
  await page.mouse.click(await beatX(page, 112), await laneY(page, 0, BAR));
  await page.keyboard.up('Shift');
  await expect(page.locator('.clip.sel')).toHaveCount(2);
  await rightClick(page, await beatX(page, 112), await laneY(page, 0, BODY));
  await expect(page.locator('.clip.sel')).toHaveCount(2);
  await item(page, 'DELETE').click();
  expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c516', 'c512'] });
});

test('right-click a clip that is not selected: only it is selected; SPLIT cuts it there', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 100), await laneY(page, 0, BAR));
  await expect(page.locator('[data-clip-id="c516"]')).toHaveClass(/sel/);
  await rightClick(page, await beatX(page, 100), await laneY(page, 2, BODY));
  await expect(page.locator('.clip.sel')).toHaveCount(1);
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);
  await item(page, 'SPLIT').click();
  expect((await core.waitFor('clip.split')).args).toEqual({ at: 100, clipIds: ['c180'] });
});

test('DUPLICATE from the menu copies the clicked clip after itself', async ({ page, core }) => {
  await openApp(page, core);
  await rightClick(page, await beatX(page, 104), await laneY(page, 2, BAR));
  await item(page, 'DUPLICATE').click();
  expect((await core.waitFor('clip.duplicate')).args).toEqual({ clipIds: ['c180'] });
});

test('Esc, a click elsewhere and a right-click elsewhere: the menu goes and nothing is sent', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const x = await beatX(page, 104);
  const y = await laneY(page, 2, BODY);
  await rightClick(page, x, y);
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  // Esc closed the menu only: the clip it selected is still selected.
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);

  await rightClick(page, x, y);
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(await beatX(page, 70), await laneY(page, 4));
  await expect(menu(page)).toHaveCount(0);

  await rightClick(page, x, y);
  const first = await menu(page).boundingBox();
  await rightClick(page, await beatX(page, 76), await laneY(page, 4));
  await expect(menu(page)).toHaveCount(1);
  const second = await menu(page).boundingBox();
  expect(Math.abs((second?.x ?? 0) - (first?.x ?? 0))).toBeGreaterThan(100);
  // A right-click on the menu itself is not a second menu and not a browser menu.
  await rightClick(page, (second?.x ?? 0) + 30, (second?.y ?? 0) + 20);
  await expect(menu(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
});

test('the arrow keys walk the items that are on; Enter runs the one in focus', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClick(page, await beatX(page, 120), await laneY(page, 2, BAR));
  await expect(item(page, 'COPY')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'CUT')).toBeFocused();
  // PASTE is off (nothing copied yet), so the next stop is DUPLICATE.
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'DUPLICATE')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(item(page, 'CUT')).toBeFocused();
  // End, Enter deletes: on a clip too, whose own rows come before it.
  await page.keyboard.press('End');
  await expect(item(page, 'DELETE')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'COPY')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c505'] });
  await expect(menu(page)).toHaveCount(0);
  // The arrows moved inside the menu, not the selected track.
  await expect(page.locator('.hd.selected .hname')).toHaveText('LEAD');
});

test('a shortcut pressed while the menu is open still works and closes it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClick(page, await beatX(page, 104), await laneY(page, 2, BAR));
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Control+d');
  expect((await core.waitFor('clip.duplicate')).args).toEqual({ clipIds: ['c180'] });
  await expect(menu(page)).toHaveCount(0);
});

test('near the bottom right corner the menu stays inside the window', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('m');
  const lanes = await page.locator('.lanes').boundingBox();
  if (!lanes) throw new Error('no lanes');
  await rightClick(page, lanes.x + lanes.width - 6, lanes.y + lanes.height - 6);
  const box = await menu(page).boundingBox();
  if (!box) throw new Error('no menu');
  expect(box.x + box.width).toBeLessThanOrEqual(1600);
  expect(box.y + box.height).toBeLessThanOrEqual(1000);
});

test('the right button never starts a drag and the left button still does after a menu', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const y = await laneY(page, 2, BAR);
  await page.mouse.move(await beatX(page, 104), y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(await beatX(page, 112), y, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  expect(core.edits()).toEqual([]);
  await drag(page, [await beatX(page, 104), y], [await beatX(page, 108), y]);
  expect((await core.waitFor('clip.move')).args.clipIds).toEqual(['c180']);
});
