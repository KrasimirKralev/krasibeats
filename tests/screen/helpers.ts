// Shared setup for the screen specs: a fresh mock core per test and the page opened on it.
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import type { AudioClip } from '../../core/src/model/types.ts';
import { startMockCore, type MockCore, type MockOptions } from './mock-core.ts';

/** The design's view: bars 17-36 across the lanes (1240 px at 1600 wide), cursor at bar 25. */
export const B1_PLACE = { start: 64, pxPerBeat: 15.5, cursor: 96 };

export interface OpenOptions {
  place?: { start: number; pxPerBeat: number; cursor: number } | null;
  style?: 'cream' | 'night';
  /** A song without a single clip: no clip to wait for. */
  empty?: boolean;
}

export async function openApp(page: Page, core: MockCore, opts: OpenOptions = {}): Promise<void> {
  const place = opts.place === undefined ? B1_PLACE : opts.place;
  await page.addInitScript(
    ({ songId, place, style }) => {
      if (sessionStorage.getItem('kb-seeded')) return;
      sessionStorage.setItem('kb-seeded', '1');
      localStorage.clear();
      if (place) localStorage.setItem(`kb.view.${songId}`, JSON.stringify(place));
      if (style) localStorage.setItem('kb.style', style);
    },
    { songId: core.song.id, place, style: opts.style ?? 'cream' },
  );
  await page.goto(`${core.url}/#t=${core.token}`);
  await expect(page.locator('.arr')).toBeVisible();
  if (!opts.empty) await expect(page.locator('.clip').first()).toBeVisible();
}

export const test = base.extend<{ core: MockCore; coreOptions: MockOptions }>({
  coreOptions: [{}, { option: true }],
  core: async ({ coreOptions }, use) => {
    const core = await startMockCore(coreOptions);
    await use(core);
    await core.close();
  },
});

export { expect };

/** What an agent, a script or another window does meanwhile. */
export async function meanwhile(core: MockCore, name: string, args: object): Promise<void> {
  const res = await fetch(`${core.url}/api/cmd`, {
    method: 'POST',
    headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, args }),
  });
  expect(res.ok).toBe(true);
}

/** The song as the core sends it once take 4 has landed on VOCALS (a new clip from `at`). */
export function landTake(core: MockCore, at: number, length: number): void {
  const song = structuredClone(core.song);
  const clip: AudioClip = {
    id: 'clip-take4',
    kind: 'audio',
    name: 'VOCALS take 4',
    start: at,
    length,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: 'k4', file: 'audio/vocals-take-4-20261220-185500.wav', offset: 2.25 }],
    activeTake: 0,
  };
  song.tracks.find((t) => t.id === 't99')!.clips.push(clip);
  core.song = song;
  core.rev += 1;
  core.emit('song', {
    rev: core.rev,
    song,
    songDir: '/home/test/Music/KrasiBeats/Guitar-Test',
    canUndo: true,
    canRedo: false,
    undoLabel: 'Record take 4',
  });
}

/**
 * Stops the page's own time (its timers and frames): what the test does until the returned
 * function lets it run again happens at one moment, however slow the machine is. For the 350 ms a
 * key burst waits before its command. The test calls `page.clock.install()` before `openApp`.
 */
export async function holdTime(page: Page): Promise<() => Promise<void>> {
  // `pauseAt` only takes a moment still to come. On a busy machine 50 ms are over before the call
  // arrives, and it throws "Cannot fast-forward to the past"; but it stops the clock first, so the
  // second call reads a time that stands still and cannot come too late.
  const stop = async () => page.clock.pauseAt(await page.evaluate(() => Date.now() + 50));
  await stop().catch(stop);
  return () => page.clock.resume();
}

/** Screen x of a song beat with the design's view, relative to the page. */
export async function beatX(page: Page, beat: number, place = B1_PLACE): Promise<number> {
  const box = await page.locator('.lanes').boundingBox();
  if (!box) throw new Error('no lanes');
  return box.x + (beat - place.start) * place.pxPerBeat;
}

/** Screen y of the middle of a track's lane (row from the top). */
export async function laneY(page: Page, row: number, offset = 42): Promise<number> {
  const box = await page.locator('.lanes').boundingBox();
  if (!box) throw new Error('no lanes');
  return box.y + row * 85 + offset;
}

/** A real mouse drag in several steps. */
export async function drag(
  page: Page,
  from: [number, number],
  to: [number, number],
  steps = 8,
): Promise<void> {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    );
  }
  await page.mouse.up();
}

/**
 * Whether the last `ch` in a label is drawn whole: inside every box above it that clips (up to the
 * page), and, with `hit`, not covered by anything else at its middle.
 */
export async function charShows(
  page: Page,
  root: string,
  ch: string,
  opts: { hit?: boolean } = {},
): Promise<boolean | string> {
  return page.evaluate(
    ({ root, ch, hit }) => {
      const box = document.querySelector(root);
      if (!box) return `no ${root}`;
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let last: Node | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.textContent?.includes(ch)) last = n;
      }
      if (!last?.parentElement) return `no "${ch}" in ${root}`;
      const at = last.textContent!.lastIndexOf(ch);
      const range = document.createRange();
      range.setStart(last, at);
      range.setEnd(last, at + ch.length);
      const c = range.getBoundingClientRect();
      for (let el: Element | null = last.parentElement; el; el = el.parentElement) {
        const cs = getComputedStyle(el);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const b = el.getBoundingClientRect();
        const l = b.left + parseFloat(cs.borderLeftWidth);
        const r = b.right - parseFloat(cs.borderRightWidth);
        if (c.left < l - 0.5 || c.right > r + 0.5) return false;
      }
      if (!hit) return true;
      const top = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      return top !== null && box.contains(top);
    },
    { root, ch, hit: opts.hit ?? false },
  );
}

/**
 * Where a text wraps in the middle of a word: each line break with a letter or digit on both
 * sides, as "s|ong". Empty when every line ends at a space, a slash or a hyphen.
 */
export async function midWordBreaks(locator: Locator): Promise<string[]> {
  return locator.evaluate((el) => {
    const chars: { ch: string; top: number }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? '';
      for (let i = 0; i < text.length; i++) {
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const rect = range.getClientRects()[0];
        if (rect) chars.push({ ch: text[i]!, top: rect.top });
      }
    }
    const word = /[\p{L}\p{N}]/u;
    const breaks: string[] = [];
    for (let i = 1; i < chars.length; i++) {
      const [a, b] = [chars[i - 1]!, chars[i]!];
      if (b.top > a.top + 2 && word.test(a.ch) && word.test(b.ch)) breaks.push(`${a.ch}|${b.ch}`);
    }
    return breaks;
  });
}

/** The room between the last `a` and the last `b` glyphs of a label (a space is about 3 px). */
export async function gapBetween(page: Page, root: string, a: string, b: string): Promise<number> {
  return page.evaluate(
    ({ root, a, b }) => {
      const rectOf = (ch: string): DOMRect | null => {
        const box = document.querySelector(root);
        if (!box) return null;
        let found: DOMRect | null = null;
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.textContent?.lastIndexOf(ch) ?? -1;
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(n, at);
          range.setEnd(n, at + ch.length);
          found = range.getBoundingClientRect();
        }
        return found;
      };
      const [ra, rb] = [rectOf(a), rectOf(b)];
      return ra && rb ? rb.left - ra.right : Number.NaN;
    },
    { root, a, b },
  );
}
