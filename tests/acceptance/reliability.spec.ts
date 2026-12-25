// The tests play systemd's part. Killing the screen never touches a recording;
// killing the engine loses nothing that reached the disk; unplugging finalises the take.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, openWindow, Screen, PLACE, test } from './fixture.ts';
import { sleep } from './stack.ts';
import { armGuitarAndRecord, clipOn, continuousSine, SR } from './takes.ts';
import { frequency, mono, readWav } from './wav.ts';

test('kill the screen mid-record: recording continues; reopening reconnects', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const rec = await armGuitarAndRecord(stack, screen, 4);
  await expect(screen.page.getByRole('button', { name: 'Stop recording (F9)' })).toBeVisible();
  await sleep(1000);
  const before = statSync(rec.file).size;
  await stack.killWindow();
  const killedAt = Date.now();
  // Nobody watches the window: the engine records on and keeps flushing the take.
  await sleep(2000);
  const during = statSync(rec.file).size;
  expect(during).toBeGreaterThan(before + 1.5 * SR * 4 * 0.8);
  const rolling = stack.events.filter((e) => e.type === 'transport' && e.at > killedAt + 1000);
  expect(rolling.length).toBeGreaterThan(10);
  expect(rolling.every((e) => e.data.recording)).toBe(true);

  // Reopen: the screen reconnects and shows the take still running, its play line moving.
  const page = await stack.launchWindow();
  const again = new Screen(page, PLACE);
  await expect(page.getByRole('button', { name: 'Stop recording (F9)' })).toBeVisible();
  await expect(page.locator('.t-rec')).toHaveClass(/rolling/);
  // The same take, by number: the reopened screen knows which take is running.
  await expect(page.locator('.t-rec')).toContainText(/take 1 · recording/i);
  const pos = page.locator('.t-pos b');
  const p1 = await pos.textContent();
  await expect.poll(() => pos.textContent(), { timeout: 4000 }).not.toBe(p1);
  expect(statSync(rec.file).size).toBeGreaterThan(during);

  // Stop from the new window: one take spanning the kill, the sine unbroken in it.
  const stopAt = stack.mark();
  await again.focusSong();
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since: stopAt, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, rec.guitar.id), 'the take on GUITAR');
  const clip = clipOn(disk, rec.guitar.id)!;
  const take = clip.takes[0]!;
  expect(join(rec.songDir, take.file)).toBe(rec.file);
  const x = mono(readWav(rec.file));
  const end = take.offset + (clip.length * 60) / disk.tempo;
  // 1 s before the kill + 2 s without a window + the relaunch, after the count-in.
  expect(end - take.offset).toBeGreaterThan(3);
  continuousSine(x, take.offset + 0.02, end - 0.02);
  expect(Math.abs(frequency(x, SR, take.offset * SR, end * SR) - 440)).toBeLessThan(1);
  await expect(page.locator(`[data-clip-id="${clip.id}"]`)).toBeVisible();
});

// The engine is SIGKILLed mid-take and started again (systemd's Restart=on-failure). The core's
// rules (docs/design-decisions.md): repair the header from the file size, land the take with
// the journal's fileStart, hide the pre-roll, delete the journal.
test('kill the engine mid-record: the take is recovered when it comes back', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  const rec = await armGuitarAndRecord(stack, screen, 4);
  await sleep(2500);
  const lost = stack.mark();
  await stack.killEngine();
  const sizeAtKill = statSync(rec.file).size;
  await stack.waitEvent('engine', (e) => e.connected === false, { since: lost });
  await expect(page.locator('.status')).toContainText('AUDIO ENGINE OFFLINE');
  expect(stack.files(rec.songDir)).toContain('.recording.json');
  const raw = readWav(rec.file);
  // The engine flushed audio while recording; only its header waits for a clean finish.
  expect(raw.frames / SR).toBeGreaterThan(2);

  const back = stack.mark();
  await stack.startEngine();
  await stack.waitEvent('engine', (e) => e.connected && e.deviceOk, {
    since: back,
    timeoutMs: 20_000,
  });
  await stack.waitEvent('recorded', () => true, { since: back, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, rec.guitar.id), 'the recovered take');
  expect(stack.files(rec.songDir)).not.toContain('.recording.json');
  const clip = clipOn(disk, rec.guitar.id)!;
  const take = clip.takes[0]!;
  expect(join(rec.songDir, take.file)).toBe(rec.file);
  expect(clip.start).toBeCloseTo(rec.journal.start, 6);
  expect(take.offset).toBeCloseTo(
    ((rec.journal.start - rec.journal.fileStart) * 60) / disk.tempo,
    3,
  );
  const wav = readWav(rec.file);
  // Header repaired from the file size: it now claims exactly the frames on disk.
  expect(wav.headerDataBytes).toBe(wav.frames * wav.channels * (wav.bits / 8));
  expect(statSync(rec.file).size).toBeGreaterThanOrEqual(sizeAtKill);
  const end = take.offset + (clip.length * 60) / disk.tempo;
  expect(Math.abs(end - wav.frames / SR)).toBeLessThan(0.05);
  // Recorded up to the crash: at least the 2.5 s we waited, the sine unbroken.
  expect(end - take.offset).toBeGreaterThan(2);
  continuousSine(mono(wav), take.offset + 0.02, end - 0.1);
  await expect(page.locator('.status')).toContainText('AUDIO · VIRTUAL');
  await expect(page.locator(`[data-clip-id="${clip.id}"]`)).toBeVisible();
});

test('unplug and replug: take finalised, the screen says so, records again', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  const banners = page.locator('.banners');
  const rec = await armGuitarAndRecord(stack, screen, 4);
  await sleep(1500);
  const gone = stack.mark();
  await stack.virtual('virtual.unplug');
  await stack.waitEvent('engine', (e) => e.connected && e.deviceOk === false, { since: gone });
  await expect(banners).toContainText('Audio interface unplugged');
  await expect(page.locator('.status')).toContainText('VIRTUAL INPUT · UNPLUGGED');
  expect(stack.kbStatus().engine).toMatchObject({ connected: true, deviceOk: false });
  // The engine stopped and finalised the take; the core landed it.
  await stack.waitEvent('recorded', () => true, { since: gone, timeoutMs: 15_000 });
  await expect(page.getByRole('button', { name: 'Record (F9)' })).toBeVisible();
  const disk = await stack.diskSong((s) => !!clipOn(s, rec.guitar.id), 'the finalised take');
  const landed = clipOn(disk, rec.guitar.id)!;
  const take = landed.takes[0]!;
  const wav = readWav(join(rec.songDir, take.file));
  expect(wav.headerDataBytes).toBe(wav.frames * wav.channels * (wav.bits / 8));
  // Finalised at the unplug: the 1.5 s recorded after the count-in are all in the clip.
  expect((landed.length * 60) / disk.tempo).toBeGreaterThan(1.2);
  expect(Math.abs(wav.frames / SR - take.offset - (landed.length * 60) / disk.tempo)).toBeLessThan(
    0.05,
  );
  expect(stack.files(rec.songDir)).not.toContain('.recording.json');

  const back = stack.mark();
  await stack.virtual('virtual.replug');
  await stack.waitEvent('engine', (e) => e.connected && e.deviceOk, { since: back });
  await expect(banners).not.toContainText('unplugged');
  await expect(page.locator('.status')).toContainText('VIRTUAL INPUT · OK');
  // It records again once the interface is back.
  await page.mouse.click(await screen.beatX(16), await screen.laneY(0));
  const again = stack.mark();
  await page.keyboard.press('F9');
  await stack.waitEvent('transport', (t) => t.recording && t.beat > 17, { since: again });
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since: again, timeoutMs: 15_000 });
  await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === rec.guitar.id)?.clips.length ?? 0) === 2,
    'a second clip at bar 5',
  );
});
