// The input in use in the status bar, and the AUDIO panel over it: input, output and block size.
// The output beside it has its own menu: output-menu.spec.ts.
import type { Page } from '@playwright/test';
import { expect, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';
import { BOX, MIC, setSound, tellEngine } from './mock-devices.ts';

const panel = (page: Page) => page.getByRole('dialog', { name: 'Audio' });
const button = (page: Page) => page.locator('.status .devbtn');
const list = (page: Page, name: string) => panel(page).getByRole('group', { name });
const row = (page: Page, side: string, name: string) =>
  list(page, side).getByRole('radio', { name: new RegExp(`^${name}\\b`) });
const useThis = (page: Page) => panel(page).getByRole('button', { name: 'USE THIS' });
const banners = (page: Page) => page.locator('.banners');
const changes = (core: MockCore) =>
  core.commands.filter((c) => c.name === 'audio.setDevices').map((c) => c.args);

async function openPanel(page: Page): Promise<void> {
  await button(page).click();
  await expect(row(page, 'Input', 'AUTOMATIC')).toBeVisible();
}

test('the device in use is a button in the status bar; it opens and closes the panel', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await expect(button(page)).toHaveText('IN · ACME BOX · OK');
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
  await openPanel(page);
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
  // It stands right over its button, inside the window.
  const [at, under] = [await panel(page).boundingBox(), await button(page).boundingBox()];
  expect(at!.y).toBeGreaterThanOrEqual(8);
  expect(at!.y + at!.height).toBeLessThanOrEqual(under!.y);
  expect(at!.y + at!.height).toBeGreaterThan(under!.y - 20);
  // The arrows and Enter must not change the sound by accident: the focus starts on ✕.
  await expect(panel(page).getByRole('button', { name: 'Close (Esc)' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  await button(page).click();
  await button(page).click();
  await expect(panel(page)).toHaveCount(0);
});

test('AUTOMATIC is first in both lists and says what it takes', async ({ page, core }) => {
  await openApp(page, core);
  await openPanel(page);
  for (const [side, other] of [
    ['Input', 'Webcam'],
    ['Output', 'Living Room TV'],
  ] as const) {
    await expect(list(page, side).getByRole('radio')).toHaveCount(3);
    await expect(list(page, side).locator('b')).toHaveText(['AUTOMATIC', 'Acme Box', other]);
    await expect(row(page, side, 'AUTOMATIC')).toBeChecked();
    await expect(list(page, side)).toContainText('as your desktop: Acme Box');
  }
  await expect(list(page, 'Input')).toContainText('1 channel');
});

test('each block size says its delay, and the panel what the whole way takes', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openPanel(page);
  const sizes = list(page, 'Block size').locator('label');
  await expect(sizes).toHaveText([
    /64\s*1.3 ms/,
    /128\s*2.7 ms/,
    /256\s*5.3 ms/,
    /512\s*10.7 ms/,
    /1024\s*21.3 ms/,
  ]);
  await expect(row(page, 'Block size', '256')).toBeChecked();
  await expect(panel(page)).toContainText('18.7 ms');
});

test('another input and block size are one command; the panel says when the sound is back', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openPanel(page);
  await expect(panel(page)).toContainText('The sound stops for about two seconds.');
  await list(page, 'Input').getByText('Webcam').click();
  await list(page, 'Block size').getByText('128').click();
  expect(changes(core)).toEqual([]);
  core.holdCommand('audio.setDevices', true);
  await useThis(page).click();
  await expect(panel(page).getByRole('status')).toContainText('CHANGING…');
  // Not twice for a second press.
  await useThis(page).click({ force: true });
  core.holdCommand('audio.setDevices', false);
  await expect(page.locator('.status')).toContainText('AUDIO · STARTING AGAIN');
  // It is away on purpose: no alarm.
  await expect(banners(page).getByRole('alert')).toHaveCount(0);
  await expect(panel(page).getByRole('status')).toContainText('Done: the sound is back.');
  expect(changes(core)).toEqual([{ input: 'mic', bufferSize: 128 }]);
  await expect(button(page)).toHaveText('IN · WEBCAM · OK');
  await expect(row(page, 'Input', 'Webcam')).toBeChecked();
  await expect(row(page, 'Block size', '128')).toBeChecked();
  // Back to the desktop's own.
  await list(page, 'Input').getByText('AUTOMATIC').click();
  await useThis(page).click();
  await expect.poll(() => changes(core).at(-1)).toEqual({ input: null });
  await expect(button(page)).toHaveText('IN · ACME BOX · OK');
});

test('the keyboard: arrows and Enter only choose, USE THIS takes the choice', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const cursor = await page.locator('.t-pos').textContent();
  await openPanel(page);
  await page.keyboard.press('Tab');
  await expect(row(page, 'Input', 'AUTOMATIC')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Input', 'Webcam')).toBeChecked();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  expect(changes(core)).toEqual([]);
  await expect(row(page, 'Input', 'Webcam')).toBeChecked();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(useThis(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('status')).toContainText('Done');
  expect(changes(core)).toEqual([{ input: 'mic' }]);
  // Nothing to change: Enter does nothing.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  expect(changes(core)).toHaveLength(1);
  expect(await page.locator('.t-pos').textContent()).toBe(cursor);
});

test('while the song plays the change waits, and the panel says so', async ({ page, core }) => {
  await openApp(page, core);
  await openPanel(page);
  await list(page, 'Input').getByText('Webcam').click();
  await page.keyboard.press('Space');
  await expect(panel(page).getByRole('status')).toContainText('Stop the song first');
  await expect(useThis(page)).toHaveAttribute('aria-disabled', 'true');
  await useThis(page).click({ force: true });
  await page.waitForTimeout(200);
  expect(changes(core)).toEqual([]);
  await page.keyboard.press('Space');
  await expect(useThis(page)).toHaveAttribute('aria-disabled', 'false');
  await expect(row(page, 'Input', 'Webcam')).toBeChecked();
});

test('another output alone is taken while the song plays, and only a take keeps its own', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Space');
  await openPanel(page);
  await expect(panel(page).getByRole('status')).toContainText('Stop the song first');
  await list(page, 'Output').getByText('Living Room TV').click();
  await expect(panel(page).getByRole('status')).toHaveText('The sound goes there at once.');
  await useThis(page).click();
  await expect(panel(page).getByRole('status')).toHaveText('Done: the sound comes from there now.');
  expect(changes(core)).toEqual([{ output: 'tv' }]);
  await expect(page.locator('.status .outbtn')).toHaveText('OUT · LIVING ROOM TV');
  await page.keyboard.press('Space');
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await list(page, 'Output').locator('b', { hasText: 'Acme Box' }).click();
  await expect(panel(page).getByRole('status')).toContainText('Stop the take first');
  await expect(useThis(page)).toHaveAttribute('aria-disabled', 'true');
});

test('a refusal is the sentence of the core, and the choice stays to try again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openPanel(page);
  await list(page, 'Output').getByText('Living Room TV').click();
  core.failNext('audio.setDevices', 'That device is not connected any more: choose another one');
  await useThis(page).click();
  await expect(page.locator('.toast')).toContainText('not connected any more');
  // An alarm's red edge is for what went wrong; the next test sees the other one.
  await expect(page.locator('.toast')).not.toHaveClass(/done/);
  await expect(row(page, 'Output', 'Living Room TV')).toBeChecked();
  await expect(useThis(page)).toHaveAttribute('aria-disabled', 'false');
});

test('a panel closed meanwhile leaves the result to a toast', async ({ page, core }) => {
  await openApp(page, core);
  await openPanel(page);
  await list(page, 'Block size').getByText('512').click();
  core.holdCommand('audio.setDevices', true);
  await useThis(page).click();
  await page.keyboard.press('Escape');
  core.holdCommand('audio.setDevices', false);
  await expect(page.locator('.toast')).toContainText('Done: the sound is back.');
  await expect(page.locator('.toast')).toHaveClass(/done/);
});

test('unplugged: the banner names the interface and leads to another one', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  setSound(core, { deviceOk: false, inputs: [MIC] });
  tellEngine(core);
  await expect(banners(page)).toContainText('Audio interface unplugged');
  await expect(banners(page)).toContainText('Acme Box: plug it back in');
  await expect(button(page)).toHaveText('IN · ACME BOX · UNPLUGGED');
  // On one line, so that it covers as little of the song as it can.
  expect((await page.locator('.banner').boundingBox())!.height).toBeLessThan(55);
  // The banner gives way to the panel it opens, and is back when nothing was chosen.
  await banners(page).getByRole('button', { name: 'CHOOSE ANOTHER' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(banners(page).getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await banners(page).getByRole('button', { name: 'CHOOSE ANOTHER' }).click();
  await list(page, 'Input').getByText('Webcam').click();
  await useThis(page).click();
  await expect(button(page)).toHaveText('IN · WEBCAM · OK');
  await expect(banners(page).getByRole('alert')).toHaveCount(0);
});

test('the banner leaves the open agent free: its bar is where one closes and moves it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  const bar = page.locator('.agent .ahead');
  await expect(bar).toBeVisible();
  setSound(core, { deviceOk: false, inputs: [MIC] });
  tellEngine(core);
  await expect(banners(page)).toContainText('Audio interface unplugged');
  const banner = (await page.locator('.banner').boundingBox())!;
  expect(banner.x + banner.width).toBeLessThan((await bar.boundingBox())!.x);
  await page.getByRole('button', { name: 'Close the agent (Esc)' }).click();
  await expect(bar).toHaveCount(0);
});

test('the banner says that a recording stopped only when one was running', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  setSound(core, { deviceOk: false });
  tellEngine(core);
  await expect(banners(page)).toContainText('Acme Box: plug it back in');
  await expect(banners(page)).not.toContainText('recording stopped');
  setSound(core, { deviceOk: true });
  tellEngine(core);
  await expect(banners(page).getByRole('alert')).toHaveCount(0);
  // In a take the engine stops first, and says after it that the interface is gone.
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(page.locator('.t-rec')).toContainText(/recording/i);
  core.emit('transport', {
    playing: false,
    recording: false,
    countIn: false,
    looping: false,
    beat: 97,
  });
  setSound(core, { deviceOk: false });
  tellEngine(core);
  await expect(banners(page)).toContainText('Acme Box: plug it back in · recording stopped');
  expect((await page.locator('.banner').boundingBox())!.height).toBeLessThan(55);
});

test('a computer without any input says so in the status bar, without an alarm', async ({
  page,
  core,
}) => {
  setSound(core, { inputs: [], device: undefined, deviceOk: false });
  await openApp(page, core);
  await expect(button(page)).toHaveText('NO INPUT DEVICE');
  await expect(banners(page).getByRole('alert')).toHaveCount(0);
  await openPanel(page);
  await expect(list(page, 'Input')).toContainText('no device found');
  // One that is plugged in while the panel is open comes into the list by itself.
  setSound(core, { inputs: [BOX] });
  await expect(row(page, 'Input', 'Acme Box')).toBeVisible({ timeout: 8000 });
});

test('a chosen device that is away stays in the list; without PipeWire the core says why', async ({
  page,
  core,
}) => {
  const away = { ...MIC, channels: 0, missing: true as const };
  setSound(core, { inputs: [BOX, away], input: 'mic', device: MIC.name, deviceOk: false });
  await openApp(page, core);
  await openPanel(page);
  await expect(row(page, 'Input', 'Webcam')).toBeChecked();
  await expect(list(page, 'Input')).toContainText('not connected');
  setSound(core, { inputs: [], outputs: [], note: 'PipeWire does not answer: start it first' });
  await expect(panel(page)).toContainText('PipeWire does not answer: start it first', {
    timeout: 8000,
  });
});

test('a program that cannot start its engine again says what to do', async ({ page, core }) => {
  setSound(core, { canRestart: false });
  await openApp(page, core);
  await openPanel(page);
  await expect(panel(page)).not.toContainText('two seconds');
  await list(page, 'Block size').getByText('64').click();
  await useThis(page).click();
  await expect(panel(page).getByRole('status')).toContainText(
    'Saved. Start the sound engine again to use it',
  );
  await expect(row(page, 'Block size', '64')).toBeChecked();
});

test('Audio settings… in the song menu opens the same panel', async ({ page, core }) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: /^Audio settings…/ }).click();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
  { width: 1570, height: 824 },
  { width: 1600, height: 1000 },
  { width: 1920, height: 1000 },
]) {
  test.describe(`at ${size.width}×${size.height}`, () => {
    test.use({ viewport: size });
    test('long names and a full computer fit in the status bar and the panel', async ({
      page,
      core,
    }) => {
      const long = 'Extraordinarily Long Interface Name 18i20 USB Analog Surround';
      const many = Array.from({ length: 7 }, (_, i) => ({
        ...MIC,
        id: `d${i}`,
        name: i ? `Device ${i}` : long,
      }));
      setSound(core, {
        inputs: [BOX, ...many],
        outputs: [BOX, ...many],
        output: 'd0',
        device: 'Extraordinarily Long',
        deviceOk: false,
        outputOk: false,
      });
      core.song.session.tracks[core.song.tracks[0]!.id]!.solo = true;
      await openApp(page, core);
      await expect(page.locator('.status .solopill')).toBeVisible();
      // The longest that the save's own words get, and long steps to undo and redo.
      core.emit('saved', { at: Date.now() - 50_000, ok: true });
      await expect(page.locator('.status')).toContainText(/AUTOSAVE 5\d S AGO/i);
      await page.locator('.status .hl').evaluateAll((words) => {
        for (const word of words) word.textContent = 'Duplicate the clips of three tracks';
      });
      // The key hints give way first, then the words of undo and redo, then the devices' names.
      // How the devices are shows whole, and nothing is pushed out.
      const bar = (await page.locator('.status').boundingBox())!;
      const undo = (await page.locator('.status .histbtn.redo').boundingBox())!;
      expect(undo.x + undo.width).toBeLessThanOrEqual(bar.x + bar.width);
      expect(undo.width).toBeGreaterThanOrEqual(28);
      for (const at of ['.mixbtn', '.solopill', '.devbtn', '.outbtn', '.histbtn.redo'])
        expect(
          await page.locator(`.status ${at}`).evaluate((el) => el.scrollWidth - el.clientWidth),
          at,
        ).toBeLessThanOrEqual(0);
      const [box, out, next] = await Promise.all(
        ['.devbtn', '.outbtn', '.outbtn + span'].map((at) =>
          page.locator(`.status ${at}`).boundingBox(),
        ),
      );
      expect(box!.x + box!.width).toBeLessThanOrEqual(out!.x);
      expect(out!.x + out!.width).toBeLessThanOrEqual(next!.x);
      await expect(page.locator('.status .outbtn')).toContainText('NOT CONNECTED');
      await openPanel(page);
      const at = (await panel(page).boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(size.width);
      expect(at.y).toBeGreaterThanOrEqual(0);
      expect(at.y + at.height).toBeLessThanOrEqual(size.height);
      expect(await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      // The lists scroll; the button and its line stay on screen.
      const go = (await useThis(page).boundingBox())!;
      expect(go.y + go.height).toBeLessThanOrEqual(at.y + at.height);
      await list(page, 'Input').getByText(long).click();
      await expect(row(page, 'Input', 'Extraordinarily')).toBeChecked();
    });
  });
}
