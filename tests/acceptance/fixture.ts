// The acceptance fixtures: a fresh stack per test (engine + core in a throwaway dir), the real
// window on demand, and the screen geometry with a pinned view so beats map to pixels.
import { test as base, expect, type Page } from '@playwright/test';
import { Stack } from './stack.ts';

export { expect };

/** Every test starts on a pinned view: beat 0 at the left edge of the lanes, 20 px per beat. */
export const PLACE = { start: 0, pxPerBeat: 20, cursor: 0 };
export const LANE_H = 85;
/** Inside a clip: its top bar (move) and its body (select, cursor, time selection). */
export const BAR = 20;
export const BODY = 50;

export const test = base.extend<{ stack: Stack; engineArgs: string[] }>({
  /** Extra engine flags for the stack, per describe block: `test.use({ engineArgs })`. */
  engineArgs: [[], { option: true }],
  stack: async ({ engineArgs }, use, testInfo) => {
    const stack = await Stack.create({ engineArgs });
    let failed = true;
    try {
      await stack.start();
      await use(stack);
      failed = testInfo.status !== testInfo.expectedStatus;
    } finally {
      if (stack.consoleLines.length) {
        await testInfo.attach('window console', { body: stack.consoleLines.join('\n') });
      }
      // A failed run keeps its folder (logs, song) for a look; a passing one leaves nothing.
      if (failed) console.log(`[acceptance] kept ${stack.root} for ${testInfo.title}`);
      await stack.close({ keep: failed });
    }
  },
});

/** Opens the window on the current song with the pinned view (written, then reloaded). */
export async function openWindow(stack: Stack, place = PLACE): Promise<Screen> {
  const page = await stack.launchWindow();
  const screen = new Screen(page, place);
  await screen.pin((await stack.song()).song.id);
  return screen;
}

export class Screen {
  page: Page;
  place: typeof PLACE;

  constructor(page: Page, place: typeof PLACE) {
    this.page = page;
    this.place = place;
  }

  /** Shows the song with the pinned view: written to localStorage by song id, then reloaded. */
  async pin(id: string): Promise<void> {
    await this.page.evaluate(
      ([songId, place]) => localStorage.setItem(`kb.view.${songId}`, JSON.stringify(place)),
      [id, this.place] as const,
    );
    await this.page.reload();
    await this.page.waitForSelector('.arr');
  }

  async lanes(): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await this.page.locator('.lanes').boundingBox();
    if (!box) throw new Error('no lanes');
    return box;
  }

  async beatX(beat: number): Promise<number> {
    return (await this.lanes()).x + (beat - this.place.start) * this.place.pxPerBeat;
  }

  async laneY(row: number, offset = 42): Promise<number> {
    return (await this.lanes()).y + row * LANE_H + offset;
  }

  /** A real mouse drag in steps. */
  async drag(from: [number, number], to: [number, number], steps = 10): Promise<void> {
    const m = this.page.mouse;
    await m.move(from[0], from[1]);
    await m.down();
    for (let i = 1; i <= steps; i++) {
      await m.move(
        from[0] + ((to[0] - from[0]) * i) / steps,
        from[1] + ((to[1] - from[1]) * i) / steps,
      );
    }
    await m.up();
  }

  /** Clicks an empty spot outside every control so keys go to the song, not a button. */
  async focusSong(): Promise<void> {
    await this.page.locator('body').click({ position: { x: 3, y: 3 } });
  }
}
