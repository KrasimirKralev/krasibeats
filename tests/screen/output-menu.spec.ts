// OUT in the status bar: where the sound goes, and the menu that sends it elsewhere at once.
import type { Page } from '@playwright/test';
import { expect, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';
import { BOX, MIC, TV, setSound, tellEngine } from './mock-devices.ts';

const out = (page: Page) => page.locator('.status .outbtn');
const menu = (page: Page) => page.getByRole('menu', { name: 'Output' });
const row = (page: Page, name: string) =>
  menu(page).getByRole('menuitemradio', { name: new RegExp(`^${name}`) });
const alerts = (page: Page) => page.locator('.banners').getByRole('alert');
const changes = (core: MockCore) =>
  core.commands.filter((c) => c.name === 'audio.setDevices').map((c) => c.args);
const AWAY = { ...TV, channels: 0, missing: true as const };
/** Every text that these places show from now on, however short. */
const textsOf = (page: Page, places: string) =>
  page.evaluateHandle((places) => {
    const seen: string[] = [];
    const look = () =>
      seen.push(...[...document.querySelectorAll(places)].map((e) => e.textContent ?? ''));
    const all = { subtree: true, childList: true, characterData: true };
    new MutationObserver(look).observe(document.body, all);
    return seen;
  }, places);

test('one click on another output sends the sound there while the song plays', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await expect(out(page)).toHaveText('OUT · ACME BOX');
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await out(page).click();
  await expect(menu(page).getByRole('menuitemradio')).toHaveText([
    /Acme Box/,
    /Living Room TV/,
    /Automatic.*as your desktop: Acme Box/,
  ]);
  await expect(row(page, 'Automatic')).toBeChecked();
  // It stands right over its button, inside the window.
  const [at, under] = [await menu(page).boundingBox(), await out(page).boundingBox()];
  expect(at!.y).toBeGreaterThanOrEqual(8);
  expect(at!.y + at!.height).toBeLessThanOrEqual(under!.y);
  expect(at!.y + at!.height).toBeGreaterThan(under!.y - 20);
  expect(Math.abs(at!.x - under!.x)).toBeLessThan(2);

  await row(page, 'Living Room TV').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  await expect(page.locator('.toast.done')).toHaveText('The sound comes from Living Room TV now.');
  expect(changes(core)).toEqual([{ output: 'tv' }]);
  expect(core.commands.some((c) => c.name === 'transport.stop')).toBe(false);
  await out(page).click();
  await expect(row(page, 'Living Room TV')).toBeChecked();
  await expect(row(page, 'Acme Box')).not.toBeChecked();
  await row(page, 'Automatic').click();
  await expect(out(page)).toHaveText('OUT · ACME BOX');
  expect(changes(core).at(-1)).toEqual({ output: null });
  // Another default in the desktop since then: one more click takes that one.
  await out(page).click();
  await expect(row(page, 'Automatic')).toBeChecked();
  setSound(core, {
    outputs: [
      { ...BOX, isDefault: false },
      { ...TV, isDefault: true },
    ],
  });
  await row(page, 'Automatic').click();
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  // Said by the core, which knows: the menu still had the old default.
  const said = page.locator('.toast.done').last();
  await expect(said).toHaveText('The sound comes from Living Room TV now.');
  expect(changes(core).slice(1)).toEqual([{ output: null }, { output: null }]);
});

test('the keyboard: Enter opens it at the one in use, the arrows walk, Esc goes back', async ({
  page,
  core,
}) => {
  setSound(core, { output: 'tv' });
  await openApp(page, core);
  await out(page).focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'Living Room TV')).toBeFocused();
  await expect(out(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(out(page)).toBeFocused();
  expect(changes(core)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(row(page, 'Living Room TV')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'Acme Box')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(out(page)).toHaveText('OUT · ACME BOX');
  await expect(out(page)).toBeFocused();
  expect(changes(core)).toEqual([{ output: 'box' }]);
  // A second press on the button closes it again.
  await out(page).click();
  await expect(menu(page)).toBeVisible();
  await out(page).click();
  await expect(menu(page)).toHaveCount(0);
});

test('the button names the new output from the click on, until the sound is there', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await out(page).click();
  core.holdCommand('audio.setDevices', true);
  await row(page, 'Living Room TV').click();
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV · …');
  core.holdCommand('audio.setDevices', false);
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
});

test('two clicks in a row: the button keeps the name of the last one', async ({ page, core }) => {
  setSound(core, { output: 'box' });
  // The second one waits longer than the first: the core works through them one by one.
  let letLastThrough = () => {};
  const last = new Promise<void>((resolve) => (letLastThrough = resolve));
  await page.route('**/api/cmd', async (route) => {
    if (route.request().postDataJSON().args?.output === 'box') await last;
    await route.continue();
  });
  await openApp(page, core);
  core.holdCommand('audio.setDevices', true);
  await out(page).click();
  await row(page, 'Living Room TV').click();
  await out(page).click();
  await row(page, 'Acme Box').click();
  await expect(out(page)).toHaveText('OUT · ACME BOX · …');
  const seen = await textsOf(page, '.status .outbtn');
  const first = page.waitForResponse(
    (reply) => reply.request().postDataJSON()?.args?.output === 'tv',
  );
  core.holdCommand('audio.setDevices', false);
  await first;
  letLastThrough();
  await expect(out(page)).toHaveText('OUT · ACME BOX');
  await expect(page.locator('.toast')).toHaveText('The sound comes from Acme Box now.');
  expect(changes(core)).toEqual([{ output: 'tv' }, { output: 'box' }]);
  expect((await seen.jsonValue()).filter((text) => text.includes('LIVING'))).toEqual([]);
});

test('an engine that starts again for each of two clicks is no alarm in between', async ({
  page,
  core,
}) => {
  setSound(core, { canMove: false });
  const first = page.waitForResponse(
    (reply) => reply.request().postDataJSON()?.args?.output === 'tv',
  );
  await page.route('**/api/cmd', async (route) => {
    // One after the other, as the core does it.
    if (route.request().postDataJSON().args?.output === 'box') await first;
    await route.continue();
  });
  await openApp(page, core);
  const said = await textsOf(page, '.banners, .status');
  // The first one is still on its way at the second click, however slow this computer is.
  core.holdCommand('audio.setDevices', true);
  await out(page).click();
  await row(page, 'Living Room TV').click();
  await out(page).click();
  await row(page, 'Acme Box').click();
  await expect(out(page)).toHaveText('OUT · ACME BOX · …');
  core.holdCommand('audio.setDevices', false);
  await expect(page.locator('.toast.done')).toHaveText('The sound comes from Acme Box now.');
  const seen = await said.jsonValue();
  expect(seen.filter((text) => text.includes('STARTING AGAIN'))).not.toEqual([]);
  expect(seen.filter((text) => /offline/i.test(text))).toEqual([]);
});

test('the engine is back a moment after the answer: no alarm in between', async ({
  page,
  core,
}) => {
  setSound(core, { canMove: false, wordMs: 400 });
  await openApp(page, core);
  const said = await textsOf(page, '.banners, .status');
  await out(page).click();
  await row(page, 'Living Room TV').click();
  await expect(page.locator('.toast.done')).toHaveText('The sound comes from Living Room TV now.');
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  const seen = await said.jsonValue();
  expect(seen.filter((text) => text.includes('STARTING AGAIN'))).not.toEqual([]);
  expect(seen.filter((text) => /offline/i.test(text))).toEqual([]);
});

test('the answer is there before the engine went: no alarm when it goes', async ({
  page,
  core,
}) => {
  setSound(core, { canMove: false, goneMs: 200, wordMs: 400 });
  await openApp(page, core);
  const said = await textsOf(page, '.banners, .status');
  await out(page).click();
  await row(page, 'Living Room TV').click();
  await expect(page.locator('.toast.done')).toHaveText('The sound comes from Living Room TV now.');
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  const seen = await said.jsonValue();
  expect(seen.filter((text) => text.includes('STARTING AGAIN'))).not.toEqual([]);
  expect(seen.filter((text) => /offline/i.test(text))).toEqual([]);
});

test('two changes, and both answers are there before the engine went: no alarm either', async ({
  page,
  core,
}) => {
  setSound(core, { canMove: false, goneMs: 200, wordMs: 400 });
  const first = page.waitForResponse(
    (reply) => reply.request().postDataJSON()?.args?.output === 'tv',
  );
  await page.route('**/api/cmd', async (route) => {
    if (route.request().postDataJSON().args?.output === 'box') await first;
    await route.continue();
  });
  await openApp(page, core);
  const said = await textsOf(page, '.banners, .status');
  let returns = 0;
  const { emit } = core;
  core.emit = (type, data) => {
    emit(type, data);
    if (type === 'engine' && (data as { connected: boolean }).connected) returns += 1;
  };
  core.holdCommand('audio.setDevices', true);
  await out(page).click();
  await row(page, 'Living Room TV').click();
  await out(page).click();
  await row(page, 'Acme Box').click();
  await expect(out(page)).toHaveText('OUT · ACME BOX · …');
  core.holdCommand('audio.setDevices', false);
  await expect(page.locator('.toast.done')).toHaveText('The sound comes from Acme Box now.');
  // The engine went twice: an alarm of the second time would come after that word.
  await expect.poll(() => returns).toBe(2);
  await expect(out(page)).toHaveText('OUT · ACME BOX');
  expect((await said.jsonValue()).filter((text) => /offline/i.test(text))).toEqual([]);
});

test('the engine names its new output a moment after the answer: the old name is not back', async ({
  page,
  core,
}) => {
  setSound(core, { wordMs: 400 });
  await openApp(page, core);
  await out(page).click();
  const names = await textsOf(page, '.status .outbtn');
  await row(page, 'Living Room TV').click();
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  expect((await names.jsonValue()).filter((text) => text.includes('ACME'))).toEqual([]);
});

test('an output that is away is red, a banner says why there is no sound, and it leads on', async ({
  page,
  core,
}) => {
  setSound(core, { outputs: [BOX, AWAY], output: 'tv', outputOk: false });
  await openApp(page, core);
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV · NOT CONNECTED');
  await expect(out(page)).toHaveClass(/away/);
  await expect(alerts(page)).toHaveCount(1);
  await expect(alerts(page)).toContainText('No sound');
  await expect(alerts(page)).toContainText('Living Room TV is not connected');
  expect((await page.locator('.banner').boundingBox())!.height).toBeLessThan(55);
  await alerts(page).getByRole('button', { name: 'CHOOSE ANOTHER' }).click();
  await expect(row(page, 'Living Room TV')).toContainText('not connected');
  // Chosen once more it is still away: the core's sentence, and no word of success.
  await row(page, 'Living Room TV').click();
  await expect(page.locator('.toast')).toContainText('the sound goes there as soon as it is');
  await expect(page.locator('.toast')).not.toHaveClass(/done/);
  await out(page).click();
  await row(page, 'Acme Box').click();
  await expect(out(page)).toHaveText('OUT · ACME BOX');
  await expect(alerts(page)).toHaveCount(0);
});

test('an output that comes back while the menu is open is there without closing it', async ({
  page,
  core,
}) => {
  setSound(core, { outputs: [BOX, AWAY], output: 'tv', outputOk: false });
  await openApp(page, core);
  await out(page).click();
  await expect(row(page, 'Living Room TV')).toContainText('not connected');
  setSound(core, { outputs: [BOX, TV], outputOk: true });
  tellEngine(core);
  await expect(row(page, 'Living Room TV')).not.toContainText('not connected');
  await expect(row(page, 'Living Room TV')).toBeFocused();
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  await expect(alerts(page)).toHaveCount(0);
});

test('the output under the focus goes away: the arrows go on from the one in use', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await out(page).focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'Automatic')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'Living Room TV')).toBeFocused();
  setSound(core, { outputs: [BOX] });
  tellEngine(core);
  await expect(row(page, 'Living Room TV')).toHaveCount(0);
  await expect(row(page, 'Automatic')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'Acme Box')).toBeFocused();
  // One that stays keeps the focus.
  setSound(core, { outputs: [BOX, TV] });
  tellEngine(core);
  await expect(row(page, 'Living Room TV')).toBeVisible();
  await expect(row(page, 'Acme Box')).toBeFocused();
});

test('a look at the outputs that is answered late does not replace a newer one', async ({
  page,
  core,
}) => {
  let answer = () => {};
  const late = new Promise<void>((resolve) => (answer = resolve));
  let looks = 0;
  await page.route('**/api/cmd', async (route) => {
    if (route.request().postDataJSON().name !== 'audio.devices' || ++looks !== 2)
      return route.continue();
    const old = await route.fetch();
    await late;
    await route.fulfill({ response: old });
  });
  await openApp(page, core);
  await out(page).click();
  await expect(row(page, 'Living Room TV')).toBeVisible();
  tellEngine(core);
  await expect.poll(() => looks).toBe(2);
  await page.keyboard.press('Escape');
  setSound(core, { outputs: [BOX] });
  await out(page).click();
  await expect(row(page, 'Acme Box')).toBeVisible();
  await expect(row(page, 'Living Room TV')).toHaveCount(0);
  const answered = page.waitForResponse('**/api/cmd');
  answer();
  await (await answered).finished();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
  await expect(row(page, 'Living Room TV')).toHaveCount(0);
});

test('a box that is input and output and is unplugged makes one alarm', async ({ page, core }) => {
  await openApp(page, core);
  setSound(core, { output: 'box', deviceOk: false, outputOk: false });
  tellEngine(core);
  await expect(out(page)).toHaveText('OUT · ACME BOX · NOT CONNECTED');
  await expect(alerts(page)).toHaveCount(1);
  await expect(alerts(page)).toContainText('Audio interface unplugged');
});

test('nobody is alarmed before the engine has looked, or where there never was an output', async ({
  page,
  core,
}) => {
  setSound(core, { output: 'tv', outputOk: undefined });
  await openApp(page, core);
  await expect(out(page)).toHaveText('OUT · LIVING ROOM TV');
  await expect(out(page)).not.toHaveClass(/away/);
  setSound(core, { outputs: [], output: null, outputOk: false });
  tellEngine(core);
  await expect(out(page)).toHaveText('NO OUTPUT');
  await expect(out(page)).toHaveClass(/away/);
  await expect(alerts(page)).toHaveCount(0);
});

test('a take keeps its output, and the menu says so; the AUDIO panel is one row further', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await out(page).click();
  await expect(row(page, 'Living Room TV')).toBeDisabled();
  await expect(menu(page)).toContainText('A take keeps the output it began on');
  await menu(page).getByRole('menuitem', { name: 'Input and block size…' }).click();
  await expect(page.getByRole('dialog', { name: 'Audio' })).toBeVisible();
  // One at a time over the same corner.
  await out(page).click();
  await expect(menu(page)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Audio' })).toHaveCount(0);
});

test('a refusal is the sentence of the core, and the old output stays', async ({ page, core }) => {
  await openApp(page, core);
  await out(page).click();
  core.failNext('audio.setDevices', 'That device is not connected any more: choose another one');
  await row(page, 'Living Room TV').click();
  await expect(page.locator('.toast')).toContainText('not connected any more');
  await expect(out(page)).toHaveText('OUT · ACME BOX');
});

test.describe('at 1280×720', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test('a computer full of outputs with long names fits', async ({ page, core }) => {
    const long = 'Extraordinarily Long Interface Name 18i20 USB Analog Surround';
    const many = Array.from({ length: 11 }, (_, i) => {
      const name = i ? `Device ${i}` : long;
      return { ...MIC, id: `d${i}`, name, short: i ? name : 'Extraordinarily Long' };
    });
    setSound(core, { outputs: [BOX, AWAY, ...many], output: 'tv', outputOk: false });
    await openApp(page, core);
    await out(page).click();
    const at = (await menu(page).boundingBox())!;
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width).toBeLessThanOrEqual(1280);
    expect(at.y).toBeGreaterThanOrEqual(8);
    expect(at.y + at.height).toBeLessThanOrEqual((await out(page).boundingBox())!.y);
    const cut = await menu(page).evaluate(
      (el) => [...el.querySelectorAll('.item')].filter((i) => i.scrollWidth > i.clientWidth).length,
    );
    expect(cut).toBe(0);
    await page.keyboard.press('End');
    await expect(menu(page).getByRole('menuitem')).toBeInViewport();
  });

  test('more outputs than fit turn with the wheel; what is below them stays', async ({
    page,
    core,
  }) => {
    const many = Array.from({ length: 40 }, (_, i) => {
      const name = `Device ${String(i).padStart(2, '0')}`;
      return { ...MIC, id: `d${i}`, name, short: name };
    });
    setSound(core, { outputs: many, output: 'd25' });
    await openApp(page, core);
    await out(page).click();
    const at = (await menu(page).boundingBox())!;
    expect(at.y).toBeGreaterThanOrEqual(8);
    expect(at.y + at.height).toBeLessThanOrEqual((await out(page).boundingBox())!.y);
    // It opens where the chosen one is.
    await expect(row(page, 'Device 25')).toBeFocused();
    await expect(row(page, 'Device 25')).toBeInViewport({ ratio: 1 });
    await expect(row(page, 'Device 39')).not.toBeInViewport();
    await expect(row(page, 'Automatic')).toBeInViewport({ ratio: 1 });
    await expect(menu(page).getByRole('menuitem')).toBeInViewport({ ratio: 1 });
    await row(page, 'Device 25').hover();
    await page.mouse.wheel(0, 2000);
    await expect(row(page, 'Device 39')).toBeInViewport({ ratio: 1 });
    await row(page, 'Device 39').click();
    await expect(out(page)).toHaveText('OUT · DEVICE 39');
    // Elsewhere the wheel moves the song, and the menu goes.
    await out(page).click();
    await expect(menu(page)).toBeVisible();
    await page.mouse.move(640, 300);
    await page.mouse.wheel(0, 100);
    await expect(menu(page)).toHaveCount(0);
  });
});
