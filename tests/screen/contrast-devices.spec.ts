// The AUDIO panel, the two devices in the status bar, the menu over the output and their banners
// are readable in both styles (WCAG AA), in every state.
import { lowIn } from './contrast-audit.ts';
import { expect, openApp, test } from './helpers.ts';
import { BOX, MIC, TV, setSound, tellEngine } from './mock-devices.ts';

for (const style of ['cream', 'night'] as const) {
  test(`${style}: the audio panel is readable in every state (AA)`, async ({ page, core }) => {
    const away = { ...MIC, id: 'away', name: 'Old Box', channels: 0, missing: true as const };
    setSound(core, { inputs: [BOX, { ...MIC, twin: true }, away] });
    await openApp(page, core, { style });
    const low: string[] = [];
    await page.locator('.status .devbtn').click();
    const panel = page.getByRole('dialog', { name: 'Audio' });
    const status = panel.getByRole('status');
    await expect(panel).toContainText('same name as another');
    low.push(...(await lowIn(page, 'the audio panel with nothing to change')));
    await panel.getByText('Webcam').click();
    await panel.getByText('1024').click();
    low.push(...(await lowIn(page, 'the audio panel with a choice made')));
    core.holdCommand('audio.setDevices', true);
    await panel.getByRole('button', { name: 'Use this' }).click();
    await expect(status).toContainText('CHANGING…');
    low.push(...(await lowIn(page, 'the audio panel while the sound changes')));
    core.holdCommand('audio.setDevices', false);
    await expect(status).toContainText('Done');
    low.push(...(await lowIn(page, 'the audio panel afterwards')));
    setSound(core, { inputs: [], outputs: [], note: 'PipeWire does not answer: start it first' });
    await expect(panel).toContainText('PipeWire does not answer', { timeout: 8000 });
    low.push(...(await lowIn(page, 'the audio panel without PipeWire')));
    expect(low).toEqual([]);
  });

  test(`${style}: the device in the status bar and its banner are readable (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    const button = page.locator('.status .devbtn');
    const low = await lowIn(page, 'the device in use');
    setSound(core, { deviceOk: false });
    tellEngine(core);
    await expect(button).toHaveText('IN · ACME BOX · UNPLUGGED');
    await expect(page.locator('.banner')).toBeVisible();
    low.push(...(await lowIn(page, 'the interface unplugged')));
    setSound(core, { device: undefined });
    tellEngine(core);
    await expect(button).toHaveText('NO INPUT DEVICE');
    low.push(...(await lowIn(page, 'no input device')));
    tellEngine(core, { connected: false });
    await expect(button).toHaveText('AUDIO DEVICES');
    core.emit('saved', { at: Date.now(), ok: false, error: 'the disk is full' });
    await expect(page.locator('.status')).toContainText('AUTOSAVE FAILED');
    low.push(...(await lowIn(page, 'the engine offline and nothing saved')));
    expect(low).toEqual([]);
  });

  test(`${style}: the output, its menu and the silence are readable (AA)`, async ({
    page,
    core,
  }) => {
    const away = { ...TV, channels: 0, missing: true as const };
    setSound(core, { outputs: [BOX, away, { ...MIC, twin: true }] });
    await openApp(page, core, { style });
    const button = page.locator('.status .outbtn');
    const menu = page.getByRole('menu', { name: 'Output' });
    await button.click();
    await expect(menu).toContainText('same name as another');
    const low = await lowIn(page, 'the menu over the output');
    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitem')).toBeFocused();
    low.push(...(await lowIn(page, 'its last row, lit')));
    await page.keyboard.press('Escape');
    setSound(core, { output: 'tv', outputOk: false });
    tellEngine(core);
    await expect(button).toHaveText('OUT · LIVING ROOM TV · NOT CONNECTED');
    await expect(page.locator('.banner')).toContainText('No sound');
    low.push(...(await lowIn(page, 'an output that is away')));
    await page.keyboard.press('F9');
    await core.waitFor('transport.record');
    await button.click();
    await expect(menu).toContainText('A take keeps the output it began on');
    low.push(...(await lowIn(page, 'the menu in a take')));
    expect(low).toEqual([]);
  });
}
