// The sweep kit checks itself: each of its assertions fails when what it guards goes wrong, so a
// green sweep-*.spec.ts means the gesture did its one step, not that the check looked away.
import { expect, openWindow, test } from './fixture.ts';
import { expectQuiet, oneStep, sessionOnly, snap, track, undoOnce } from './sweep-kit.ts';

test('the sweep kit fails on two steps, on a step for a session change, on a refusal', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const before = await snap(stack);
  expect(before.undo).toEqual([]);
  const id = track(before.song, 'GUITAR').id;

  // A refusal shows as a toast (Ctrl+Z with nothing to undo), and the quiet check sees it.
  await screen.focusSong();
  await screen.page.keyboard.press('Control+z');
  await expect(screen.page.locator('.toast')).toContainText('Nothing to undo');
  await expect(expectQuiet(stack, screen)).rejects.toThrow(/window console/);
  await expect(expectQuiet(stack, screen, [/status of 400/, /undo failed/])).rejects.toThrow(
    /toasts nobody asked for/,
  );
  await expect(
    expectQuiet(stack, screen, [/status of 400/, /Nothing to undo/]),
  ).resolves.toBeUndefined();

  // Two undo steps where one was promised.
  await stack.cmd('track.rename', { trackId: id, name: 'ONE' });
  await stack.cmd('track.rename', { trackId: id, name: 'TWO' });
  await expect(
    oneStep(stack, before, (s) => s.tracks[0]!.name === 'TWO', 'two renames'),
  ).rejects.toThrow(/undo steps for two renames/);
  // One Ctrl+Z cannot take two steps back.
  await expect(undoOnce(screen, stack, before, 'two renames')).rejects.toThrow(/timed out/);

  // An undoable edit where only a session change was promised.
  const now = await snap(stack);
  await stack.cmd('track.setColor', { trackId: id, color: 'blue' });
  await expect(
    sessionOnly(stack, now, (s) => track(s, 'ONE').color === 'blue', 'a colour'),
  ).rejects.toThrow(/no undo step for a colour/);
});
