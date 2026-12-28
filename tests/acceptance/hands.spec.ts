// The gestures of a field report, on the real window against the real core and
// engine: the right-click menu, drags after the window's text got selected, the track header as
// a handle, and the mixer put away. song.json on disk is the proof.
import type { Song } from '../../core/src/model/types.ts';
import { BAR, BODY, expect, openWindow, test } from './fixture.ts';
import { sleep, type Stack } from './stack.ts';
import { firstSound, mono, rmsDb } from './wav.ts';

const spans = (s: Song, trackId: string) =>
  s.tracks
    .find((t) => t.id === trackId)!
    .clips.map((c) => [c.start, c.length])
    .sort((a, b) => a[0]! - b[0]!);
const sameSpans = (a: number[][], b: number[][]) =>
  a.length === b.length && a.every((x, i) => x.every((v, j) => Math.abs(v - b[i]![j]!) < 1e-6));

async function guitarOf(stack: Stack) {
  const { song } = await stack.song();
  return song.tracks.find((t) => t.name === 'GUITAR')!;
}

test('right-click COPY, CUT and PASTE change the song on disk; undo takes them back', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 4, 8, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const body = await screen.laneY(0, BODY);
  const menu = page.getByRole('menu', { name: 'Edit' });
  const pick = (name: string) => menu.getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });
  const disk = (want: number[][], what: string) =>
    stack.diskSong((s) => sameSpans(spans(s, guitar.id), want), what);

  await page.mouse.click(await screen.beatX(6), body, { button: 'right' });
  await expect(menu).toBeVisible();
  await pick('COPY').click();
  await page.mouse.click(await screen.beatX(20), body, { button: 'right' });
  await pick('PASTE').click();
  await disk(
    [
      [4, 8],
      [20, 8],
    ],
    'the copy pasted at beat 20',
  );

  await page.keyboard.press('Control+z');
  await disk([[4, 8]], 'undo removes the pasted copy');

  // CUT takes the clip away; PASTE from the menu puts it down where the pointer is.
  await page.mouse.click(await screen.beatX(6), body, { button: 'right' });
  await pick('CUT').click();
  await disk([], 'the clip cut');
  await page.mouse.click(await screen.beatX(32), body, { button: 'right' });
  await pick('PASTE').click();
  await disk([[32, 8]], 'the cut clip pasted at beat 32');
});

test('with the text of the window selected, clips and tracks still answer the mouse', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 4, 8, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  // What Ctrl+A or a drag over a header used to leave behind (the field report).
  await page.evaluate(() => document.getSelection()?.selectAllChildren(document.body));

  const bar = await screen.laneY(0, BAR);
  await screen.drag([await screen.beatX(6), bar], [await screen.beatX(10), bar]);
  await stack.diskSong((s) => sameSpans(spans(s, guitar.id), [[8, 8]]), 'the clip moved 4 beats');

  // The track moves by a free part of its header (right of its last button), not only by its name.
  const hd = await page.locator('.hd').first().boundingBox();
  const last = await page.getByRole('button', { name: 'Bass for GUITAR' }).boundingBox();
  const head = await page.locator('.headcol').boundingBox();
  const free = last!.x + last!.width + 5;
  await screen.drag([free, hd!.y + 50], [free, head!.y + 3 * 85 - 4], 12);
  const moved = await stack.diskSong((s) => s.tracks[2]?.name === 'GUITAR', 'GUITAR at the bottom');
  expect(moved.tracks.map((t) => t.name)).toEqual(['VOCALS', 'DRUMS', 'GUITAR']);
  expect(await page.evaluate(() => String(document.getSelection()))).toBe('');

  // Its buttons still answer a click, and the volume readout a drag.
  await page.getByRole('button', { name: 'Mute GUITAR' }).first().click();
  await expect
    .poll(async () => (await stack.song()).song.session.tracks[guitar.id]?.mute)
    .toBe(true);
  const db = await page.locator('.hd').nth(2).locator('.hdb').boundingBox();
  await screen.drag([db!.x + 10, db!.y + 6], [db!.x + 10, db!.y - 34], 8);
  await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.volume ?? 0) > 5,
    'GUITAR louder from its header readout',
  );
});

test('M puts the mixer away on the real window and the lanes take its room', async ({ stack }) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  await expect(page.locator('.mixer')).toBeVisible();
  const before = (await page.locator('.tracks').boundingBox())!.height;
  await screen.focusSong();
  await page.keyboard.press('m');
  await expect(page.locator('.mixer')).toHaveCount(0);
  await expect
    .poll(async () => (await page.locator('.tracks').boundingBox())!.height)
    .toBeGreaterThan(before + 200);
  await page.getByRole('button', { name: 'Show the mixer (M)' }).click();
  await expect(page.locator('.mixer')).toBeVisible();
});

test('the sound follows a fader while it is held; the release changes the song, in one step', async ({
  stack,
}) => {
  const SR = 48000;
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 0, 24, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const strip = page.getByRole('group', { name: 'GUITAR channel' });
  const slider = strip.getByRole('slider', { name: 'GUITAR volume' });
  const thumb = await strip.locator('.thumb').boundingBox();
  const tx = thumb!.x + thumb!.width / 2;
  const ty = thumb!.y + thumb!.height / 2;
  const state = async () => {
    const song = await stack.cmdRaw<{ song: Song }>('song.get');
    const history = await stack.cmd<{ undo: { label: string }[] }>('history');
    const volume = song.result!.song.tracks.find((t) => t.id === guitar.id)!.volume;
    return { rev: song.rev ?? -1, undo: history.undo.map((u) => u.label), volume };
  };
  const before = await state();
  expect(before.volume).toBe(0);

  // Seconds since the play command returned, of each moment of the hand.
  const at = { dragEnd: 0, release: 0, end: 0 };
  let heldDb = 0;
  let held = before;
  const cap = mono(
    await stack.capture('held-fader', async () => {
      const since = stack.mark();
      await stack.cmd('transport.play', { from: 0 });
      await stack.waitEvent('transport', (t) => t.playing, { since });
      const t0 = performance.now();
      const now = () => (performance.now() - t0) / 1000;
      await sleep(1000);
      await page.mouse.move(tx, ty);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(tx, ty + i * 4);
        await sleep(40);
      }
      at.dragEnd = now();
      // The hand holds still, longer than a forgotten preview would last (3 s).
      await sleep(3600);
      heldDb = Number(await slider.getAttribute('aria-valuenow'));
      held = await state();
      at.release = now();
      await page.mouse.up();
      await sleep(1300);
      at.end = now();
      const stop = stack.mark();
      await stack.cmd('transport.stop');
      await stack.waitEvent('transport', (t) => !t.playing, { since: stop });
    }),
  );

  // While the thumb was held nothing of the song changed.
  expect(heldDb).toBeLessThan(-4);
  expect(held).toEqual(before);
  const after = await state();
  expect(after.volume).toBe(heldDb);
  expect(after.rev).toBe(before.rev + 1);
  expect(after.undo).toEqual([...before.undo, 'Change volume']);

  // The capture: full level, then the held level from the drag on, through the release.
  const t0 = firstSound(cap) / SR;
  expect(t0).toBeGreaterThan(0);
  const level = (a: number, b: number) => rmsDb(cap, (t0 + a) * SR, (t0 + b) * SR);
  const full = level(0.2, 0.9);
  expect(full).toBeGreaterThan(-15);
  const whileHeld = level(at.dragEnd + 0.4, at.release - 0.2);
  expect(Math.abs(whileHeld - (full + heldDb))).toBeLessThan(1);
  const afterRelease = level(at.release + 0.4, at.end - 0.2);
  expect(Math.abs(afterRelease - (full + heldDb))).toBeLessThan(1);
  // No gap anywhere, and no jump back up to the old level at the release or when a preview
  // would have run out: every 20 ms from the end of the drag on is at the held level.
  const windows: number[] = [];
  for (let t = at.dragEnd + 0.4; t < at.end - 0.2; t += 0.02) windows.push(level(t, t + 0.02));
  expect(Math.min(...windows)).toBeGreaterThan(full + heldDb - 1.5);
  expect(Math.max(...windows)).toBeLessThan(full + heldDb + 1.5);
  // And before the drag every 20 ms is at the full level (the tone has no holes of its own).
  const lead: number[] = [];
  for (let t = 0.2; t < 0.9; t += 0.02) lead.push(level(t, t + 0.02));
  expect(Math.min(...lead)).toBeGreaterThan(full - 1.5);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await state()).volume).toBe(0);
});

test('right-click a track and DELETE TRACK: gone from the song on disk; undo brings it back', async ({
  stack,
}) => {
  const before = (await stack.song()).song.tracks.map((t) => t.name);
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 4, 8, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const menu = page.getByRole('menu', { name: /^Track / });
  const names = (s: Song) => s.tracks.map((t) => t.name);

  await page.locator(`[data-track-name="${guitar.id}"]`).click({ button: 'right' });
  await expect(menu).toHaveAccessibleName('Track GUITAR');
  await menu.getByRole('menuitem', { name: 'DELETE TRACK' }).click();
  await stack.diskSong(
    (s) => !names(s).includes('GUITAR') && s.tracks.length === before.length - 1,
    'the track deleted',
  );
  await expect(page.locator('.toast')).toContainText('GUITAR deleted');
  await expect(page.locator(`[data-track-name="${guitar.id}"]`)).toHaveCount(0);

  // One Ctrl+Z: the track is back in its place with its clip.
  await page.keyboard.press('Control+z');
  await stack.diskSong(
    (s) => names(s).join('|') === before.join('|') && sameSpans(spans(s, guitar.id), [[4, 8]]),
    'undo brings the track and its clip back',
  );
  await expect(page.locator(`[data-track-name="${guitar.id}"]`)).toBeVisible();

  // RENAME and a colour from the same menu reach the song on disk too.
  await page.locator(`[data-track-name="${guitar.id}"]`).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: /^RENAME/ }).click();
  const input = page.getByRole('textbox', { name: 'Track name' });
  await input.fill('RHYTHM');
  await input.press('Enter');
  await stack.diskSong((s) => names(s).includes('RHYTHM'), 'the track renamed');
  await page.locator(`[data-track-name="${guitar.id}"]`).click({ button: 'right' });
  await menu.getByRole('menuitemradio', { name: 'Colour pink' }).click();
  await stack.diskSong(
    (s) => s.tracks.find((t) => t.id === guitar.id)?.color === 'pink',
    'the track recoloured',
  );
  expect(stack.consoleLines).toEqual([]);
});
