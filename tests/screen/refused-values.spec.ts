// Two drag controls kept showing a value the core
// refused, until the song's own value next changed. The mixer fader already went back (by design,
// a knob or fader value that the core refuses falls back); now the tempo box and the
// dB readout on a track header do too: at once on a refusal, and 2 s after a value the core
// accepted but left as it was.
import type { Locator } from '@playwright/test';
import { drag, expect, openApp, test } from './helpers.ts';

const centre = async (loc: Locator): Promise<[number, number]> => {
  const b = await loc.boundingBox();
  if (!b) throw new Error('not on screen');
  return [b.x + b.width / 2, b.y + b.height / 2];
};

test('a tempo drag the core refuses goes back to the song tempo', async ({ page, core }) => {
  await openApp(page, core);
  const tempo = page.locator('.t-tempo');
  await expect(tempo.locator('b')).toHaveText('120');
  // What the core answers while a take is recording (core/src/commands/song-defs.ts).
  core.failNext('song.setTempo', 'Stop recording before changing the tempo');
  const at = await centre(tempo);
  await drag(page, at, [at[0], at[1] - 40], 6);
  await core.waitFor('song.setTempo');
  await expect(page.locator('.toast')).toContainText('Stop recording before changing the tempo');
  expect(core.song.tempo).toBe(120);
  // The song is still at 120 BPM: the box must say so again, as a refused fader does.
  await expect(tempo.locator('b')).toHaveText('120', { timeout: 4000 });
});

test("a track header's volume drag the core refuses goes back to the song's level", async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  const before = await readout.getAttribute('aria-valuenow');
  core.failNext('track.setVolume', 'The engine said no');
  const at = await centre(readout);
  await drag(page, at, [at[0], at[1] - 30], 6);
  await core.waitFor('track.setVolume');
  await expect(page.locator('.toast')).toContainText('The engine said no');
  await expect(readout).toHaveAttribute('aria-valuenow', before ?? '', { timeout: 4000 });
});

test('a tempo the core takes stays on screen until the song shows it (no flash back)', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const tempo = page.locator('.t-tempo');
  await expect(tempo.locator('b')).toHaveText('120');
  // The reply can come before the song event: the box must not drop back to 120 in between.
  core.holdSongEvents(true);
  const at = await centre(tempo);
  await drag(page, at, [at[0], at[1] - 40], 6);
  expect((await core.waitFor('song.setTempo')).args).toEqual({ bpm: 130 });
  await page.waitForTimeout(600);
  await expect(tempo.locator('b')).toHaveText('130');
  core.holdSongEvents(false);
  await expect(tempo.locator('b')).toHaveText('130');
  expect(core.song.tempo).toBe(130);
});
