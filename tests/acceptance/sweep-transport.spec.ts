// Sweep, transport and tempo: PLAY / STOP / Home by pointer and key, the tempo box three ways,
// and the ↶ ↷ buttons, on the real window with the real core and engine.
import { expect, openWindow, test } from './fixture.ts';
import { expectQuiet, oneStep, snap, track, undoOnce } from './sweep-kit.ts';
import { until } from './stack.ts';

test('PLAY plays from the cursor (arrows move it); ⏮ while playing goes to bar 1; STOP', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  // A clip out of the way: on a song without one, the card that says how to begin lies on the lanes.
  await stack.placeTone(track((await snap(stack)).song, 'GUITAR').id, 28, 4, { hz: 440 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const pos = page.locator('.t-pos b');

  // Beat 8 by pointer, then four Right presses on the 1/16 grid: beat 9 (bar 3, beat 2).
  await page.mouse.click(await screen.beatX(8), await screen.laneY(0));
  await expect(pos).toHaveText(/^3\.1\./);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await expect(pos).toHaveText(/^3\.2\./);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');

  let since = stack.mark();
  await page.getByRole('button', { name: 'Play (Space)' }).click();
  const first = await stack.waitEvent('transport', (t) => t.playing, { since });
  expect(first.beat).toBeGreaterThanOrEqual(9 - 0.01);
  expect(first.beat).toBeLessThan(10);
  await stack.waitEvent('transport', (t) => t.playing && t.beat > 10, { since });

  // ⏮ while it plays: the engine is told to go to beat 0 and plays on from there.
  since = stack.mark();
  await page.getByRole('button', { name: 'Go to bar 1 (Home)' }).click();
  await stack.waitEvent('transport', (t) => t.playing && t.beat < 1, { since });

  since = stack.mark();
  await page.getByRole('button', { name: 'Stop (Space)' }).click();
  await stack.waitEvent('transport', (t) => !t.playing, { since });
  await expect(page.getByRole('button', { name: 'Play (Space)' })).toBeVisible();

  // The Home key while stopped: the cursor goes to bar 1.
  await page.mouse.click(await screen.beatX(20), await screen.laneY(1));
  await expect(pos).toHaveText(/^6\.1\./);
  await page.keyboard.press('Home');
  await expect(pos).toHaveText(/^1\.1\./);

  // Nothing of this is an edit.
  const after = await snap(stack);
  expect(after.undo).toEqual(before.undo);
  expect(after.rev).toBe(before.rev);
  await expectQuiet(stack, screen);
});

test('the tempo box: drag up, click and type, arrow keys; one undo step each', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const box = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  const tempo = async () => (await snap(stack)).song.tempo;
  const start = await snap(stack);
  expect(start.song.tempo).toBe(120);

  // Up 40 px: 4 px per BPM, +10.
  const b = (await box.boundingBox())!;
  await screen.drag(
    [b.x + b.width / 2, b.y + b.height / 2],
    [b.x + b.width / 2, b.y - 40 + b.height / 2],
    10,
  );
  let now = await oneStep(stack, start, (s) => s.tempo === 130, '130 BPM', 'Change tempo');

  // A click without a move opens the field; a typed 95,5 (comma) is 95.5.
  await box.click();
  const field = page.getByRole('textbox', { name: 'Tempo' });
  await field.fill('95,5');
  await field.press('Enter');
  now = await oneStep(stack, now, (s) => s.tempo === 95.5, '95.5 BPM', 'Change tempo');
  await expect(box).toHaveAttribute('aria-valuenow', '95.5');

  // Three presses of Up are +3 BPM, however fast they come.
  await box.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect.poll(tempo, { timeout: 4000 }).toBe(98.5);
  await page.waitForTimeout(500);
  expect(await tempo()).toBe(98.5);

  await undoOnce(screen, stack, now, 'the arrow keys');
  await expectQuiet(stack, screen);
});

test('the ↶ and ↷ buttons undo and redo, and say which step; Ctrl+Y redoes too', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const undoBtn = page.locator('.histbtn.undo');
  const redoBtn = page.locator('.histbtn.redo');
  await expect(undoBtn).toBeDisabled();
  const id = track((await snap(stack)).song, 'GUITAR').id;
  await stack.cmd('track.rename', { trackId: id, name: 'RIFF' });
  await expect(undoBtn).toHaveAccessibleName('Undo Rename track (Ctrl+Z)');

  await undoBtn.click();
  await until(async () => (await snap(stack)).song.tracks[0]!.name === 'GUITAR', 'undone by ↶');
  await expect(page.locator('.notice')).toContainText('Undone: Rename track');
  await expect(redoBtn).toHaveAccessibleName('Redo Rename track (Ctrl+Y)');
  await redoBtn.click();
  await until(async () => (await snap(stack)).song.tracks[0]!.name === 'RIFF', 'redone by ↷');
  await expect(page.locator('.notice')).toContainText('Redone: Rename track');

  await screen.focusSong();
  await page.keyboard.press('Control+z');
  await until(async () => (await snap(stack)).song.tracks[0]!.name === 'GUITAR', 'Ctrl+Z');
  await page.keyboard.press('Control+y');
  await until(async () => (await snap(stack)).song.tracks[0]!.name === 'RIFF', 'Ctrl+Y');
  await expectQuiet(stack, screen);
});

test('Esc cancels the time signature editor and a ruler drag: nothing is sent', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);

  await page.getByRole('button', { name: /^Time signature 4\/4/ }).click();
  await page.getByRole('spinbutton', { name: 'Beats per bar' }).fill('7');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Time signature' })).toHaveCount(0);

  const ruler = (await page.locator('.ruler').boundingBox())!;
  const y = ruler.y + ruler.height / 2;
  await page.mouse.move(await screen.beatX(8), y);
  await page.mouse.down();
  await page.mouse.move(await screen.beatX(12), y, { steps: 5 });
  await page.mouse.move(await screen.beatX(16), y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(300);

  const after = await snap(stack);
  expect(after.rev).toBe(before.rev);
  expect(after.song.timeSig).toEqual([4, 4]);
  expect(after.song.session.loop).toEqual(before.song.session.loop);
  await expectQuiet(stack, screen);
});
