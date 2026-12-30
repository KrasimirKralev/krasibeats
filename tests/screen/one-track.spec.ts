// MAKE ONE TRACK in the menu of a group: the question before it, what the window shows while it is
// done, and what is there afterwards. The mock core runs the core's own rules (mock-groups.ts).
import type { Page } from '@playwright/test';
import { bar, grouped, guitars, rows } from './group-helpers.ts';
import { expect, meanwhile, openApp, test } from './helpers.ts';

const nameOf = (page: Page, id: string) => page.locator(`[data-track-name="${id}"]`);
const menu = (page: Page) => page.getByRole('menu', { name: 'Group GUITARS' });
const item = (page: Page) => menu(page).getByRole('menuitem', { name: /ONE TRACK/ });
const question = (page: Page) =>
  page.getByRole('alertdialog', { name: 'MAKE ONE TRACK OF GUITARS?' });
const yes = (page: Page) => question(page).getByRole('button', { name: 'MAKE ONE TRACK' });
/** Opens the question from the menu of the group. */
async function ask(page: Page, id: string): Promise<void> {
  await nameOf(page, id).click({ button: 'right' });
  await item(page).click();
  await expect(question(page)).toBeVisible();
}

test('the tracks of a group become one after a question, and one Ctrl+Z brings them back', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  await nameOf(page, id).click({ button: 'right' });
  await expect(item(page)).toHaveAccessibleDescription(
    'All its tracks in one that sounds as before',
  );
  await item(page).click();
  await expect(question(page)).toContainText('3 tracks become one recording that sounds the same');
  await expect(question(page)).toContainText('CTRL+Z undoes it.');
  // An Enter by habit changes nothing.
  await expect(question(page).getByRole('button', { name: 'CANCEL' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question(page)).toHaveCount(0);
  await expect(nameOf(page, id)).toBeFocused();
  expect(core.edits()).toEqual([]);

  await ask(page, id);
  await yes(page).click();
  expect((await core.waitFor('track.consolidate')).args).toEqual({ trackIds: ['t1', 't3', 't24'] });
  await expect(page.locator('.toast')).toContainText('3 tracks of GUITARS are one now');
  // It has the name of the group, which is gone, and is the chosen track.
  await expect.poll(() => rows(page)).toEqual(['GUITARS', 'DRUMS', 'VOCALS']);
  await expect(page.locator('.hcell.group')).toHaveCount(0);
  await expect(page.locator('.hd.selected')).toHaveCount(1);
  await expect(page.locator('.hd.selected')).toContainText('GUITARS');
  expect(core.edits().map((c) => c.name)).toEqual(['track.consolidate']);

  await page.keyboard.press('Control+z');
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITARS]', 'RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS']);
});

test('a muted track stays as it is, and the question says so', async ({ page, core }) => {
  const id = guitars(core);
  core.song.session.tracks.t3!.mute = true;
  await openApp(page, core);
  await ask(page, id);
  await expect(question(page)).toContainText('2 tracks become one recording');
  await expect(question(page)).toContainText('DOUBLE is muted and stays as it is.');
  await yes(page).click();
  expect((await core.waitFor('track.consolidate')).args).toEqual({ trackIds: ['t1', 't24'] });
  await expect.poll(() => rows(page)).toEqual(['[GUITARS]', 'RHYTHM', 'DOUBLE', 'DRUMS', 'VOCALS']);
  await expect(bar(page)).toBeVisible();
});

test('greyed, the row says why, in as many lines as it takes', async ({ page, core }) => {
  const id = guitars(core);
  core.song.session.tracks.t3!.solo = true;
  await openApp(page, core);
  await nameOf(page, id).click({ button: 'right' });
  await expect(item(page)).toBeDisabled();
  const why = /^Some of these tracks are on solo and some are not: switch S on for all of them/;
  await expect(item(page)).toHaveAccessibleDescription(why);
  const line = menu(page).getByText(why);
  await expect(line).toBeVisible();
  const [box, all] = [(await line.boundingBox())!, (await menu(page).boundingBox())!];
  expect(box.height).toBeGreaterThan(30);
  expect(all.width).toBeLessThan(320);
  await page.keyboard.press('Escape');
  await meanwhile(core, 'group.mute', { groupId: id, on: true });
  await nameOf(page, id).click({ button: 'right' });
  await expect(item(page)).toHaveAccessibleDescription('GUITARS is muted: switch its M off first');
});

test('while they are made one, the tracks say JOINING… and it cannot begin twice', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  core.holdCommand('track.consolidate', true);
  await ask(page, id);
  await yes(page).click();
  await core.waitFor('track.consolidate');
  const joining = page.getByRole('status', { name: /being made one track with others$/ });
  await expect(joining).toHaveCount(3);
  await expect(joining.first()).toHaveText('JOINING…');
  await nameOf(page, id).click({ button: 'right' });
  await expect(item(page)).toHaveText('MAKING ONE TRACK…');
  await expect(item(page)).toBeDisabled();
  await page.keyboard.press('Escape');
  // Closed, the group says it for them.
  await bar(page)
    .getByRole('button', { name: /tracks of GUITARS/ })
    .click();
  await expect(joining).toHaveCount(1);
  core.holdCommand('track.consolidate', false);
  await expect(joining).toHaveCount(0);
  await expect.poll(() => rows(page)).toEqual(['GUITARS', 'DRUMS', 'VOCALS']);
});

test('answered before the song has it, the tracks go on saying so: it cannot begin twice', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  core.holdSongEvents(true);
  await ask(page, id);
  const answered = page.waitForResponse(
    (reply) => reply.request().postDataJSON()?.name === 'track.consolidate',
  );
  await yes(page).click();
  await (await answered).finished();
  // Two pictures later the window has done with the answer what it does with it.
  await page.evaluate(async () => {
    for (let n = 0; n < 2; n++) await new Promise(requestAnimationFrame);
  });
  await expect(page.locator('.jobbadge')).toHaveCount(3);
  await nameOf(page, id).click({ button: 'right' });
  await expect(item(page)).toBeDisabled();
  await page.keyboard.press('Escape');
  core.holdSongEvents(false);
  await expect(page.locator('.jobbadge')).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('3 tracks of GUITARS are one now');
  await expect.poll(() => rows(page)).toEqual(['GUITARS', 'DRUMS', 'VOCALS']);
});

test('another group does not say that it is being made one', async ({ page, core }) => {
  const id = guitars(core, { open: false });
  const band = grouped(core, ['t5', 't99'], 'BAND');
  await openApp(page, core);
  core.holdCommand('track.consolidate', true);
  await ask(page, id);
  await yes(page).click();
  await core.waitFor('track.consolidate');
  await nameOf(page, band).click({ button: 'right' });
  const its = page
    .getByRole('menu', { name: 'Group BAND' })
    .getByRole('menuitem', { name: /ONE TRACK/ });
  await expect(its).toHaveText('MAKE ONE TRACK…');
  await expect(its).toBeEnabled();
  core.holdCommand('track.consolidate', false);
});

test('refused, it says why, and all of it is as before', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  const why = 'Nothing is heard on these tracks, so they stay as they are';
  core.failNext('track.consolidate', why);
  await ask(page, id);
  await yes(page).click();
  await expect(page.locator('.toast')).toContainText(why);
  await expect(page.locator('.jobbadge')).toHaveCount(0);
  await expect(page.locator('.hcell.group')).toHaveCount(1);
  await nameOf(page, id).click({ button: 'right' });
  await expect(item(page)).toBeEnabled();
});

test('by the keys alone', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await nameOf(page, id).focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  // The colours are between the rows and the two ways out.
  await expect(item(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question(page).getByRole('button', { name: 'CANCEL' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(yes(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await core.waitFor('track.consolidate');
  await expect.poll(() => rows(page)).toEqual(['GUITARS', 'DRUMS', 'VOCALS']);
});

test('the song moves on while the question is open', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await ask(page, id);
  await meanwhile(core, 'group.mute', { groupId: id, on: true });
  await expect(bar(page).getByRole('button', { name: 'Mute GUITARS' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await yes(page).click();
  await expect(page.locator('.toast')).toContainText('GUITARS is muted: switch its M off first');
  await meanwhile(core, 'group.mute', { groupId: id, on: false });
  await expect(bar(page).getByRole('button', { name: 'Mute GUITARS' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  // It would be something else by now: that is asked anew.
  await ask(page, id);
  await meanwhile(core, 'track.mute', { trackId: 't3', on: true });
  await expect(page.getByRole('button', { name: 'Mute DOUBLE' }).first()).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await yes(page).click();
  await expect(question(page)).toContainText('DOUBLE is muted and stays as it is.');
  await page.keyboard.press('Enter');
  await expect(question(page)).toHaveCount(0);
  await meanwhile(core, 'track.mute', { trackId: 't3', on: false });
  // The group goes: there is nothing to ask about any more.
  await ask(page, id);
  await meanwhile(core, 'group.remove', { groupId: id });
  await expect(question(page)).toHaveCount(0);
  expect(core.commands.filter((c) => c.name === 'track.consolidate')).toEqual([]);
});
