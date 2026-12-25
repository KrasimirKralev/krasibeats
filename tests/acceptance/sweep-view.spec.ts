// Sweep, the grid, snapping and the view: Ctrl+1 / Ctrl+2 / Ctrl+4, Ctrl+E with nothing
// selected, the zoom keys and the wheel, on the real window with the real core.
import { BAR, BODY, expect, openWindow, test, type Screen } from './fixture.ts';
import { clipAt, expectQuiet, near, oneStep, snap, spans, track, undoOnce } from './sweep-kit.ts';

/** The clip on GUITAR as drawn: its left edge and width in pixels. */
async function drawn(screen: Screen) {
  const box = await screen.page.locator('.clip').first().boundingBox();
  if (!box) throw new Error('no clip drawn');
  return box;
}

test('Ctrl+2 / Ctrl+1 grid for the arrows; Ctrl+E splits the chosen track; Ctrl+4 snap', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitarId = track((await snap(stack)).song, 'GUITAR').id;
  await stack.placeTone(guitarId, 4, 4);
  const screen = await openWindow(stack);
  const page = screen.page;
  const grid = page.getByText(/^GRID /);
  const pos = page.locator('.t-pos b');
  const before = await snap(stack);
  await expect(grid).toHaveText('GRID 1/16 · SNAP ON');

  // An empty spot on GUITAR at beat 1: the cursor and the track, no clip selected.
  await page.mouse.click(await screen.beatX(1), await screen.laneY(0, BODY));
  await expect(pos).toHaveText(/^1\.2\./);
  await page.keyboard.press('Control+2');
  await page.keyboard.press('Control+2');
  await expect(grid).toHaveText('GRID 1/4 · SNAP ON');
  // Five quarter-note steps: beat 6, bar 2 beat 3.
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(pos).toHaveText(/^2\.3\./);
  await expect(page.locator('.clip.sel')).toHaveCount(0);
  await page.keyboard.press('Control+e');
  await oneStep(
    stack,
    before,
    (s) =>
      JSON.stringify(spans(s, 'GUITAR')) ===
      JSON.stringify([
        [4, 2],
        [6, 2],
      ]),
    'GUITAR split at beat 6',
    'Split',
  );
  await undoOnce(screen, stack, before, 'the split');

  // Finer to the end: 1/32, and one more Ctrl+1 stays there.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+1');
  await expect(grid).toHaveText('GRID 1/32 · SNAP ON');
  // Snapping off: a 7 px drag (0.35 beat at 20 px a beat) lands off the grid.
  await page.keyboard.press('Control+4');
  await expect(grid).toHaveText('GRID 1/32 · SNAP OFF');
  const y = await screen.laneY(0, BAR);
  const x = await screen.beatX(5);
  // Right after an undo the window may still draw the split halves (or the moved clip).
  await clipAt(stack, screen, 0, 5, BAR);
  await screen.drag([x, y], [x + 7, y], 7);
  const off = await oneStep(
    stack,
    before,
    (s) => track(s, 'GUITAR').clips[0]!.start !== 4,
    'the clip moved',
    'Move clip',
  );
  const start = track(off.song, 'GUITAR').clips[0]!.start;
  expect(Math.abs(start - 4.35)).toBeLessThan(0.06);
  expect(near(start * 32, Math.round(start * 32), 0.05)).toBe(false);
  await undoOnce(screen, stack, before, 'the free move');

  // Snapping on again: the same drag lands on the 1/32 grid, 4.375.
  await page.keyboard.press('Control+4');
  await expect(grid).toHaveText('GRID 1/32 · SNAP ON');
  await clipAt(stack, screen, 0, 5, BAR);
  await screen.drag([x, y], [x + 7, y], 7);
  await oneStep(
    stack,
    before,
    (s) => track(s, 'GUITAR').clips[0]!.start === 4.375,
    'the clip on 4.375',
    'Move clip',
  );
  await expectQuiet(stack, screen);
});

test('= - Z W, Ctrl+wheel and Shift+wheel change the view only, never the song', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitarId = track((await snap(stack)).song, 'GUITAR').id;
  await stack.placeTone(guitarId, 4, 4);
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const lanes = await screen.lanes();
  const width = async () => (await drawn(screen)).width;
  /** Waits until the clip is drawn `px` wide, give or take 3 %. */
  const widthIs = (px: number) =>
    expect.poll(async () => Math.abs((await width()) / px - 1)).toBeLessThan(0.03);

  // 4 beats at 20 px a beat.
  await widthIs(80);
  await screen.focusSong();
  await page.keyboard.press('Equal');
  await widthIs(120);
  await page.keyboard.press('Minus');
  await widthIs(80);
  await page.keyboard.press('NumpadAdd');
  await widthIs(120);
  await page.keyboard.press('NumpadSubtract');
  await widthIs(80);

  // Z with the clip selected: it fills the lanes (a 3 % margin each side).
  await page.mouse.click(await screen.beatX(6), await screen.laneY(0, BAR));
  await expect(page.locator('.clip.sel')).toHaveCount(1);
  await page.keyboard.press('z');
  await widthIs(lanes.width / 1.06);
  // W: the whole song, 8 bars (32 beats) with a 1 % margin each side.
  await page.keyboard.press('w');
  await widthIs((lanes.width * 4) / 32.64);
  const fitted = await width();

  // Ctrl+wheel up zooms in at the pointer (the clip's middle stays under it); Shift+wheel moves
  // the view sideways by the wheel's pixels, same zoom.
  const fit = await drawn(screen);
  const middle = fit.x + fit.width / 2;
  await page.mouse.move(middle, await screen.laneY(1));
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await expect.poll(width).toBeGreaterThan(fitted * 1.5);
  const zoomed = await drawn(screen);
  expect(Math.abs(zoomed.x + zoomed.width / 2 - middle)).toBeLessThan(3);
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 60);
  await page.keyboard.up('Shift');
  await expect.poll(async () => Math.round(zoomed.x - (await drawn(screen)).x)).toBe(60);
  expect(Math.abs((await width()) - zoomed.width)).toBeLessThan(1);

  const after = await snap(stack);
  expect(after.rev).toBe(before.rev);
  expect(after.undo).toEqual(before.undo);
  await expectQuiet(stack, screen);
});
