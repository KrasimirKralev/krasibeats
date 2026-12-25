// Sweep, recording and takes: the buttons used to record, by pointer and key, on the real window
// with the real core and engine. Each step is checked on the core (song.get, history).
import { expect, openWindow, test } from './fixture.ts';
import {
  expectQuiet,
  oneStep,
  sessionOf,
  sessionOnly,
  snap,
  track,
  undoOnce,
} from './sweep-kit.ts';
import { sleep } from './stack.ts';

test('Click, Count, strip arm, then REC starts a take and REC stops it; one Ctrl+Z', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  let before = await snap(stack);
  expect(before.song.session.click).toBe(true);
  expect(before.song.session.countInBars).toBe(1);
  expect(sessionOf(before.song, 'GUITAR').armed).toBe(false);

  // Click: one press turns the metronome off (a session change: never an undo step).
  const click = page.getByRole('button', { name: 'Click', exact: true });
  await expect(click).toHaveAttribute('aria-pressed', 'true');
  await click.click();
  before = await sessionOnly(stack, before, (s) => !s.session.click, 'click off');
  await expect(click).toHaveAttribute('aria-pressed', 'false');

  // Count: 1 → 2 → 0 bars.
  await page.getByRole('button', { name: /^Count-in: 1 bars/ }).click();
  before = await sessionOnly(stack, before, (s) => s.session.countInBars === 2, 'count-in 2');
  await page.getByRole('button', { name: /^Count-in: 2 bars/ }).click();
  before = await sessionOnly(stack, before, (s) => s.session.countInBars === 0, 'count-in 0');
  await expect(page.getByRole('button', { name: /^Count-in: 0 bars/ })).toBeVisible();

  // Arm GUITAR on its mixer strip (not the header).
  const strip = page.getByRole('group', { name: 'GUITAR channel' });
  await strip.getByRole('button', { name: 'Arm GUITAR', exact: true }).click();
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'GUITAR').armed, 'GUITAR armed');
  await expect(page.getByRole('button', { name: 'Arm GUITAR for recording' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // REC by pointer from beat 4, and REC again to stop.
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  await page.mouse.click(await screen.beatX(4), await screen.laneY(0));
  const since = stack.mark();
  await page.getByRole('button', { name: 'Record (F9)' }).click();
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, { since });
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 8, {
    since,
    timeoutMs: 15_000,
  });
  await page.getByRole('button', { name: 'Stop recording (F9)' }).click();
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 20_000 });
  const guitarId = track(before.song, 'GUITAR').id;
  const after = await oneStep(
    stack,
    before,
    (s) => track(s, 'GUITAR').clips.length === 1,
    'a take on GUITAR',
  );
  const clip = track(after.song, 'GUITAR').clips[0]!;
  expect(clip.start).toBeCloseTo(4, 6);
  expect(clip.length).toBeGreaterThanOrEqual(4);
  expect(after.song.tracks.every((t) => t.id === guitarId || t.clips.length === 0)).toBe(true);
  await expect(page.getByRole('button', { name: 'Record (F9)' })).toBeVisible();

  await undoOnce(screen, stack, before, 'the take');
  await expectQuiet(stack, screen);
});

test('F9 starts and F9 stops; MON and the input list on a header; the take lands there', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  await stack.cmd('countIn.set', { bars: 0 });
  const screen = await openWindow(stack);
  const page = screen.page;
  let before = await snap(stack);
  expect(sessionOf(before.song, 'VOCALS').input).toBe('in2');

  // MON on and off from the VOCALS header.
  const mon = page.getByRole('button', { name: 'Monitor VOCALS' });
  await mon.click();
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'VOCALS').monitor, 'monitor on');
  await expect(mon).toHaveAttribute('aria-pressed', 'true');
  await mon.click();
  before = await sessionOnly(stack, before, (s) => !sessionOf(s, 'VOCALS').monitor, 'monitor off');

  // A letter on the closed input list is not a choice (N took the input away)…
  const input = page.getByRole('combobox', { name: 'VOCALS input' });
  await input.focus();
  await page.keyboard.press('n');
  await sleep(300);
  expect(sessionOf((await snap(stack)).song, 'VOCALS').input).toBe('in2');
  // …an entry of the open one is: NO INPUT, then IN 1.
  await input.selectOption({ label: 'NO INPUT' });
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'VOCALS').input === 'none', 'none');
  await input.selectOption({ label: 'IN 1 · GUITAR' });
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'VOCALS').input === 'in1', 'IN 1');
  // The list hands the keys back: Space is play/stop again, not "open the list".
  await expect(input).not.toBeFocused();

  await page.getByRole('button', { name: 'Arm VOCALS for recording' }).click();
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'VOCALS').armed, 'VOCALS armed');
  // REC names what it will record before the take.
  await expect(page.locator('.t-rec')).toContainText('VOCALS');

  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  await page.mouse.click(await screen.beatX(8), await screen.laneY(1));
  const since = stack.mark();
  await page.keyboard.press('F9');
  await stack.waitEvent('transport', (t) => t.recording, { since });
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 12, {
    since,
    timeoutMs: 15_000,
  });
  await page.keyboard.press('F9');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 20_000 });
  const after = await oneStep(
    stack,
    before,
    (s) => track(s, 'VOCALS').clips.length === 1,
    'a take on VOCALS',
  );
  expect(track(after.song, 'VOCALS').clips[0]!.start).toBeCloseTo(8, 6);
  expect(track(after.song, 'GUITAR').clips).toHaveLength(0);
  await undoOnce(screen, stack, before, 'the VOCALS take');
  await expectQuiet(stack, screen);
});

test('an input that goes over lights CLIP; a click clears it and tells the core nothing', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  // A sine at 0.99 of full scale on IN 2: a true peak of -0.09 dBFS, over the -0.5 dB line.
  await stack.virtual('virtual.input', { channel: 2, kind: 'sine', hz: 440, amp: 0.99 });
  const light = page.getByRole('button', { name: /^IN 2 clipped/ });
  await expect(light).toBeVisible();
  await expect(page.getByRole('button', { name: /^IN 1 clipped/ })).toHaveCount(0);
  await stack.virtual('virtual.input', { channel: 2, kind: 'silence' });
  await light.click();
  await expect(light).toHaveCount(0);
  const after = await snap(stack);
  expect(after.rev).toBe(before.rev);
  expect(after.undo).toEqual(before.undo);
  await expectQuiet(stack, screen);
});
