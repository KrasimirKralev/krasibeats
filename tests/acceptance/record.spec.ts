// The window starts on the song, records IN 1 with a count-in, and stacks a second take.
import { join } from 'node:path';
import type { Song } from '../../core/src/model/types.ts';
import { expect, openWindow, test } from './fixture.ts';
import { recordWithKeys } from './screen-ops.ts';
import { BLOCK } from './takes.ts';
import { firstSound, frequency, mono, peakDb, readWav, switchFrame } from './wav.ts';

test('launch shows the song and SAVED', async ({ stack }) => {
  const disk = await stack.songOnDisk();
  const screen = await openWindow(stack);
  const page = screen.page;
  await expect(page.locator('.songname')).toContainText(disk.name.toUpperCase());
  await expect(page.locator('.hd .hname')).toHaveText(disk.tracks.map((t) => t.name));
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
  await expect(page.locator('.status')).toContainText('AUDIO · VIRTUAL');
  // The page's key came over IPC from the shell, never in the URL.
  expect(page.url()).not.toContain('#t=');
  const token = await page.evaluate(() =>
    (window as unknown as { kbShell: { getToken(): Promise<string> } }).kbShell.getToken(),
  );
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(token).toBe(stack.token);
  // A change by hand shows SAVED again once song.json on disk has it.
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Song name' }).fill('Launch Day');
  await page.getByRole('textbox', { name: 'Song name' }).press('Enter');
  await expect(page.locator('.songname')).toContainText('LAUNCH DAY');
  await stack.diskSong((s) => s.name === 'Launch Day', 'the new name');
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
  expect(stack.consoleLines).toEqual([]);
});

const SR = 48000;
const audioClip = (s: Song, trackId: string) => {
  const c = s.tracks.find((t) => t.id === trackId)?.clips[0];
  return c?.kind === 'audio' ? c : undefined;
};

// WHEN: the count-in (1 bar + the 0.5 beat pre-roll) is in the file but hidden by the take
// offset, and the input switch we make the moment the engine reports the count-in over lands
// 0–400 ms after that offset (event → test → hook latency).
// WHAT: 440 Hz before, 880 Hz after, ± 1 Hz, peak -6.02 ± 0.5 dB.
test('record IN 1 with count-in: the take WAV holds the input', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  expect(song.session.countInBars).toBe(1);
  const screen = await openWindow(stack);
  const page = screen.page;
  await page.getByRole('button', { name: 'Arm GUITAR for recording' }).click();
  await stack.diskSong((s) => s.session.tracks[guitar.id]?.armed === true, 'GUITAR armed');

  const rec = recordWithKeys(stack, screen, {
    row: 0,
    from: 4,
    beats: 4,
    hz: 440,
    hzAfterCountIn: 880,
  });
  await expect(page.locator('.t-rec')).toContainText('Count-in', { timeout: 5000 });
  await expect(page.locator('.t-rec')).toContainText(/take 1/i, { timeout: 8000 });
  const { sawCountIn } = await rec;
  expect(sawCountIn).toBe(true);

  const disk = await stack.diskSong((s) => !!audioClip(s, guitar.id), 'a clip on GUITAR');
  const clip = audioClip(disk, guitar.id)!;
  expect(clip.start).toBeCloseTo(4, 6);
  expect(clip.takes).toHaveLength(1);
  const take = clip.takes[0]!;
  const preRoll = ((1 * 4 + 0.5) * 60) / disk.tempo;
  // The file starts at the pre-roll to within an audio block (note C in contract.spec.ts).
  expect(Math.abs(take.offset - preRoll)).toBeLessThanOrEqual(BLOCK);
  const { songDir } = await stack.song();
  expect(stack.files(join(songDir, 'audio')).filter((f) => f.endsWith('.wav'))).toEqual([
    take.file.slice('audio/'.length),
  ]);
  const wav = readWav(join(songDir, take.file));
  expect(wav).toMatchObject({ sampleRate: SR, float: true, bits: 32 });
  const x = mono(wav);
  const switched = switchFrame(x, SR, 660) / SR;
  expect(switched).toBeGreaterThan(take.offset - 0.02);
  expect(switched).toBeLessThan(take.offset + 0.4);
  expect(Math.abs(frequency(x, SR, 0.1 * SR, (take.offset - 0.05) * SR) - 440)).toBeLessThan(1);
  const end = take.offset + (clip.length * 60) / disk.tempo;
  expect(Math.abs(frequency(x, SR, (switched + 0.05) * SR, (end - 0.05) * SR) - 880)).toBeLessThan(
    1,
  );
  expect(Math.abs(peakDb(x, (switched + 0.05) * SR, (end - 0.05) * SR) + 6.02)).toBeLessThan(0.5);
  // The clip the screen draws is where song.json says (also checks the pinned view's geometry).
  const box = await page.locator(`[data-clip-id="${clip.id}"]`).boundingBox();
  expect(Math.abs(box!.x - (await screen.beatX(4)))).toBeLessThan(3);
  expect(Math.abs(box!.width - clip.length * 20)).toBeLessThan(4);
  // Nothing is left of the journal once the take has landed.
  expect(stack.files(songDir)).not.toContain('.recording.json');
});

test('record again stacks TAKE 2/2; the badge switches what plays', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  const screen = await openWindow(stack);
  const page = screen.page;
  await page.getByRole('button', { name: 'Arm GUITAR for recording' }).click();
  await recordWithKeys(stack, screen, { row: 0, from: 4, beats: 4, hz: 440 });
  await recordWithKeys(stack, screen, { row: 0, from: 4, beats: 4, hz: 880 });
  const disk = await stack.diskSong(
    (s) => audioClip(s, guitar.id)?.takes.length === 2,
    'two takes on one GUITAR clip',
  );
  expect(disk.tracks.find((t) => t.id === guitar.id)!.clips).toHaveLength(1);
  const clip = audioClip(disk, guitar.id)!;
  expect(clip.activeTake).toBe(1);
  const badge = page.locator(`[data-clip-id="${clip.id}"] .takebadge`);
  await expect(badge).toHaveText('TAKE 2/2');
  const { songDir } = await stack.song();
  const hzOf = (file: string) => {
    const x = mono(readWav(join(songDir, file)));
    return frequency(x, SR, 0.1 * SR, x.length - 0.1 * SR);
  };
  expect(Math.abs(hzOf(clip.takes[0]!.file) - 440)).toBeLessThan(1);
  expect(Math.abs(hzOf(clip.takes[1]!.file) - 880)).toBeLessThan(1);

  // What plays from the clip start: the take the badge shows.
  const playedHz = async (name: string) => {
    const cap = await stack.capture(name, () => stack.playFor(clip.start, 1.2));
    const x = mono(cap);
    const at = firstSound(x);
    expect(at).toBeGreaterThanOrEqual(0);
    return frequency(x, SR, at + 0.05 * SR, at + 0.8 * SR);
  };
  expect(Math.abs((await playedHz('take2')) - 880)).toBeLessThan(2);
  await badge.click();
  await expect(badge).toHaveText('TAKE 1/2');
  await stack.diskSong((s) => audioClip(s, guitar.id)?.activeTake === 0, 'take 1 active');
  expect(Math.abs((await playedHz('take1')) - 440)).toBeLessThan(2);
  await badge.click();
  await expect(badge).toHaveText('TAKE 2/2');
  await stack.diskSong((s) => audioClip(s, guitar.id)?.activeTake === 1, 'take 2 active');
  expect(Math.abs((await playedHz('take2-again')) - 880)).toBeLessThan(2);
});
