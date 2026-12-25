// Sound files from outside on the real stack: dropped on the timeline of the real window, whose
// preload tells their paths, and picked with Ctrl+I (the desktop's dialog is stubbed in the
// Electron main process, nothing opens on screen). The core reads them, the engine plays them.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, openWindow, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { floatWav, frequency, mono } from './wav.ts';

const SR = 48000;

/** Two seconds of a tone in a folder outside the songs. */
async function sound(stack: Stack, name: string, hz: number): Promise<string> {
  const dir = join(stack.root, 'outside');
  await mkdir(dir, { recursive: true });
  const tone = new Float32Array(SR * 2);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.25 * Math.sin((2 * Math.PI * hz * i) / SR);
  const file = join(dir, name);
  await writeFile(file, floatWav(tone, SR));
  return file;
}

// Fails if the window's bridge (app/preload.cjs pathForFile, app/main.cjs kb:pickAudio), the drop
// on the lanes or the core's audio.import stops working.
test('a sound file dropped on a track plays there; Ctrl+I brings picked files in, and Ctrl+Z out', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const riff = await sound(stack, 'My riff.wav', 440);
  const before = readFileSync(riff);
  const { song: start } = await stack.song();
  const row = start.tracks.findIndex((t) => t.kind === 'audio');
  const track = start.tracks[row]!;
  const screen = await openWindow(stack);
  const page = screen.page;

  // A drag of the browser's own with a real file, as a file manager sends one.
  const cdp = await page.context().newCDPSession(page);
  const [x, y] = [await screen.beatX(4), await screen.laneY(row)];
  const drag = async (type: 'dragEnter' | 'dragOver' | 'drop') => {
    const data = { items: [], files: [riff], dragOperationsMask: 1 };
    await cdp.send('Input.dispatchDragEvent', { type, x, y, data });
  };
  await drag('dragEnter');
  await drag('dragOver');
  await expect(page.locator('.dropin-tag')).toHaveText(`ON ${track.name} AT 2.1.1`);
  await drag('drop');
  const clip = page.locator(`[data-lane="${track.id}"] .clip[aria-label^="My riff"]`);
  await expect(clip).toBeVisible({ timeout: 15_000 });
  const { song, songDir } = await stack.song();
  const [landed] = song.tracks[row]!.clips;
  expect(landed).toMatchObject({ kind: 'audio', name: 'My riff', start: 4 });
  // The song plays its own copy; the file outside is only read.
  const file = landed?.kind === 'audio' ? landed.takes[0]!.file : '';
  expect(readFileSync(join(songDir, file)).length).toBeGreaterThan(SR);
  expect(readFileSync(riff)).toEqual(before);
  const heard = mono(await stack.capture('drop-riff', () => stack.playFor(4, 1.2)));
  expect(Math.abs(frequency(heard, SR, 0.3 * SR, 0.9 * SR) - 440)).toBeLessThan(2);

  // Ctrl+I: closed without a choice nothing changes; two files come in on two new tracks.
  const picks = [await sound(stack, 'low.wav', 110), await sound(stack, 'high.wav', 880)];
  const answer = (paths: string[]) =>
    stack.app!.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = (async (...args: unknown[]) => {
        (globalThis as { kbPickOptions?: unknown }).kbPickOptions = args[args.length - 1];
        return { canceled: filePaths.length === 0, filePaths };
      }) as never;
    }, paths);
  const asked = () =>
    stack.app!.evaluate(() => (globalThis as { kbPickOptions?: unknown }).kbPickOptions);
  await answer([]);
  await page.keyboard.press('Control+i');
  await expect.poll(asked).toMatchObject({ properties: ['openFile', 'multiSelections'] });
  const { filters } = (await asked()) as { filters: { extensions: string[] }[] };
  expect(filters[0]!.extensions).toEqual(expect.arrayContaining(['wav', 'WAV', 'mp3', 'flac']));
  expect(filters.at(-1)!.extensions).toEqual(['*']);
  await answer(picks);
  await page.keyboard.press('Control+i');
  await expect(page.locator('.toasts')).toContainText('Each file is on a new track of its own', {
    timeout: 15_000,
  });
  const names = async () => (await stack.song()).song.tracks.map((t) => t.name);
  expect(await names()).toEqual([
    ...start.tracks.slice(0, row + 1).map((t) => t.name),
    'low',
    'high',
    ...start.tracks.slice(row + 1).map((t) => t.name),
  ]);
  await page.keyboard.press('Control+z');
  await expect.poll(names).toEqual(start.tracks.map((t) => t.name));
  await page.keyboard.press('Control+z');
  await expect(clip).toHaveCount(0);
});
