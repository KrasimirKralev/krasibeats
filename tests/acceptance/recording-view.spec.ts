// What the window shows while a take runs, count-in included, on the real stack. A sampler
// in the window records every animation frame (readout, play line, view, the recording track's
// header, its take block and its clips); the checks run on those frames afterwards, so nothing
// races the count-in.
import type { Page } from '@playwright/test';
import { expect, openWindow, test } from './fixture.ts';
import { sleep, type Stack } from './stack.ts';

interface Frame {
  t: number;
  big: string;
  lbl: string;
  counting: boolean;
  plx: number | null;
  plv: string;
  /** The first bar number on the ruler and its left: moves when the view scrolls. */
  bar0: string;
  /** Attribute writes on the grid canvas so far: one render of the timeline writes it twice. */
  mut: number;
  hd: string;
  badge: string | null;
  block: { phase: string; left: number; width: number } | null;
  clips: number;
}

/**
 * How long the marks (header, badge, block) may come after the first count. The readout is written
 * straight to the page, the marks with the next render: a frame or two later on a slow computer.
 */
const MARKS_MS = 120;

/** The frames of a count once its marks must stand. */
function marked(counting: Frame[]): Frame[] {
  return counting.filter((f) => f.t - counting[0]!.t >= MARKS_MS);
}

async function startSampler(page: Page, row: number): Promise<void> {
  await page.evaluate((r) => {
    const w = window as unknown as { __kbf: unknown[]; __kbOn: boolean; __kbMut: number };
    w.__kbf = [];
    w.__kbMut = 0;
    const grid = document.querySelector('.gridcv');
    if (grid) {
      new MutationObserver((recs) => (w.__kbMut += recs.length)).observe(grid, {
        attributes: true,
      });
    }
    const tx = (el: HTMLElement | null) => {
      const m = /translateX\(([-\d.e]+)px\)/.exec(el?.style.transform ?? '');
      return m ? Number(m[1]) : null;
    };
    const tick = () => {
      if (!w.__kbOn) return;
      const pos = document.querySelector<HTMLElement>('.t-pos');
      const pl = document.querySelector<HTMLElement>('.playline');
      const bn = document.querySelector<HTMLElement>('.ruler .bnum');
      const hd = document.querySelectorAll<HTMLElement>('.hd')[r];
      const lane = document.querySelectorAll<HTMLElement>('.lanes .lane')[r];
      const block = lane?.querySelector<HTMLElement>('.takeblock') ?? null;
      const shown = block && getComputedStyle(block).visibility !== 'hidden';
      w.__kbf.push({
        t: Date.now(),
        big: pos?.querySelector('b')?.textContent ?? '',
        lbl: pos?.querySelector('.lbl')?.textContent ?? '',
        counting: pos?.classList.contains('counting') ?? false,
        plx: tx(pl),
        plv: pl?.style.visibility ?? '',
        bar0: bn ? `${bn.textContent}@${parseFloat(bn.style.left)}` : '',
        mut: w.__kbMut,
        hd: hd?.className ?? '',
        badge: hd?.querySelector('.recbadge')?.textContent ?? null,
        block:
          block && shown
            ? {
                phase: block.dataset.phase ?? '',
                left: parseFloat(block.style.left),
                width: parseFloat(block.style.width),
              }
            : null,
        clips: lane?.querySelectorAll('.clip').length ?? 0,
      });
      requestAnimationFrame(tick);
    };
    w.__kbOn = true;
    requestAnimationFrame(tick);
  }, row);
}

async function stopSampler(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __kbf: Frame[]; __kbOn: boolean };
    w.__kbOn = false;
    return w.__kbf;
  });
}

/** Arms GUITAR on a sine input and opens the window on `place`; returns GUITAR's row. */
async function setUp(stack: Stack, bars: number, place: { start: number; cursor: number }) {
  await stack.cmd('click.set', { on: false });
  await stack.cmd('countIn.set', { bars });
  const { song } = await stack.song();
  const row = song.tracks.findIndex((t) => t.name === 'GUITAR');
  const guitar = song.tracks[row]!;
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.3 });
  const screen = await openWindow(stack, { ...place, pxPerBeat: 20 });
  const page = screen.page;
  // Ready as a hand would find it: the song with its armed track shown, the event stream live
  // (the engine's status came over it), then a click in the lane at the start, as the other F9
  // specs do. One run in six pressed F9 140 ms after the reload and the take never started.
  await expect(page.getByRole('button', { name: 'Arm GUITAR for recording' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.status')).toContainText('AUDIO · VIRTUAL');
  await page.mouse.click((await screen.beatX(place.cursor)) + 1, await screen.laneY(row));
  return { screen, row, guitar };
}

test('count-in at bar 1: the count, a still play line, the marks, then block to clip', async ({
  stack,
}) => {
  const { screen, row, guitar } = await setUp(stack, 2, { start: 0, cursor: 0 });
  const page = screen.page;
  const idleBar0 = await page.evaluate(() => {
    const bn = document.querySelector<HTMLElement>('.ruler .bnum');
    return bn ? `${bn.textContent}@${parseFloat(bn.style.left)}` : '';
  });
  await startSampler(page, row);
  const since = stack.mark();
  await page.keyboard.press('F9');
  // Live, while it counts: the readout and the header say so.
  await expect(page.locator('.t-pos .lbl')).toHaveText(/count-in · bar [12] of 2/i);
  await expect(page.locator('.hd').nth(row).locator('.recbadge')).toHaveText('COUNT-IN');
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  await expect(page.locator('.hd').nth(row).locator('.recbadge')).toHaveText('● REC');
  await sleep(2000);
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  await expect(page.locator('.lanes .lane').nth(row).locator('.clip')).toHaveCount(1);
  await sleep(300);
  const frames = await stopSampler(page);

  const counting = frames.filter((f) => f.counting);
  // 4.25 s of count-in: well over a hundred frames even on a slow box.
  expect(counting.length).toBeGreaterThan(60);
  // The count: every beat of both bars, the dash only for the lead-in before the first click.
  expect(new Set(counting.map((f) => f.big))).toEqual(new Set(['–', '1', '2', '3', '4']));
  expect(new Set(counting.map((f) => f.lbl))).toEqual(
    new Set(['Count-in · bar 1 of 2', 'Count-in · bar 2 of 2']),
  );
  const countEnd = counting.at(-1)!.t;
  for (const f of counting) {
    // The play line waits, visible, at bar 1 (it used to sit hidden left of the lanes). In the
    // last report or two it may run a pixel past bar 1: the window draws ahead of the 30 Hz
    // reports, and the take has begun before the report saying so arrives.
    expect(f.plv).toBe('visible');
    expect(f.plx ?? -99).toBeGreaterThan(-0.6);
    expect(f.plx ?? 99).toBeLessThan(countEnd - f.t < 100 ? 3 : 0.6);
  }
  for (const f of marked(counting)) {
    expect(f.hd).toMatch(/\btaking\b.*\bcount\b/);
    expect(f.badge).toBe('COUNT-IN');
    expect(f.block?.phase).toBe('count');
    expect(Math.abs(f.block!.left)).toBeLessThan(0.6);
  }
  // The view never moved, and the timeline did not re-render every frame (it was ~60/s).
  expect(new Set(counting.map((f) => f.bar0))).toEqual(new Set([idleBar0]));
  expect(counting.at(-1)!.mut - counting[0]!.mut).toBeLessThan(10);

  const first = frames.indexOf(marked(counting)[0]!);
  const recFrames = frames.filter((f) => /\btaking\b.*\brec\b/.test(f.hd));
  const lastRec = frames.lastIndexOf(recFrames.at(-1)!);
  expect(recFrames.length).toBeGreaterThan(30);
  // From the first count to the stop the header never drops its mark for a frame.
  for (const f of frames.slice(first, lastRec + 1)) expect(f.hd).toMatch(/\btaking\b/);
  // While recording: the block starts at bar 1 and only grows.
  let width = 0;
  for (const f of recFrames) {
    expect(f.badge).toBe('● REC');
    if (!f.block) continue;
    expect(f.block.phase).toBe('rec');
    expect(Math.abs(f.block.left)).toBeLessThan(0.6);
    expect(f.block.width).toBeGreaterThanOrEqual(width - 0.2);
    width = f.block.width;
  }
  // About 2 s = 4 beats = 80 px recorded.
  expect(width).toBeGreaterThan(60);

  // From the first count to the end the lane always shows the mark, the block or the clip: no
  // frame without both, and at most two frames with both at the hand-over.
  for (const f of frames.slice(first)) expect(f.block !== null || f.clips > 0).toBe(true);
  expect(frames.filter((f) => f.clips > 0 && f.block).length).toBeLessThanOrEqual(2);
  const end = frames.at(-1)!;
  expect(end.clips).toBe(1);
  expect(end.block).toBeNull();
  expect(end.counting).toBe(false);
  expect(end.hd).not.toMatch(/\btaking\b/);
  expect(end.badge).toBeNull();

  const disk = await stack.diskSong(
    (s) => s.tracks.find((t) => t.id === guitar.id)!.clips.length === 1,
    'the take on GUITAR',
  );
  expect(disk.tracks.find((t) => t.id === guitar.id)!.clips[0]!.start).toBeCloseTo(0, 6);
  expect(stack.consoleLines).toEqual([]);
});

test('mid-song start near the left edge: the view stays, the count shows, the mark sits at the start', async ({
  stack,
}) => {
  // The case met in use was a take from beat 88; here beat 32 with the view starting at 31.
  const { screen, row } = await setUp(stack, 1, { start: 31, cursor: 32 });
  const page = screen.page;
  await startSampler(page, row);
  const since = stack.mark();
  await page.keyboard.press('F9');
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  await sleep(1000);
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  await sleep(300);
  const frames = await stopSampler(page);

  const counting = frames.filter((f) => f.counting);
  expect(counting.length).toBeGreaterThan(30);
  expect(new Set(counting.map((f) => f.big))).toEqual(new Set(['–', '1', '2', '3', '4']));
  // The view used to jump back to chase the pre-roll (31 → 26.3 in the probe).
  expect(new Set(frames.map((f) => f.bar0)).size).toBe(1);
  for (const f of marked(counting)) {
    expect(f.block?.phase).toBe('count');
    // Beat 32 with the view at 31 and 20 px a beat.
    expect(Math.abs(f.block!.left - 20)).toBeLessThan(0.6);
  }
  expect(counting.at(-1)!.mut - counting[0]!.mut).toBeLessThan(10);
  expect(stack.consoleLines).toEqual([]);
});
