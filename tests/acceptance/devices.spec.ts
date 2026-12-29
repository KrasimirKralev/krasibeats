// The sound devices in the whole program. A block size chosen in the AUDIO panel is saved, the core
// has the engine's unit started again, and the engine that comes back works with it: the test is
// systemd. Another output chosen in the status bar is taken by the engine as it runs.
import { existsSync, readFileSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DumpBuilder } from '../../core/test/pw-dump-builder.ts';
import { expect, openWindow, test } from './fixture.ts';
import { until } from './stack.ts';
import type { Stack } from './stack.ts';

const UNIT = 'krasibeats-engine.service';

async function tool(stack: Stack, name: string, line: string): Promise<void> {
  await writeFile(join(stack.binDir, name), `#!/bin/sh\n${line}\n`);
  await chmod(join(stack.binDir, name), 0o755);
}

/** What `pw-dump` says on this computer: an interface with inputs, and two outputs. */
async function plugIn(stack: Stack): Promise<void> {
  const dump = new DumpBuilder();
  dump.node({
    mediaClass: 'Audio/Source',
    name: 'alsa_input.usb-Acme_Box-00.analog-stereo',
    description: 'Acme Box Analog Stereo',
    channels: ['FL', 'FR'],
  });
  dump.node({
    mediaClass: 'Audio/Sink',
    name: 'alsa_output.pci-0000_00_1f.3.analog-stereo',
    description: 'Built-in Audio Analog Stereo',
    channels: ['FL', 'FR'],
  });
  dump.node({
    mediaClass: 'Audio/Sink',
    name: 'bluez_output.Acme_TV',
    description: 'Acme TV',
    channels: ['FL', 'FR'],
  });
  await writeFile(join(stack.root, 'pw-dump.json'), JSON.stringify(dump.build()));
  await tool(stack, 'pw-dump', `cat '${join(stack.root, 'pw-dump.json')}'`);
}

test('a block size chosen in the AUDIO panel reaches the engine, and the song plays on it', async ({
  stack,
}) => {
  await plugIn(stack);
  const asked = join(stack.root, 'systemctl.log');
  await tool(stack, 'systemctl', `echo "$@" >> '${asked}'`);
  // As its installed unit does, so that the core may start the engine again.
  await stack.stopCore();
  await stack.startCore({ extraEnv: { KB_ENGINE_UNIT: UNIT } });
  await stack.waitEngine(true);

  const { page } = await openWindow(stack);
  await page.locator('.status .devbtn').click();
  const panel = page.getByRole('dialog', { name: 'Audio' });
  await expect(panel.getByRole('group', { name: 'Input' })).toContainText('Acme Box');
  await expect(panel.getByRole('group', { name: 'Output' })).toContainText('Built-in Audio');
  await expect(panel.getByRole('radio', { name: '256 5.3 ms' })).toBeChecked();
  await panel.getByText('512', { exact: true }).click();
  await panel.getByRole('button', { name: 'Use this' }).click();

  const restart = `--user restart ${UNIT}`;
  await until(
    () => existsSync(asked) && readFileSync(asked, 'utf8').includes(restart),
    'the core to ask for the engine',
  );
  await stack.killEngine();
  await stack.startEngine();
  await expect(panel.getByRole('status')).toContainText('Done: the sound is back.');
  await expect(panel.getByRole('radio', { name: '512 10.7 ms' })).toBeChecked();
  const settings = JSON.parse(await readFile(join(stack.configDir, 'settings.json'), 'utf8'));
  expect(settings.audio).toEqual({ bufferSize: 512 });
  expect(settings.agent).toBeDefined();
  expect(await readFile(join(stack.logDir, 'engine-2.log'), 'utf8')).toMatch(/ block=512$/m);

  // The engine that came back has the song.
  const since = stack.mark();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Space');
  await stack.waitEvent('transport', (t) => t.playing && t.beat > 1, { since });
  await page.keyboard.press('Space');
});

test('OUT sends the sound to another output while the song plays, and says when it is gone', async ({
  stack,
}) => {
  await plugIn(stack);
  const { page } = await openWindow(stack);
  const out = page.locator('.status .outbtn');
  const row = (name: string) => page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) });
  await expect(out).toHaveText('OUT · VIRTUAL OUTPUT');
  const since = stack.mark();
  await page.keyboard.press('Space');
  await stack.waitEvent('transport', (t) => t.playing && t.beat > 1, { since });

  await out.click();
  await expect(row('Built-in Audio')).toBeVisible();
  await row('Acme TV').click();
  await expect(out).toHaveText('OUT · ACME TV');
  const moved = stack.mark();
  await stack.waitEvent('transport', (t) => t.playing, { since: moved });
  // Once it rolls it never stops. The engine tells a core that just connected that nothing plays: on
  // a fast computer that word is still on its way when the test presses Space.
  const said = stack.events.slice(since).filter((e) => e.type === 'transport');
  const rolling = said.slice(said.findIndex((e) => e.data.playing));
  expect(rolling.every((e) => e.data.playing)).toBe(true);
  expect(stack.kb('status').stdout).toContain('\nOutput: Acme TV\n');
  const { audio } = JSON.parse(await readFile(join(stack.configDir, 'settings.json'), 'utf8'));
  expect(audio.output).toMatchObject({ id: 'bluez_output.Acme_TV', name: 'Acme TV' });

  await stack.virtual('virtual.output', { match: audio.output.match, on: false });
  await expect(out).toHaveText('OUT · ACME TV · NOT CONNECTED');
  await page.getByRole('button', { name: 'Choose another' }).click();
  await row('Automatic').click();
  await expect(out).toHaveText('OUT · VIRTUAL OUTPUT');
  await expect(page.getByRole('button', { name: 'Choose another' })).toHaveCount(0);
  await page.keyboard.press('Space');
});
