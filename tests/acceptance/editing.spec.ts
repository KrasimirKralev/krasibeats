// Editing by mouse and keys on the real window; song.json on disk and what the engine
// plays (a capture, or its meters) are the proof, not only the DOM.
import type { Song } from '../../core/src/model/types.ts';
import { BAR, BODY, expect, openWindow, test } from './fixture.ts';
import { clipAt } from './sweep-kit.ts';
import { sleep, type Stack } from './stack.ts';
import { firstSound, mono, riseOnsets, rmsDb } from './wav.ts';

const SR = 48000;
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

test('split, move by drag, trim by drag, duplicate, delete, undo, redo', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 4, 8, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const x = (beat: number) => screen.beatX(beat);
  const bar = await screen.laneY(0, BAR);
  const body = await screen.laneY(0, BODY);
  const disk = (want: number[][], what: string) =>
    stack.diskSong((s) => sameSpans(spans(s, guitar.id), want), what);

  // Split: click the body at beat 8 (cursor), Ctrl+E.
  await page.mouse.click(await x(8), body);
  await page.keyboard.press('Control+e');
  await disk(
    [
      [4, 4],
      [8, 4],
    ],
    'split at beat 8',
  );

  // Move the right half by its top bar, 4 beats later (once the window draws the halves).
  await clipAt(stack, screen, 0, 10, BAR);
  await screen.drag([await x(10), bar], [await x(14), bar]);
  await disk(
    [
      [4, 4],
      [12, 4],
    ],
    'right half moved to beat 12',
  );

  // Trim: the moved clip's end edge 2 beats in, the left clip's start edge 1 beat in.
  await clipAt(stack, screen, 0, 15.8, BODY);
  await screen.drag([(await x(16)) - 4, body], [(await x(14)) - 4, body]);
  await screen.drag([(await x(4)) + 4, body], [(await x(5)) + 4, body]);
  const trimmed = await disk(
    [
      [5, 3],
      [12, 2],
    ],
    'both trims',
  );
  const left = trimmed.tracks.find((t) => t.id === guitar.id)!.clips[0]!;
  // Trimming the left edge by 1 beat moves the take 0.5 s into the file (120 bpm).
  expect(left.kind === 'audio' && left.takes[0]!.offset).toBeCloseTo(0.5, 6);

  // Duplicate the right clip (select it by its top bar), then delete the copy.
  await clipAt(stack, screen, 0, 13, BAR);
  await page.mouse.click(await x(13), bar);
  await page.keyboard.press('Control+d');
  await disk(
    [
      [5, 3],
      [12, 2],
      [14, 2],
    ],
    'a copy after the clip',
  );
  await clipAt(stack, screen, 0, 15, BAR);
  await page.mouse.click(await x(15), bar);
  await page.keyboard.press('Delete');
  const afterDelete = [
    [5, 3],
    [12, 2],
  ];
  await disk(afterDelete, 'the copy deleted');
  await page.keyboard.press('Control+z');
  await disk(
    [
      [5, 3],
      [12, 2],
      [14, 2],
    ],
    'undo brings the copy back',
  );
  await page.keyboard.press('Control+Shift+z');
  await disk(afterDelete, 'redo deletes it again');
  await expect(page.locator(`[data-lane="${guitar.id}"] .clip`)).toHaveCount(2);

  // The engine plays the edited song: 1.5 s of tone (beats 5–8), 2 s gap, 1 s (beats 12–14).
  const cap = mono(await stack.capture('a4', () => stack.playFor(5, 5.2)));
  const t0 = firstSound(cap) / SR;
  expect(t0).toBeGreaterThan(0);
  const level = (a: number, b: number) => rmsDb(cap, (t0 + a) * SR, (t0 + b) * SR);
  expect(level(0.05, 1.45)).toBeGreaterThan(-15);
  expect(level(1.55, 3.45)).toBeLessThan(-60);
  expect(level(3.55, 4.45)).toBeGreaterThan(-15);
  expect(level(4.55, 4.95)).toBeLessThan(-60);
});

test('drag a track by its name to reorder', async ({ stack }) => {
  const before = (await stack.song()).song.tracks.map((t) => t.name);
  expect(before).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  const screen = await openWindow(stack);
  const page = screen.page;
  const name = await page.locator('.hd').nth(2).locator('.hname').boundingBox();
  const head = await page.locator('.headcol').boundingBox();
  await screen.drag([name!.x + 20, name!.y + 8], [name!.x + 20, head!.y + 4], 12);
  const disk = await stack.diskSong((s) => s.tracks[0]?.name === 'DRUMS', 'DRUMS on top');
  expect(disk.tracks.map((t) => t.name)).toEqual(['DRUMS', 'GUITAR', 'VOCALS']);
  await expect(page.locator('.hd .hname')).toHaveText(['DRUMS', 'GUITAR', 'VOCALS']);
  // Then GUITAR down to the bottom.
  const g = await page.locator('.hd').nth(1).locator('.hname').boundingBox();
  const col = await page.locator('.headcol').boundingBox();
  await screen.drag([g!.x + 20, g!.y + 8], [g!.x + 20, col!.y + 3 * 85 - 4], 12);
  await stack.diskSong(
    (s) => s.tracks.map((t) => t.name).join() === 'DRUMS,VOCALS,GUITAR',
    'GUITAR at the bottom',
  );
  await expect(page.locator('.hd .hname')).toHaveText(['DRUMS', 'VOCALS', 'GUITAR']);
});

// WHEN: a 30 ms burst at the loop start must sound once per pass, passes 2.000 s apart
// (4 beats at 120 bpm) ± 3 ms.
test('drag-select, loop it, play the loop', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 4, 1, { hz: 1000, burstMs: 30, name: 'burst' });
  const screen = await openWindow(stack);
  const page = screen.page;
  await screen.drag(
    [await screen.beatX(4), await screen.laneY(1)],
    [await screen.beatX(8), await screen.laneY(2)],
  );
  await expect(page.locator('.selrect')).toHaveCount(2);
  await page.keyboard.press('Control+l');
  const disk = await stack.diskSong((s) => s.session.loop.on, 'the loop on');
  expect(disk.session.loop).toEqual({ on: true, start: 4, end: 8 });
  await expect(page.locator('.loopr')).not.toHaveClass(/off/);

  const since = stack.mark();
  const cap = mono(
    await stack.capture('a6', async () => {
      await page.keyboard.press('Space');
      await stack.waitEvent('transport', (t) => t.playing, { since });
      await sleep(5200);
      const stop = stack.mark();
      await page.keyboard.press('Space');
      await stack.waitEvent('transport', (t) => !t.playing, { since: stop });
    }),
  );
  const rolling = stack.events.slice(since).filter((e) => e.type === 'transport' && e.data.playing);
  expect(rolling.some((e) => e.data.looping)).toBe(true);
  expect(rolling.every((e) => e.data.beat >= 4 - 0.01 && e.data.beat <= 8 + 0.01)).toBe(true);
  // The play line wrapped back to the loop start at least twice.
  const wraps = rolling.filter((e, i) => i > 0 && e.data.beat < rolling[i - 1]!.data.beat);
  expect(wraps.length).toBeGreaterThanOrEqual(2);
  const hits = riseOnsets(cap, SR, { thresholdDb: -30 });
  expect(hits.length).toBeGreaterThanOrEqual(3);
  for (let i = 1; i < hits.length; i++) {
    expect(Math.abs((hits[i]! - hits[i - 1]!) / SR - 2)).toBeLessThan(0.003);
  }
});

/** Median post-fader peak of a track while [from, …) plays, from the engine's meters. */
async function meterDb(stack: Stack, trackId: string, from: number): Promise<number> {
  await stack.cmd('transport.play', { from });
  await sleep(400);
  const since = stack.mark();
  await sleep(700);
  await stack.cmd('transport.stop');
  const vals = stack.events
    .slice(since)
    .filter((e) => e.type === 'meters' && e.data.tracks[trackId])
    .map((e) => Math.max(...(e.data.tracks[trackId] as number[])))
    .sort((a, b) => a - b);
  expect(vals.length).toBeGreaterThan(5);
  return vals[Math.floor(vals.length / 2)]!;
}

test('add effects, change params, move the fader', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);
  await stack.placeTone(guitar.id, 0, 32, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const strip = page.getByRole('group', { name: 'GUITAR channel' });
  const flat = await meterDb(stack, guitar.id, 2);
  expect(Math.abs(flat - -6.02)).toBeLessThan(1.5);

  // EQ: pull MID 1 GAIN (500 Hz, next to the 440 Hz tone) down.
  await strip.getByRole('button', { name: 'Add an effect' }).first().click();
  await page
    .getByRole('menu', { name: 'Add an effect' })
    .getByRole('menuitem', { name: 'EQ' })
    .click();
  const editor = page.getByRole('dialog', { name: 'EQ on GUITAR' });
  await expect(editor).toBeVisible();
  const knob = await editor.getByRole('slider', { name: 'MID 1 GAIN' }).boundingBox();
  const kx = knob!.x + knob!.width / 2;
  const ky = knob!.y + knob!.height / 2;
  await screen.drag([kx, ky], [kx, ky + 60], 8);
  const withEq = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.effects[0]?.params.mid1Gain ?? 0) < -6,
    'MID 1 GAIN below -6 dB',
  );
  const eq = withEq.tracks.find((t) => t.id === guitar.id)!.effects[0]!;
  expect(eq.type).toBe('eq');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  // A second effect, a compressor, added after it.
  await strip.getByRole('button', { name: 'Add an effect' }).first().click();
  await page
    .getByRole('menu', { name: 'Add an effect' })
    .getByRole('menuitem', { name: 'COMPRESSOR' })
    .click();
  // A new effect opens its editor.
  const cEditor = page.getByRole('dialog', { name: 'COMPRESSOR on GUITAR' });
  await expect(cEditor).toBeVisible();
  await stack.diskSong(
    (s) =>
      s.tracks
        .find((t) => t.id === guitar.id)!
        .effects.map((e) => e.type)
        .join() === 'eq,compressor',
    'EQ then COMPRESSOR',
  );
  // Bypassed (its on/off is a param too), so the fader step below is measured alone.
  await cEditor.getByRole('button', { name: 'COMPRESSOR on' }).click();
  await stack.diskSong(
    (s) => s.tracks.find((t) => t.id === guitar.id)!.effects[1]!.on === false,
    'the compressor bypassed',
  );
  await page.keyboard.press('Escape');
  await expect(cEditor).toHaveCount(0);

  const cut = await meterDb(stack, guitar.id, 2);
  // The engine applied the EQ param: the tone came down by several dB.
  expect(cut).toBeLessThan(flat - 3);

  // The fader: drag its thumb down; the meter drops by the new volume, ± 0.5 dB.
  const thumb = await strip.locator('.thumb').boundingBox();
  const tx = thumb!.x + thumb!.width / 2;
  const ty = thumb!.y + thumb!.height / 2;
  await screen.drag([tx, ty], [tx, ty + 30], 6);
  const faded = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.volume ?? 0) < -3,
    'the GUITAR fader down',
  );
  const volume = faded.tracks.find((t) => t.id === guitar.id)!.volume;
  const after = await meterDb(stack, guitar.id, 2);
  expect(Math.abs(after - cut - volume)).toBeLessThan(0.5);
});
