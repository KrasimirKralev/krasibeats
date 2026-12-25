// What a hand does on the window, shared by the specs: record a take with F9 and stop with Space.
import type { Stack } from './stack.ts';
import type { Screen } from './fixture.ts';

export interface RecordOptions {
  /** Lane row to click for the cursor. */
  row: number;
  from: number;
  /** Beats to record after the count-in. */
  beats: number;
  /** The IN 1 sine before and after the count-in ends (Hz). */
  hz: number;
  hzAfterCountIn?: number;
}

/** Click the lane at `from`, F9, (count-in), record `beats`, Space. Resolves once it landed. */
export async function recordWithKeys(stack: Stack, screen: Screen, o: RecordOptions) {
  const page = screen.page;
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: o.hz, amp: 0.5 });
  await page.mouse.click(await screen.beatX(o.from), await screen.laneY(o.row));
  const since = stack.mark();
  await page.keyboard.press('F9');
  const sawCountIn = await stack
    .waitEvent('transport', (t) => t.countIn, { since, timeoutMs: 3000 })
    .then(() => true)
    .catch(() => false);
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, { since });
  if (o.hzAfterCountIn) {
    await stack.virtual('virtual.input', {
      channel: 1,
      kind: 'sine',
      hz: o.hzAfterCountIn,
      amp: 0.5,
    });
  }
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= o.from + o.beats, {
    since,
    timeoutMs: 30_000,
  });
  const stopAt = stack.mark();
  await page.keyboard.press('Space');
  const recorded = await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  await stack.waitEvent('transport', (t) => !t.recording && !t.countIn, { since: stopAt });
  return { sawCountIn, recorded, since };
}
