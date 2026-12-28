// The menu behind the song's name: its lines in their places, the program's version at its foot,
// and the keyboard's way through it. What the lines open has its own specs.
import type { Page } from '@playwright/test';
import { expect, meanwhile, openApp, test } from './helpers.ts';

const menu = (page: Page) => page.locator('.songmenu');
const row = (page: Page, name: string | RegExp) => menu(page).getByRole('menuitem', { name });

test('every line in its place, the version of the program at the foot', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^New song$/,
    /^Open song$/,
    /^Rename$/,
    /^Earlier versions…$/,
    /^Export MP3 · the loop \(bars 31–32\)$/,
    /^Export…\s*CTRL\+SHIFT\+E$/,
    // The key stands there once the key table has it.
    /^Import audio…\s*(CTRL\+I)?$/,
    /^Drums from a link…$/,
    /^Import MAGDA project…$/,
    /^Audio settings…$/,
    /^Keys…\s*\?$/,
  ]);
  await expect(menu(page).locator('.ver')).toHaveText('KrasiBeats 1.0.0');
});

test('a core that does not say its version leaves the name alone there', async ({ page, core }) => {
  await openApp(page, core);
  core.failNext('app.info', 'unknown command app.info');
  await page.locator('.songname').click();
  await core.waitFor('app.info');
  await expect(menu(page).locator('.ver')).toHaveText('KrasiBeats');
  await expect(page.locator('.toast')).toHaveCount(0);
});

for (const name of [
  'Import audio…',
  'Drums from a link…',
  'Audio settings…',
  'Keys…',
  'Export…',
  'Earlier versions…',
])
  test(`${name} takes the menu away`, async ({ page, core }) => {
    await openApp(page, core);
    await page.locator('.songname').click();
    await row(page, new RegExp(`^${name}`)).click();
    await expect(menu(page)).toHaveCount(0);
  });

test('the arrows walk the lines, Enter takes one, Esc goes back to the name', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const name = page.locator('.songname');
  await name.focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'New song')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Open song')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(row(page, /^Keys…/)).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  // The list of songs: the open one first in hand, and the arrows go on.
  await expect(row(page, 'Guitar-Test')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Second Song')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(name).toBeFocused();
  // Neither the cursor nor the chosen track moved under it.
  await expect(page.locator('.hd.selected')).toHaveCount(0);
  await expect(page.locator('.t-pos b')).toHaveText('25.1.1');
  expect(core.edits()).toEqual([]);
});

test('in its text fields the arrows and Home are the text’s', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await row(page, 'Rename').click();
  const field = page.getByRole('textbox', { name: 'Song name' });
  await expect(field).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.type('A ');
  await expect(field).toHaveValue('A Guitar-Test');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('.songname')).toBeFocused();
});

test('in a list of names a letter does nothing to the song behind it', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await row(page, 'Open song').click();
  await expect(row(page, 'Second Song')).toBeVisible();
  const view = await page.locator('.ruler').innerText();
  // The first letter of a name is what a hand types to find it. K is a marker, L the loop…
  for (const key of ['k', 'l', 'm', 't', 'w', 'z', '-', '=', 'PageDown', 'PageUp'])
    await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect(core.edits()).toEqual([]);
  await expect(page.locator('.mixer')).toBeVisible();
  expect(await page.locator('.ruler').innerText()).toBe(view);
  // Space plays, as everywhere outside a text field, and so does the key the menu prints.
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await page.keyboard.press('Shift+Slash');
  await expect(page.getByRole('dialog', { name: 'Keys' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The list of effects to add: L there is LIMITER, not the loop.
  const strip = page.getByRole('group', { name: 'DOUBLE channel' });
  await strip.getByRole('button', { name: 'Add an effect' }).first().click();
  const effects = page.getByRole('menu', { name: 'Add an effect' });
  await expect(effects).toBeVisible();
  for (const key of ['l', 'm', 'k', 't']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  await expect(effects).toBeVisible();
  expect(core.edits().map((c) => c.name)).toEqual(['transport.play']);
});

test('a new name being typed goes with its song when another one opens', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await row(page, 'Rename').click();
  const field = page.getByRole('textbox', { name: 'Song name' });
  await field.fill('My song');
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await expect(field).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
});

test('the name typed for a new song stays when another one opens', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await row(page, 'New song').click();
  await page.getByRole('textbox', { name: 'New song name' }).fill('Third Song');
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('song.new')).args).toEqual({ name: 'Third Song' });
});
