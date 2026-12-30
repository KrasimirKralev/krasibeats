// What a group is made with: the panel GROUP TRACKS, the rows of the track menu and the group's own
// menu; and the group in the mixer and as a place for files.
import type { Page } from '@playwright/test';
import { files, withShell } from './file-helpers.ts';
import { bar, grouped, guitars, onLane, opener, rows } from './group-helpers.ts';
import { beatX, drag, expect, meanwhile, openApp, test } from './helpers.ts';

const panel = (page: Page) => page.getByRole('dialog', { name: /^(GROUP TRACKS|TRACKS OF )/ });
const box = (page: Page, name: string) => panel(page).getByRole('checkbox', { name });
const button = (page: Page, name: RegExp) => panel(page).getByRole('button', { name });
const nameOf = (page: Page, id: string) => page.locator(`[data-track-name="${id}"]`);
const strip = (page: Page, name: string) =>
  page.locator('.mixer').getByRole('group', { name, exact: true });
/** The menu of a track or a group, opened on its name. */
async function pick(page: Page, id: string, name: RegExp): Promise<void> {
  await nameOf(page, id).click({ button: 'right' });
  await page.getByRole('menuitem', { name }).click();
}

test('GROUP TRACKS: the tracks that are named alike are checked, Enter groups them', async ({
  page,
  core,
}) => {
  const [t1, t3] = core.song.tracks;
  t1!.name = 'GUITAR LEFT';
  t3!.name = 'Guitar right';
  await openApp(page, core);
  await pick(page, 't1', /^GROUP TRACKS…/);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole('checkbox')).toHaveCount(5);
  await expect(panel(page).getByRole('checkbox', { checked: true })).toHaveCount(2);
  await expect(box(page, 'GUITAR LEFT')).toBeFocused();
  // Without a name of the player's it has the words that all of them begin with.
  const name = panel(page).getByRole('textbox', { name: 'NAME' });
  await expect(name).toHaveAttribute('placeholder', 'GUITAR');

  // The keys are the panel's: Space is a check mark, not PLAY.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(box(page, 'LEAD')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(box(page, 'LEAD')).toBeChecked();
  await expect(name).toHaveAttribute('placeholder', 'GROUP');
  await expect(button(page, /^Group/)).toHaveText('Group 3 tracks');
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('group.create')).args).toEqual({ trackIds: ['t1', 't3'] });
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITAR]', 'GUITAR LEFT', 'Guitar right', 'LEAD', 'DRUMS', 'VOCALS']);
  expect(core.commands.filter((c) => c.name.startsWith('transport.'))).toEqual([]);
});

test('a name typed for it is its name, and one Ctrl+Z takes the group away', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await pick(page, 't24', /^GROUP TRACKS…/);
  await expect(panel(page).getByRole('checkbox', { checked: true })).toHaveCount(1);
  await panel(page).getByText('VOCALS').click();
  await panel(page).getByRole('textbox', { name: 'NAME' }).fill('  ON TOP ');
  await button(page, /^Group 2 tracks$/).click();
  expect((await core.waitFor('group.create')).args).toEqual({
    trackIds: ['t24', 't99'],
    name: 'ON TOP',
  });
  // They stand together where the first of them was.
  await expect
    .poll(() => rows(page))
    .toEqual(['RHYTHM', 'DOUBLE', '[ON TOP]', 'LEAD', 'VOCALS', 'DRUMS']);
  await page.keyboard.press('Control+z');
  await expect.poll(() => rows(page)).toEqual(['RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS']);
});

test('TRACKS OF: check marks for who is in it; a track of another group says so', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  grouped(core, ['t99'], 'VOICES');
  await openApp(page, core);
  await pick(page, 't3', /^TRACKS OF GUITARS…/);
  await expect(panel(page)).toHaveAccessibleName('TRACKS OF GUITARS');
  await expect(panel(page).getByRole('checkbox', { checked: true })).toHaveCount(3);
  await expect(panel(page).locator('.gp-row', { hasText: 'VOCALS' })).toContainText('IN VOICES');
  await expect(panel(page).getByRole('textbox')).toHaveCount(0);
  await panel(page).getByText('DOUBLE').click();
  await panel(page).getByText('DRUMS').click();
  await button(page, /^Save$/).click();
  expect((await core.waitFor('group.set')).args).toEqual({
    groupId: id,
    trackIds: ['t1', 't24', 't5'],
  });
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITARS]', 'RHYTHM', 'LEAD', 'DRUMS', 'DOUBLE', '[VOICES]', 'VOCALS']);
});

test('nothing changed or Esc: nothing is sent, and the focus is back on the name', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  await pick(page, id, /^TRACKS…/);
  await button(page, /^Save$/).click();
  await expect(panel(page)).toHaveCount(0);
  await pick(page, id, /^TRACKS…/);
  for (const name of ['RHYTHM', 'DOUBLE', 'LEAD']) await panel(page).getByText(name).click();
  // A group without tracks is none: UNGROUP is in the menu.
  await expect(button(page, /^Save$/)).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(nameOf(page, id)).toBeFocused();
  await page.waitForTimeout(150);
  expect(core.edits()).toEqual([]);
});

test('until it is answered nothing behind it takes the hand or the keys', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await pick(page, 't5', /^GROUP TRACKS…/);
  const fader = page.locator('.mixer').getByRole('slider', { name: 'DRUMS volume' });
  const at = (await fader.boundingBox())!;
  const before = core.edits().length;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(panel(page).locator(':focus')).toHaveCount(1);
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(300);
  expect(core.edits().length).toBe(before);
  await expect(panel(page)).toBeVisible();
  // Answered, the window is there again.
  await page.keyboard.press('Escape');
  await fader.click();
  await page.keyboard.press('ArrowUp');
  await core.waitFor('track.setVolume');
});

test('the button of a notice can be pressed meanwhile, and the panel keeps the keys', async ({
  page,
  core,
}) => {
  await page.addInitScript(() => {
    const w = window as unknown as { kbShell: object; shown?: string };
    w.kbShell = { showItem: (p: string) => (w.shown = p) };
  });
  core.holdExport(true);
  await openApp(page, core);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Export MP3' }).click();
  await core.waitFor('export.mp3');
  await page.keyboard.press('Escape');
  await pick(page, 't5', /^GROUP TRACKS…/);
  core.holdExport(false);
  await page.locator('.toast').getByRole('button', { name: 'Show in folder' }).click();
  expect(await page.evaluate(() => (window as unknown as { shown?: string }).shown)).toMatch(
    /\.mp3$/,
  );
  await expect(panel(page).locator(':focus')).toHaveCount(1);
});

test('the panel goes with its group', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await pick(page, id, /^TRACKS…/);
  await meanwhile(core, 'group.remove', { groupId: id });
  await expect(panel(page)).toHaveCount(0);
});

test.describe('24 tracks in the smallest window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('the list scrolls and the buttons always show', async ({ page, core }) => {
    const like = core.song.tracks[1]!;
    for (let n = 6; n <= 24; n++) {
      const id = `x${n}`;
      core.song.tracks.push({ ...structuredClone(like), id, name: `TRACK ${n}`, clips: [] });
      core.song.session.tracks[id] = structuredClone(core.song.session.tracks.t3!);
    }
    await openApp(page, core);
    await pick(page, 't5', /^GROUP TRACKS…/);
    const all = (await panel(page).boundingBox())!;
    expect(all.y).toBeGreaterThanOrEqual(0);
    expect(all.y + all.height).toBeLessThanOrEqual(720);
    await expect(button(page, /^Cancel$/)).toBeInViewport({ ratio: 1 });
    const list = panel(page).locator('.gp-list');
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await box(page, 'TRACK 24').focus();
    await expect(box(page, 'TRACK 24')).toBeInViewport({ ratio: 1 });
  });
});

test('TAKE OUT OF: the track goes under its group', async ({ page, core }) => {
  guitars(core);
  await openApp(page, core);
  await pick(page, 't1', /^TAKE OUT OF GUITARS/);
  expect((await core.waitFor('track.move')).args).toEqual({
    trackId: 't1',
    toIndex: 2,
    groupId: null,
  });
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITARS]', 'DOUBLE', 'LEAD', 'RHYTHM', 'DRUMS', 'VOCALS']);
});

test('the menu of a group: move, colour, and UNGROUP says how to get it back', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  await nameOf(page, id).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Group GUITARS' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^RENAME\s*F2$/,
    /^MOVE UP\s*ALT\+↑$/,
    /^MOVE DOWN\s*ALT\+↓$/,
    /^TRACKS…$/,
    /^MAKE ONE TRACK…$/,
    /^UNGROUP$/,
  ]);
  await expect(menu.getByRole('menuitem', { name: /^MOVE UP/ })).toBeDisabled();
  await menu.getByRole('menuitemradio', { name: 'Colour green' }).click();
  expect((await core.waitFor('group.set')).args).toEqual({ groupId: id, color: 'green' });
  await expect(bar(page)).toHaveCSS('background-color', 'rgb(61, 220, 132)');

  await pick(page, id, /^MOVE DOWN/);
  expect((await core.waitFor('group.move')).args).toEqual({ groupId: id, toIndex: 1 });
  await pick(page, id, /^RENAME/);
  await expect(page.getByRole('textbox', { name: 'Group name' })).toBeFocused();
  await page.keyboard.press('Escape');

  await pick(page, id, /^UNGROUP/);
  expect((await core.waitFor('group.remove')).args).toEqual({ groupId: id });
  await expect(page.locator('.toast')).toContainText('GUITARS is no group any more');
  await expect(page.locator('.hcell.group, .hcell.grouped')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(bar(page)).toBeVisible();
});

test('in the mixer a group has one strip, and its tracks theirs while it is open', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  const group = strip(page, 'GUITARS group channel');
  await expect(page.locator('.strips .strip')).toHaveCount(6);
  await expect(page.locator('.strip.grouped')).toHaveCount(3);
  // One line for all faders.
  const slot = async (name: string) =>
    (await strip(page, name).locator('.fader .slot').boundingBox())!.y;
  expect(await slot('GUITARS group channel')).toBeCloseTo(await slot('RHYTHM channel'), 0);

  const fader = group.getByRole('slider', { name: 'GUITARS volume' });
  await fader.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  expect((await core.waitFor('group.setVolume')).args).toEqual({ groupId: id, db: -3 });
  await expect(strip(page, 'RHYTHM channel').locator('.sdb')).toHaveText('-9.5');
  await expect(group.locator('.sdb')).toHaveText('-3.0');

  await opener(group).click();
  expect((await core.waitFor('group.open')).args).toEqual({ groupId: id, on: false });
  await expect(page.locator('.strips .strip')).toHaveCount(3);
  await expect(opener(group)).toHaveText(/3 tracks$/i);
  await group.getByRole('button', { name: 'Solo GUITARS' }).click();
  expect((await core.waitFor('group.solo')).args).toEqual({ groupId: id, on: true });
  await group.locator('.sname').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Group GUITARS' })).toBeVisible();
});

test('in a take the strip of its track says so, or that of the closed group it is in', async ({
  page,
  core,
}) => {
  grouped(core, ['t24', 't99'], 'VOICES');
  await openApp(page, core);
  core.emit('recording', { takeNumber: 4, tracks: ['t99'] });
  const group = strip(page, 'VOICES group channel');
  await expect(strip(page, 'VOCALS channel')).toHaveClass(/taking/);
  await expect(group).not.toHaveClass(/taking/);
  await opener(group).click();
  await expect(strip(page, 'VOCALS channel')).toHaveCount(0);
  await expect(group).toHaveClass(/taking/);
});

test('the menu key on the name of a group opens its menu there', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await page.locator(`[data-track-name="${id}"]`).focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Group GUITARS' });
  const [at, row] = [(await menu.boundingBox())!, (await bar(page).boundingBox())!];
  expect(at.x).toBeGreaterThanOrEqual(row.x);
  expect(at.x).toBeLessThanOrEqual(row.x + row.width);
  expect(at.y).toBeGreaterThanOrEqual(row.y);
  expect(at.y).toBeLessThanOrEqual(row.y + row.height);
  // Its keys work at once, and the name has them back afterwards.
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator(`[data-track-name="${id}"]`)).toBeFocused();
});

test('the strip of a group comes into view for a track that is in it', async ({ page, core }) => {
  const like = core.song.tracks[1]!;
  for (let n = 6; n <= 12; n++) {
    core.song.tracks.push({ ...structuredClone(like), id: `x${n}`, name: `TRACK ${n}`, clips: [] });
    core.song.session.tracks[`x${n}`] = structuredClone(core.song.session.tracks.t3!);
  }
  guitars(core, { open: false });
  grouped(core, ['x11', 'x12'], 'LAST', { open: false });
  await openApp(page, core);
  const last = strip(page, 'LAST group channel');
  await expect(last).not.toBeInViewport();
  await bar(page, 'LAST').click({ position: { x: 200, y: 4 } });
  await expect(last).toBeInViewport({ ratio: 1 });
  await nameOf(page, 't5').click();
  await expect(strip(page, 'DRUMS channel')).toBeInViewport({ ratio: 1 });
});

test('files dropped on the row of a group land in it, each on a new track', async ({
  page,
  core,
}) => {
  const id = guitars(core, { open: false });
  await withShell(page);
  await openApp(page, core);
  const point = await onLane(page, id, await beatX(page, 72));
  await files(page, 'dragover', ['a.wav'], point);
  const tag = page.locator('.dropin-tag');
  await expect(tag).toHaveText('NEW TRACK IN GUITARS AT 19.1.1');
  const lane = (await page.locator(`[data-lane="${id}"]`).boundingBox())!;
  const said = (await tag.boundingBox())!;
  expect(said.y).toBeGreaterThanOrEqual(lane.y);
  expect(said.y + said.height).toBeLessThanOrEqual(lane.y + lane.height + 4);
  await files(page, 'drop', ['a.wav'], point);
  expect((await core.waitFor('audio.import')).args).toEqual({
    paths: ['/files/a.wav'],
    groupId: id,
    at: 72,
  });
  // The group opens on it, at its end.
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITARS]', 'RHYTHM', 'DOUBLE', 'LEAD', 'a', 'DRUMS', 'VOCALS']);
  await expect(page.locator('.hd.selected .hname')).toHaveText('a');
});

test('a group fader held while its tracks move keeps the hand’s value', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  const level = bar(page).getByRole('slider', { name: 'GUITARS volume' });
  const at = (await level.boundingBox())!;
  const [x, y] = [at.x + 20, at.y + at.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 8, { steps: 4 });
  await meanwhile(core, 'track.setVolume', { trackId: 't24', db: -5 });
  await expect(level).toHaveText('-2.0 dB');
  await page.mouse.up();
  expect((await core.waitFor('group.setVolume')).args).toEqual({ groupId: id, db: -2 });
  // Escape in the middle of a drag gives the song's own level back.
  await expect(level).toHaveText('-2.0 dB');
  await drag(page, [x, y], [x, y], 1);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 40, { steps: 4 });
  await page.keyboard.press('Escape');
  await expect(level).toHaveText('-2.0 dB');
  await page.mouse.up();
  expect(core.edits().filter((c) => c.name === 'group.setVolume')).toHaveLength(1);
});
