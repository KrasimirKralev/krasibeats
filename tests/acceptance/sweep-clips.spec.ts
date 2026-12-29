// Sweep, clips and editing: the keys and menu rows used to edit, on the real window with the
// real core and engine, each checked on the core and taken back with one Ctrl+Z.
import { join } from 'node:path';
import { BAR, BODY, expect, openWindow, test, type Screen } from './fixture.ts';
import {
  clipAt,
  expectQuiet,
  oneStep,
  sameSpans,
  snap,
  spans,
  track,
  undoOnce,
  type Snap,
} from './sweep-kit.ts';
import type { Stack } from './stack.ts';
import { frequency, mono, readWav, rmsDb } from './wav.ts';

const SR = 48000;

/**
 * A click on a clip's top bar at `beat` on lane `row`: selects it (Shift adds). It waits for the
 * window to draw the clip first: right after a paste the core has it before the window does.
 */
async function pickClip(stack: Stack, screen: Screen, row: number, beat: number, shift = false) {
  const page = screen.page;
  const [x, y] = await clipAt(stack, screen, row, beat, BAR);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(x, y);
  if (shift) await page.keyboard.up('Shift');
}

/** A click on an empty part of lane `row`: the cursor goes there and the track is chosen. */
async function pointAt(screen: Screen, row: number, beat: number) {
  await screen.page.mouse.click(await screen.beatX(beat), await screen.laneY(row, BODY));
}

const has = (name: string, want: [number, number][]) => (s: Snap['song']) =>
  sameSpans(spans(s, name), want);

test('Ctrl+J joins two clips picked with Shift into one recording; one Ctrl+Z parts them', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitarId = track((await snap(stack)).song, 'GUITAR').id;
  await stack.placeTone(guitarId, 4, 4, { hz: 440, name: 'a' });
  await stack.placeTone(guitarId, 12, 4, { hz: 880, name: 'b' });
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  expect(spans(before.song, 'GUITAR')).toEqual([
    [4, 4],
    [12, 4],
  ]);

  await pickClip(stack, screen, 0, 6);
  await pickClip(stack, screen, 0, 14, true);
  await expect(page.locator('.clip.sel')).toHaveCount(2);
  await page.keyboard.press('Control+j');
  const after = await oneStep(stack, before, has('GUITAR', [[4, 12]]), 'one clip 4..16', 'Join');
  // The joined clip is the selection now.
  const joined = track(after.song, 'GUITAR').clips[0]!;
  await expect(page.locator(`[data-clip-id="${joined.id}"]`)).toHaveClass(/\bsel\b/);

  // Two files: the core renders one new recording; it holds both tones where they played and
  // silence in the gap (measured, not heard).
  expect(joined.kind).toBe('audio');
  if (joined.kind !== 'audio') return;
  const take = joined.takes[joined.activeTake]!;
  const { songDir } = await stack.song();
  const x = mono(readWav(join(songDir, take.file)));
  const at = (beat: number) => (take.offset + (beat - 4) * 0.5) * SR;
  expect(Math.abs(frequency(x, SR, at(4.2), at(7.8)) - 440)).toBeLessThan(2);
  expect(rmsDb(x, at(8.2), at(11.8))).toBeLessThan(-60);
  expect(Math.abs(frequency(x, SR, at(12.2), at(15.8)) - 880)).toBeLessThan(2);

  await undoOnce(screen, stack, before, 'the join');
  await expectQuiet(stack, screen);
});

test('Ctrl+C and Ctrl+V at the cursor; arrows choose the place; Ctrl+X; Backspace', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitarId = track((await snap(stack)).song, 'GUITAR').id;
  await stack.placeTone(guitarId, 4, 4, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  let before = await snap(stack);
  expect(spans(before.song, 'VOCALS')).toEqual([]);

  // Copy the GUITAR clip; paste it on VOCALS at beat 12.
  await pickClip(stack, screen, 0, 6);
  await page.keyboard.press('Control+c');
  await pointAt(screen, 1, 12);
  await page.keyboard.press('Control+v');
  await oneStep(stack, before, has('VOCALS', [[12, 4]]), 'a copy on VOCALS at 12', 'Paste');
  await undoOnce(screen, stack, before, 'the paste');

  // Without the mouse: Right four times (a 1/16 grid: one beat), Up to GUITAR, paste there.
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Control+v');
  before = await oneStep(
    stack,
    before,
    has('GUITAR', [
      [4, 4],
      [13, 4],
    ]),
    'a copy on GUITAR at 13',
    'Paste',
  );
  expect(spans(before.song, 'VOCALS')).toEqual([]);

  // Ctrl+X takes the copy away (one step), Ctrl+V puts it down at the cursor (20).
  await pickClip(stack, screen, 0, 15);
  await page.keyboard.press('Control+x');
  before = await oneStep(stack, before, has('GUITAR', [[4, 4]]), 'the copy cut');
  await pointAt(screen, 0, 20);
  await page.keyboard.press('Control+v');
  before = await oneStep(
    stack,
    before,
    has('GUITAR', [
      [4, 4],
      [20, 4],
    ]),
    'the cut copy pasted at 20',
  );

  // Backspace deletes like Delete.
  await pickClip(stack, screen, 0, 22);
  await page.keyboard.press('Backspace');
  await oneStep(stack, before, has('GUITAR', [[4, 4]]), 'Backspace deleted it');
  await undoOnce(screen, stack, before, 'the Backspace');
  await expectQuiet(stack, screen);
});

test('Ctrl+A then Delete: every clip in one step (Esc drops it first); one Ctrl+Z', async ({
  stack,
}) => {
  const s0 = (await snap(stack)).song;
  await stack.placeTone(track(s0, 'GUITAR').id, 0, 4);
  await stack.placeTone(track(s0, 'VOCALS').id, 8, 4);
  await stack.cmd('drums.addClip', { trackId: track(s0, 'DRUMS').id, start: 16, length: 16 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  expect(before.song.tracks.map((t) => t.clips.length)).toEqual([1, 1, 1]);

  await screen.focusSong();
  await page.keyboard.press('Control+a');
  await expect(page.locator('.clip.sel')).toHaveCount(3);
  // Esc drops the selection and sends nothing; Delete then has nothing to take.
  await page.keyboard.press('Escape');
  await expect(page.locator('.clip.sel')).toHaveCount(0);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(300);
  expect((await snap(stack)).rev).toBe(before.rev);
  await page.keyboard.press('Control+a');
  await expect(page.locator('.clip.sel')).toHaveCount(3);
  await page.keyboard.press('Delete');
  await oneStep(stack, before, (s) => s.tracks.every((t) => t.clips.length === 0), 'no clip left');
  await undoOnce(screen, stack, before, 'the delete of everything');
  await expectQuiet(stack, screen);
});

test('a time selection over two tracks: Ctrl+E, Ctrl+D, Ctrl+C / Ctrl+V and Delete', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const s0 = (await snap(stack)).song;
  await stack.placeTone(track(s0, 'GUITAR').id, 0, 16, { hz: 440 });
  await stack.placeTone(track(s0, 'VOCALS').id, 0, 16, { hz: 660 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const both = (want: [number, number][]) => (s: Snap['song']) =>
    has('GUITAR', want)(s) && has('VOCALS', want)(s);
  expect(both([[0, 16]])(before.song)).toBe(true);

  // Beats 4..8 on GUITAR and VOCALS.
  await screen.drag(
    [await screen.beatX(4), await screen.laneY(0, BODY)],
    [await screen.beatX(8), await screen.laneY(1, BODY)],
  );
  await expect(page.locator('.selrect')).toHaveCount(2);

  await page.keyboard.press('Control+e');
  await oneStep(
    stack,
    before,
    both([
      [0, 4],
      [4, 4],
      [8, 8],
    ]),
    'split at 4 and 8 on both',
  );
  await undoOnce(screen, stack, before, 'the range split');

  // Ctrl+D: the 4 beats again from 8 (the copy lands at the end), and the selection follows it.
  await page.keyboard.press('Control+d');
  const dup = await oneStep(
    stack,
    before,
    (s) => ['GUITAR', 'VOCALS'].every((n) => spans(s, n).some(([a, l]) => a === 8 && l === 4)),
    'a 4-beat copy at 8 on both',
  );
  expect(dup.song.tracks[2]!.clips).toHaveLength(0);
  await undoOnce(screen, stack, before, 'the range duplicate');

  // Ctrl+C copies the time (range.copy, no step); Ctrl+V pastes both rows in one step, onto the
  // tracks they are from: the click that says when is on the lower one.
  // The copy is the core's answer: a Ctrl+V sent before it lands has nothing to paste yet (2 of 10 runs
  // pasted nothing, Ctrl+V 14 ms after Ctrl+C), so wait for the answer as a hand would.
  const copied = page.waitForEvent(
    'requestfinished',
    (r) =>
      r.url().endsWith('/api/cmd') &&
      (r.postDataJSON() as { name?: string } | null)?.name === 'range.copy',
  );
  await page.keyboard.press('Control+c');
  await copied;
  await pointAt(screen, 1, 24);
  await page.keyboard.press('Control+v');
  await oneStep(
    stack,
    before,
    both([
      [0, 16],
      [24, 4],
    ]),
    'both rows pasted at 24',
    'Paste',
  );
  await undoOnce(screen, stack, before, 'the paste onto two tracks');

  // Delete on a time selection cuts the time out (no ripple).
  await screen.drag(
    [await screen.beatX(4), await screen.laneY(0, BODY)],
    [await screen.beatX(8), await screen.laneY(1, BODY)],
  );
  await page.keyboard.press('Delete');
  await oneStep(
    stack,
    before,
    both([
      [0, 4],
      [8, 8],
    ]),
    'the time 4..8 gone on both',
  );
  await undoOnce(screen, stack, before, 'the range delete');
  await expectQuiet(stack, screen);
});

test('two clips picked on two tracks: dragged together, copied with Ctrl, and the copies sound', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const s0 = (await snap(stack)).song;
  await stack.placeTone(track(s0, 'GUITAR').id, 4, 4, { hz: 440 });
  await stack.placeTone(track(s0, 'VOCALS').id, 4, 4, { hz: 660 });
  const screen = await openWindow(stack);
  const { page } = screen;
  const before = await snap(stack);
  const both = (want: [number, number][]) => (s: Snap['song']) =>
    has('GUITAR', want)(s) && has('VOCALS', want)(s);
  const chosen = page.locator('.clip.sel');
  const pickBoth = async () => {
    await page.mouse.click(...(await clipAt(stack, screen, 0, 6, BODY)));
    await page.keyboard.down('Control');
    await page.mouse.click(...(await clipAt(stack, screen, 1, 6, BODY)));
    await page.keyboard.up('Control');
    await expect(chosen).toHaveCount(2);
  };

  // Taken hold of in the middle of one, not at its top bar.
  await pickBoth();
  const to = async (beat: number, row: number): Promise<[number, number]> => [
    await screen.beatX(beat),
    await screen.laneY(row, BODY),
  ];
  await screen.drag(await clipAt(stack, screen, 1, 6, BODY), await to(8, 1), 12);
  await oneStep(stack, before, both([[6, 4]]), 'both clips at 6', 'Move clips');
  await undoOnce(screen, stack, before, 'the move of both');

  await page.keyboard.press('Escape');
  await pickBoth();
  await page.keyboard.down('Control');
  await screen.drag(await clipAt(stack, screen, 0, 6, BODY), await to(14, 0), 12);
  await page.keyboard.up('Control');
  const copied = await oneStep(
    stack,
    before,
    both([
      [4, 4],
      [12, 4],
    ]),
    'copies of both at 12',
    'Copy clips',
  );
  const copies = ['GUITAR', 'VOCALS'].map((n) => track(copied.song, n).clips[1]!.id);
  for (const id of copies)
    await expect(page.locator(`[data-clip-id="${id}"]`)).toHaveClass(/\bsel\b/);
  await expect(chosen).toHaveCount(2);

  // The engine plays them as loud as the two they are from, with silence between.
  const x = mono(await stack.capture('copies', () => stack.playFor(4, 6)));
  const start = x.findIndex((v) => Math.abs(v) > 0.05);
  const level = (beat: number) => {
    const from = start + ((beat - 4) * 0.5 + 0.1) * SR;
    return rmsDb(x, from, from + 1.7 * SR);
  };
  expect(level(4)).toBeGreaterThan(-20);
  expect(level(8)).toBeLessThan(-60);
  expect(Math.abs(level(12) - level(4))).toBeLessThan(0.3);
  await undoOnce(screen, stack, before, 'the copies');
  await expectQuiet(stack, screen);
});

test('the Edit menu: DUPLICATE, SPLIT and DELETE on a clip; keys walk it', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const guitarId = track((await snap(stack)).song, 'GUITAR').id;
  await stack.placeTone(guitarId, 4, 8, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const menu = page.getByRole('menu', { name: 'Edit' });
  const pick = (name: string) => menu.getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });
  const before = await snap(stack);
  const body = await screen.laneY(0, BODY);

  await page.mouse.click(await screen.beatX(6), body, { button: 'right' });
  await pick('DUPLICATE').click();
  await oneStep(
    stack,
    before,
    has('GUITAR', [
      [4, 8],
      [12, 8],
    ]),
    'a copy right after',
    'Duplicate',
  );
  await undoOnce(screen, stack, before, 'the menu duplicate');

  // SPLIT cuts where the right-click was (the cursor follows the pointer, on the grid).
  await page.mouse.click(...(await clipAt(stack, screen, 0, 7, BODY)), { button: 'right' });
  await pick('SPLIT').click();
  await oneStep(
    stack,
    before,
    has('GUITAR', [
      [4, 3],
      [7, 5],
    ]),
    'split at 7',
  );
  await undoOnce(screen, stack, before, 'the menu split');

  // DELETE by the keys alone: End goes to the last row, Enter runs it.
  await page.mouse.click(...(await clipAt(stack, screen, 0, 6, BODY)), { button: 'right' });
  await expect(menu).toBeVisible();
  await expect(pick('COPY')).toBeFocused();
  await page.keyboard.press('End');
  await expect(pick('DELETE')).toBeFocused();
  await page.keyboard.press('Enter');
  await oneStep(stack, before, has('GUITAR', []), 'the clip deleted');
  await expect(menu).toHaveCount(0);
  await undoOnce(screen, stack, before, 'the menu delete');

  // Esc closes the menu and sends nothing.
  const quiet = await snap(stack);
  await page.mouse.click(...(await clipAt(stack, screen, 0, 6, BODY)), { button: 'right' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect((await snap(stack)).rev).toBe(quiet.rev);
  await expectQuiet(stack, screen);
});

test('drag a clip by its top bar onto another track; one Ctrl+Z puts it back', async ({
  stack,
}) => {
  const guitarId = track((await snap(stack)).song, 'GUITAR').id;
  await stack.placeTone(guitarId, 4, 4);
  const screen = await openWindow(stack);
  const before = await snap(stack);
  expect(spans(before.song, 'VOCALS')).toEqual([]);
  await screen.drag(
    [await screen.beatX(6), await screen.laneY(0, BAR)],
    [await screen.beatX(8), await screen.laneY(1, BAR)],
    12,
  );
  await oneStep(
    stack,
    before,
    (s) => spans(s, 'GUITAR').length === 0 && sameSpans(spans(s, 'VOCALS'), [[6, 4]]),
    'the clip on VOCALS at 6',
  );
  // An audio clip never lands on the drum track: dragged there, it stays on its own track.
  const onVocals = await snap(stack);
  await screen.drag(
    await clipAt(stack, screen, 1, 8, BAR),
    [await screen.beatX(8), await screen.laneY(2, BAR)],
    12,
  );
  await screen.page.waitForTimeout(500);
  const still = await snap(stack);
  expect(spans(still.song, 'DRUMS')).toEqual([]);
  expect(spans(still.song, 'VOCALS')).toEqual(spans(onVocals.song, 'VOCALS'));
  await undoOnce(screen, stack, before, 'the move to VOCALS');
  await expectQuiet(stack, screen);
});
