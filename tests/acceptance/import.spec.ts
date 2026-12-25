// IMPORT MAGDA PROJECT from the song menu, on the real stack: the window's own file dialog answers
// (stubbed in the Electron main process, nothing opens on screen), the real core reads the old
// project and copies its recording, and the engine plays the imported song.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, openWindow, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { firstSound, floatWav, frequency, mono } from './wav.ts';

const SR = 48000;

/** A MAGDA project in the throwaway folder: one recording, one clip, a drum clip. */
async function oldProject(stack: Stack): Promise<string> {
  const dir = join(stack.root, 'old', 'Riff');
  await mkdir(join(dir, 'Media'), { recursive: true });
  const tone = new Float32Array(SR * 2);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / SR);
  await writeFile(join(dir, 'Media', 'Track 1_1.wav'), floatWav(tone, SR));
  const pad = (note: number, name: string) => ({
    lowNote: note,
    highNote: note,
    muted: false,
    solo: false,
    elements: [{ type: 'device', device: { name, pluginId: 'magdasampler' } }],
  });
  const body = {
    magdaVersion: '1.0.0-beta.3',
    schemaVersion: 3,
    project: { name: 'Riff', tempo: 120, timeSignature: [4, 4] },
    tracks: [
      { id: 1, type: 0, name: '1 Track', volume: 1, pan: 0, audioInputDevice: 'Input 1' },
      {
        id: 2,
        type: 0,
        name: 'Drums',
        volume: 1,
        pan: 0,
        audioInputDevice: '',
        chainElements: [
          {
            type: 'device',
            device: {
              pluginId: 'drumgrid',
              bypassed: false,
              pads: { chains: [pad(36, 'Kick-4'), pad(40, 'Snare-4')] },
            },
          },
        ],
      },
    ],
    sources: [{ id: 1, filePath: 'Media/Track 1_1.wav', sampleRate: SR }],
    clips: [
      {
        id: 1,
        trackId: 1,
        name: 'riff',
        type: 0,
        enabled: true,
        stackOrder: 1,
        placement: { startBeat: 0, lengthBeats: 4 },
        audio: {
          events: [{ id: 1, sourceId: 1, startBeat: 0, lengthBeats: 4, anchorSamples: '0' }],
        },
      },
      {
        id: 2,
        trackId: 2,
        name: 'beat',
        type: 1,
        enabled: true,
        stackOrder: 2,
        placement: { startBeat: 8, lengthBeats: 4 },
        midiNotes: [
          { id: 1, noteNumber: 36, velocity: 110, startBeat: 0, lengthBeats: 0.05 },
          { id: 2, noteNumber: 40, velocity: 100, startBeat: 1, lengthBeats: 0.05 },
        ],
      },
    ],
    automation: { lanes: [], clips: [] },
  };
  const file = join(dir, 'Riff.mgd');
  await writeFile(file, deflateSync(Buffer.from(JSON.stringify(body))));
  return file;
}

// Fails if the menu entry, the shell's file dialog bridge (app/main.cjs kb:pickProject) or the
// core's song.importMagda stops working: no new song, or one that does not play.
test('IMPORT MAGDA PROJECT from the song menu: it becomes the open song and plays', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const file = await oldProject(stack);
  const before = readFileSync(file);
  const first = await stack.song();
  const screen = await openWindow(stack);
  const page = screen.page;

  // The file dialog is closed without picking: nothing changes.
  await stack.app!.evaluate(({ dialog }) => {
    dialog.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as never;
  });
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Import MAGDA project' }).click();
  await expect(page.getByRole('menuitem', { name: 'New song' })).toBeVisible();
  expect((await stack.song()).songDir).toBe(first.songDir);

  // A project is picked: only .mgd files are offered, and the picked path is what is read.
  await stack.app!.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      const options = args[args.length - 1] as { filters?: { extensions: string[] }[] };
      (globalThis as { kbPickOptions?: unknown }).kbPickOptions = options;
      return { canceled: false, filePaths: [picked] };
    }) as never;
  }, file);
  await page.getByRole('menuitem', { name: 'Import MAGDA project' }).click();
  await expect(page.getByText('Imported: 2 tracks, 2 clips, 1 recording')).toBeVisible({
    timeout: 20_000,
  });
  const asked = await stack.app!.evaluate(
    () => (globalThis as { kbPickOptions?: unknown }).kbPickOptions,
  );
  expect(asked).toMatchObject({ filters: [{ extensions: ['mgd'] }], properties: ['openFile'] });
  await expect(
    page.getByText(/The drums of "Drums" play on the drum kit of this program/),
  ).toBeVisible();
  await expect(page.locator('.songname')).toContainText('RIFF');

  const { song, songDir } = await stack.song();
  expect(songDir).toBe(join(stack.songsDir, 'Riff'));
  expect(song.tracks.map((t) => [t.name, t.kind, t.clips.length])).toEqual([
    ['1 Track', 'audio', 1],
    ['Drums', 'drums', 1],
  ]);
  expect(readFileSync(join(songDir, 'audio', 'Track 1_1.wav'))).toEqual(
    readFileSync(join(stack.root, 'old', 'Riff', 'Media', 'Track 1_1.wav')),
  );
  // The MAGDA project is only read.
  expect(readFileSync(file)).toEqual(before);

  // The engine plays the imported recording (440 Hz from beat 0) and the drums (from beat 8).
  const riff = mono(await stack.capture('import-riff', () => stack.playFor(0, 1.2)));
  const at = firstSound(riff);
  expect(at).toBeGreaterThanOrEqual(0);
  expect(Math.abs(frequency(riff, SR, at + 0.2 * SR, at + 0.8 * SR) - 440)).toBeLessThan(2);
  const beat = mono(await stack.capture('import-beat', () => stack.playFor(8, 1.2)));
  expect(firstSound(beat)).toBeGreaterThanOrEqual(0);
});
