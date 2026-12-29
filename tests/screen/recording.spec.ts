// The recording view: what the window shows while a take runs. The core's events are
// sent by hand, in the order and at the beats the real stack sends them (measured on it: the
// count-in's first report is the pre-roll start, the landing song event comes before `recorded`
// and before the transport says the take stopped).
import type { Locator, Page } from '@playwright/test';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import {
  beatX,
  charShows,
  expect,
  gapBetween,
  holdTime,
  laneY,
  meanwhile,
  openApp,
  test,
} from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const VOCALS = 't99';
const PPB = 15.5;

function roll(core: MockCore, beat: number, o: { countIn?: boolean; looping?: boolean } = {}) {
  core.emit('transport', {
    playing: true,
    recording: true,
    countIn: o.countIn ?? false,
    looping: o.looping ?? false,
    beat,
  });
}

function stop(core: MockCore, beat: number) {
  core.emit('transport', {
    playing: false,
    recording: false,
    countIn: false,
    looping: false,
    beat,
  });
}

/** The song as the core sends it once take 4 has landed on VOCALS (a new clip from `at`). */
function landTake(core: MockCore, at: number, length: number) {
  const song = structuredClone(core.song) as Song;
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
  song.tracks.find((t) => t.id === VOCALS)!.clips.push(clip);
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

const vocalsHeader = (page: Page) => page.locator('.hd').filter({ hasText: 'VOCALS' });
const block = (page: Page) => page.locator(`.takeblock[data-take-track="${VOCALS}"]`);
const hints = (page: Page) => page.locator('.status .hints');
const px = async (page: Page, sel: string, prop: 'left' | 'width') =>
  page.locator(sel).evaluate((el, p) => parseFloat((el as HTMLElement).style[p]), prop);
const firstBar = (page: Page) =>
  page
    .locator('.ruler .bnum')
    .first()
    .evaluate((el) => `${el.textContent}@${(el as HTMLElement).style.left}`);

/** Counts attribute writes on the grid canvas: two per Timeline render with a new view. */
async function watchRenders(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __renders: number };
    w.__renders = 0;
    new MutationObserver((r) => (w.__renders += r.length)).observe(
      document.querySelector('.gridcv')!,
      { attributes: true },
    );
  });
  return () => page.evaluate(() => (window as unknown as { __renders: number }).__renders);
}

test.beforeEach(({ core }) => {
  // The takes seen in use were from beat 88 with the loop off.
  core.song.session.loop.on = false;
});

test('a count-in mid-song shows the count big, marks the track and keeps the view where it was', async ({
  page,
  core,
}) => {
  // The take starts 2 beats right of the left edge: the pre-roll begins off screen.
  const place = { start: 86, pxPerBeat: PPB, cursor: 88 };
  await page.clock.install();
  await openApp(page, core, { place });
  const bar0 = await firstBar(page);
  const renders = await watchRenders(page);
  await expect(vocalsHeader(page).locator('.recbadge')).toHaveCount(0);

  // The half-beat lead-in before the first click shows no number yet. It is over in 240 ms, sooner
  // than a busy machine reads it: the page's time stands still, but for two frames to paint it.
  const goOn = await holdTime(page);
  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  roll(core, 83.52, { countIn: true });
  await expect(page.locator('.t-rec')).toContainText(/count-in…/i);
  await page.clock.runFor(40);
  const pos = page.locator('.t-pos');
  await expect(pos).toHaveClass(/counting/);
  await expect(pos.locator('b')).toHaveText('–');
  await expect(pos.locator('.lbl')).toHaveText(/^count-in$/i);
  await goOn();
  // Reported again until it shows, as the engine reports 30 times a second: between two reports the
  // window counts on by itself, and a slow computer would find it at the next number.
  const shows = (count: string, beat: number) =>
    expect(async () => {
      roll(core, beat, { countIn: true });
      await expect(pos.locator('b')).toHaveText(count, { timeout: 250 });
    }).toPass({ timeout: 8000 });
  await shows('1', 84.05);
  await shows('3', 86.05);

  await expect(vocalsHeader(page)).toHaveClass(/taking count/);
  await expect(vocalsHeader(page).locator('.recbadge')).toHaveText('COUNT-IN');
  await expect(vocalsHeader(page).getByRole('status')).toHaveAccessibleName(/count-in/);
  await expect(page.locator('.recbadge')).toHaveCount(1);
  await expect(page.locator('.strip.taking .sname')).toHaveText('VOCALS');
  // Where the take will start: a mark at beat 88 in the VOCALS lane.
  await expect(block(page)).toHaveAttribute('data-phase', 'count');
  expect(Math.abs((await px(page, `.takeblock`, 'left')) - 2 * PPB)).toBeLessThan(2);
  await expect(page.locator('.t-rec')).toContainText(/count-in…/i);
  await expect(page.locator('.t-play')).toHaveText('■ STOP');
  // The view did not move to chase the pre-roll, and the song was not re-rendered per frame.
  expect(await firstBar(page)).toBe(bar0);
  expect(await renders()).toBeLessThan(10);

  // The take records: the header turns solid REC, the readout is a position again, the block
  // starts at beat 88 and grows with the play line.
  roll(core, 88.01);
  await expect(vocalsHeader(page)).toHaveClass(/taking rec/);
  await expect(vocalsHeader(page).locator('.recbadge')).toHaveText('● REC');
  await expect(vocalsHeader(page).getByRole('status')).toHaveAccessibleName(/recording/);
  await expect(pos).not.toHaveClass(/counting/);
  await expect(pos.locator('b')).toHaveText(/^23\.1\./);
  await expect(page.locator('.t-rec')).toContainText(/take 4 · recording/i);
  await expect(block(page)).toHaveAttribute('data-phase', 'rec');
  roll(core, 90);
  await expect
    .poll(async () => px(page, '.takeblock', 'width'))
    .toBeGreaterThan((90 - 88.01) * PPB - 1);
  // Never more than the 250 ms the play line may run on by itself (0.5 beat at 120 bpm).
  expect(await px(page, '.takeblock', 'width')).toBeLessThan((90.5 - 88.01) * PPB + 1);
  expect(Math.abs((await px(page, '.takeblock', 'left')) - 2.01 * PPB)).toBeLessThan(1);
  expect(await firstBar(page)).toBe(bar0);
  expect(await renders()).toBeLessThan(10);
});

test('the block gives way to the landed take with no gap, in either order', async ({
  page,
  core,
}) => {
  await openApp(page, core, { place: { start: 80, pxPerBeat: PPB, cursor: 88 } });
  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  roll(core, 88.02);
  roll(core, 92);
  await expect(block(page)).toHaveAttribute('data-phase', 'rec');

  // The order the core sends: the take's song event, `recorded`, then the transport stops.
  landTake(core, 88, 4);
  await expect(page.locator('[data-clip-id="clip-take4"]')).toBeVisible();
  await expect(page.locator('.takeblock')).toHaveCount(0);
  core.emit('recorded', { clipIds: ['clip-take4'] });
  stop(core, 92.02);
  await expect(page.locator('.recbadge')).toHaveCount(0);
  await expect(page.locator('.hd.taking')).toHaveCount(0);
  await expect(page.locator('.strip.taking')).toHaveCount(0);

  // A stop reported before the landing (a busy core): the block stays where the take got to.
  core.emit('recording', { takeNumber: 5, tracks: [VOCALS] });
  roll(core, 100.01);
  roll(core, 102);
  await expect(block(page)).toHaveAttribute('data-phase', 'rec');
  stop(core, 102.01);
  await expect(page.locator('.recbadge')).toHaveCount(0);
  await expect(block(page)).toHaveAttribute('data-phase', 'landing');
  await page.waitForTimeout(300);
  await expect(block(page)).toBeVisible();
  const width = await px(page, '.takeblock', 'width');
  expect(Math.abs(width - (102 - 100.01) * PPB)).toBeLessThan(1);
  core.emit('recorded', { clipIds: [] });
  await expect(page.locator('.takeblock')).toHaveCount(0);
});

test('a short take block keeps its take number in the label', async ({ page, core }) => {
  // The zoom a new song opens with at 1440 wide (about 33 px a beat); a take of two beats.
  await openApp(page, core, { place: { start: 80, pxPerBeat: 33, cursor: 88 } });
  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  roll(core, 88.01);
  roll(core, 90);
  await expect(block(page)).toHaveAttribute('data-phase', 'rec');
  stop(core, 90.01);
  // Stopped before the take landed: the block holds the two beats it reached.
  await expect(block(page)).toHaveAttribute('data-phase', 'landing');
  expect(Math.abs((await px(page, '.takeblock', 'width')) - 1.99 * 33)).toBeLessThan(1);
  // "● REC · TAKI": the number is what went.
  expect(await charShows(page, `.takeblock[data-take-track="${VOCALS}"]`, '4')).toBe(true);
  await expect(block(page).locator('.tbar')).toContainText('REC · TAKE 4');
  // Its words keep their spaces ("TAKE 4", not "TAKE4").
  expect(
    await gapBetween(page, `.takeblock[data-take-track="${VOCALS}"]`, 'E', '4'),
  ).toBeGreaterThan(2);
});

test('at bar 1 the count shows and the play line waits at bar 1, without a render per frame', async ({
  page,
  core,
}) => {
  core.song.session.countInBars = 2;
  await openApp(page, core, { place: { start: 0, pxPerBeat: PPB, cursor: 0 } });
  const renders = await watchRenders(page);
  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  // A real count-in: a report every 33 ms through the negative pre-roll (2 bars + half a beat).
  let beat = -8.49;
  roll(core, beat, { countIn: true });
  const timer = setInterval(() => {
    beat = Math.min(-0.3, beat + 0.066);
    roll(core, beat, { countIn: true });
  }, 33);
  try {
    const pos = page.locator('.t-pos');
    await expect(pos.locator('b')).toHaveText('1');
    await expect(pos.locator('.lbl')).toHaveText(/count-in · bar 1 of 2/i);
    await expect(pos.locator('b')).toHaveText('2');
    // The play line and the flag stay at bar 1, on screen, while the count runs before it.
    const line = await page.locator('.playline').evaluate((el) => ({
      x: (el as HTMLElement).style.transform,
      vis: (el as HTMLElement).style.visibility,
    }));
    expect(line).toEqual({ x: 'translateX(0px)', vis: 'visible' });
    await expect(page.locator('.ruler .playhead')).toHaveText('▶1');
    await expect(page.locator('.ruler .playhead')).toBeVisible();
    await expect(pos.locator('.lbl')).toHaveText(/count-in · bar 2 of 2/i, { timeout: 5000 });
    // 1.5 s of count-in at 60 frames a second re-rendered the song about 90 times before.
    expect(await renders()).toBeLessThan(10);
  } finally {
    clearInterval(timer);
  }
});

test('with the loop on, the block covers the loop once it has come round', async ({
  page,
  core,
}) => {
  core.song.session.loop = { on: true, start: 120, end: 128 };
  await openApp(page, core, { place: { start: 112, pxPerBeat: PPB, cursor: 96 } });
  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  roll(core, 115.52, { countIn: true, looping: true });
  // The loop start is the take's start, exactly.
  await expect(block(page)).toHaveAttribute('data-phase', 'count');
  expect(Math.abs((await px(page, '.takeblock', 'left')) - 8 * PPB)).toBeLessThan(0.5);
  roll(core, 120.03, { looping: true });
  roll(core, 127.95, { looping: true });
  await expect.poll(async () => px(page, '.takeblock', 'width')).toBeGreaterThan(7.9 * PPB - 1);
  roll(core, 120.02, { looping: true });
  await expect.poll(async () => px(page, '.takeblock', 'width')).toBeCloseTo(8 * PPB, 0);
  expect(Math.abs((await px(page, '.takeblock', 'left')) - 8 * PPB)).toBeLessThan(0.5);
});

test('idle, an armed track keeps its look; a take stopped in its count-in leaves nothing', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // VOCALS is armed in the fixture.
  await expect(page.getByRole('button', { name: 'Arm VOCALS for recording' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.recbadge, .takeblock, .hd.taking, .strip.taking')).toHaveCount(0);
  await expect(page.locator('.t-pos')).not.toHaveClass(/counting/);

  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  roll(core, 91.52, { countIn: true });
  await expect(vocalsHeader(page).locator('.recbadge')).toHaveText('COUNT-IN');
  // Space in the count-in: the core lands nothing and says so.
  core.emit('recorded', { clipIds: [] });
  stop(core, 93.1);
  await expect(page.locator('.recbadge, .takeblock, .hd.taking, .strip.taking')).toHaveCount(0);
  await expect(page.locator('.t-pos')).not.toHaveClass(/counting/);
  await expect(page.locator('.t-pos b')).toHaveText('25.1.1');
});

test('a take stopped in its count-in says so in one line; a landed take says nothing', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
  roll(core, 91.52, { countIn: true });
  await expect(vocalsHeader(page).locator('.recbadge')).toHaveText('COUNT-IN');
  core.emit('recorded', { clipIds: [], takeNumber: 4, nothing: 'count-in' });
  stop(core, 93.1);
  await expect(page.locator('.toast')).toHaveText(
    'Take 4 stopped in the count-in: nothing recorded',
  );
  await expect(page.locator('.recbadge, .takeblock, .hd.taking, .strip.taking')).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 8000 });
  // A take that lands (or an older core's event) brings no line.
  core.emit('recorded', { clipIds: ['c-landed'] });
  core.emit('recorded', { clipIds: [] });
  await page.waitForTimeout(300);
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('F10 in a take throws it away and records the same place again', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('F9');
  expect((await core.waitFor('transport.record')).args).toEqual({ from: 96 });
  await expect(page.locator('.t-rec')).toContainText(/take 4 · recording/i);
  await expect(hints(page)).toHaveText('F9 STOP · F10 TRY AGAIN FROM THE START');
  const left = await px(page, '.takeblock', 'left');
  expect(Math.abs(left - (96 - 64) * PPB)).toBeLessThan(1);

  await page.keyboard.press('F10');
  expect((await core.waitFor('transport.retake')).args).toEqual({});
  await expect(page.locator('.t-rec')).toContainText(/take 5 · recording/i);
  await expect(page.locator('.notice')).toHaveText(
    'Take 4 thrown away · CTRL+Z twice after this one brings it back',
  );
  await expect(block(page)).toHaveCount(1);
  await expect(block(page)).toHaveAttribute('data-phase', 'rec');
  expect(await px(page, '.takeblock', 'left')).toBe(left);
  // As often as it takes; a key that is held is one press.
  await page.keyboard.down('F10');
  await page.keyboard.down('F10');
  await page.keyboard.down('F10');
  await page.keyboard.up('F10');
  await expect(page.locator('.t-rec')).toContainText(/take 6 · recording/i);

  await page.keyboard.press('F9');
  await core.waitFor('transport.stop');
  await expect(page.locator('.t-rec')).not.toHaveClass(/rolling/);
  expect(core.edits().map((c) => c.name)).toEqual([
    'transport.record',
    'transport.retake',
    'transport.retake',
    'transport.stop',
  ]);
});

test('F10 after a take records its place again, wherever the cursor went meanwhile', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await expect(hints(page)).toHaveText('SPACE PLAY · F9 REC · CTRL+Z UNDO · ? KEYS');
  await page.keyboard.press('F9');
  await expect(page.locator('.t-rec')).toHaveClass(/rolling/);
  landTake(core, 96, 4);
  core.emit('recorded', { clipIds: ['clip-take4'] });
  await page.keyboard.press('F9');
  await core.waitFor('transport.stop');
  await expect(hints(page)).toHaveText('SPACE PLAY · F10 TRY AGAIN · CTRL+Z UNDO');
  await page.keyboard.press('Home');
  await expect(page.locator('.t-pos b')).toHaveText('1.1.1');

  await page.keyboard.press('F10');
  await core.waitFor('transport.retake');
  await expect(page.locator('.t-rec')).toContainText(/take 5 · recording/i);
  await page.keyboard.press('F9');
  await expect(page.locator('.t-rec')).not.toHaveClass(/rolling/);
  // The new take is what the ear wants next: Space plays it from its start.
  await page.keyboard.press('Space');
  expect((await core.waitFor('transport.play')).args).toEqual({ from: 96 });
  await page.keyboard.press('Space');

  // Once something else was done the foot names the everyday keys again.
  await meanwhile(core, 'track.setVolume', { trackId: 't1', volume: -3 });
  await expect(hints(page)).toHaveText('SPACE PLAY · F9 REC · CTRL+Z UNDO · ? KEYS');
});

test('F10 before the first take says so and starts nothing', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('F10');
  await expect(page.locator('.toast')).toHaveText('Nothing to try again yet: record a take first');
  await expect(page.locator('.takeblock, .recbadge')).toHaveCount(0);
  await expect(page.locator('.t-rec')).not.toHaveClass(/rolling/);
});

test('F9 and F10 start, stop and restart a take wherever the focus is: they type nothing', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const field = (name: string) => page.getByRole('textbox', { name, exact: true });
  const places: Record<string, () => Promise<Locator>> = {
    'the agent’s field': async () => {
      await page.keyboard.press('Control+k');
      return field('Tell the agent');
    },
    'a track’s name': async () => {
      await page.locator('[data-track-name="t1"]').dblclick();
      return field('Track name');
    },
    'the name of a new song': async () => {
      await page.locator('.songname').click();
      await page.getByRole('menuitem', { name: 'New song' }).click();
      return field('New song name');
    },
    'a number in a clip’s menu': async () => {
      const at: [number, number] = [await beatX(page, 104), await laneY(page, 2, 50)];
      await page.mouse.click(...at, { button: 'right' });
      await page.getByRole('spinbutton', { name: 'Gain' }).click();
      return field('Gain');
    },
    'a track’s input list': async () => {
      const list = page.getByRole('combobox', { name: 'RHYTHM input' });
      await list.focus();
      return list;
    },
  };
  let takes = 0;
  for (const [name, open] of Object.entries(places)) {
    const at = await open();
    await expect(at, name).toBeFocused();
    const before = await at.inputValue();
    takes++;
    await page.keyboard.press('F9');
    await core.waitFor('transport.record', takes);
    await expect(page.locator('.t-rec'), name).toHaveClass(/rolling/);
    await page.keyboard.press('F10');
    await core.waitFor('transport.retake', takes);
    await expect(page.locator('.t-rec'), name).toContainText(/take 5/i);
    await page.keyboard.press('F9');
    await core.waitFor('transport.stop', takes);
    await expect(page.locator('.t-rec'), name).not.toHaveClass(/rolling/);
    // It is still there to go on with.
    await expect(at, name).toBeFocused();
    await expect(at, name).toHaveValue(before);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  }
  const names = core.edits().map((c) => c.name);
  expect(names.filter((n) => !n.startsWith('transport.'))).toEqual([]);
});

for (const [width, height] of [
  [1280, 720],
  [1280, 821],
  [1600, 1000],
] as const) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('the keys of a take stand whole at the foot', async ({ page, core }) => {
      await openApp(page, core);
      // The longest the save's own words get in the first hour, and an audio device with a longer
      // name than the mock's: the least room there is.
      core.emit('saved', { at: Date.now() - 50_000, ok: true });
      await expect(page.locator('.status')).toContainText(/AUTOSAVE 5\d S AGO/i);
      await page.locator('.status').evaluate((el) => (el.style.paddingRight = '60px'));
      const whole = () => hints(page).evaluate((el) => el.scrollWidth <= el.clientWidth);
      await page.keyboard.press('F9');
      await expect(hints(page)).toHaveText(/TRY AGAIN FROM THE START$/);
      expect(await whole()).toBe(true);
      landTake(core, 96, 4);
      core.emit('recorded', { clipIds: ['clip-take4'] });
      await page.keyboard.press('F9');
      await expect(hints(page)).toHaveText(/F10 TRY AGAIN · CTRL\+Z UNDO$/);
      expect(await whole()).toBe(true);
    });

    test('the count and its label fit inside the position box during a two-bar count-in', async ({
      page,
      core,
    }) => {
      core.song.session.countInBars = 2;
      await openApp(page, core, { place: { start: 80, pxPerBeat: PPB, cursor: 88 } });
      core.emit('recording', { takeNumber: 4, tracks: [VOCALS] });
      roll(core, 79.52, { countIn: true });
      roll(core, 85.05, { countIn: true });
      const pos = page.locator('.t-pos');
      await expect(pos.locator('b')).toHaveText('2');
      // The longest label there is.
      await expect(pos.locator('.lbl')).toHaveText(/count-in · bar 2 of 2/i);
      const outer = (await pos.boundingBox())!;
      for (const sel of ['b', '.lbl']) {
        const inner = (await pos.locator(sel).boundingBox())!;
        expect(inner.x).toBeGreaterThanOrEqual(outer.x);
        expect(inner.y).toBeGreaterThanOrEqual(outer.y);
        expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
        expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
      }
      // Not scrollHeight: the 64 px digit's font box (ascent + descent) runs past its line box,
      // which counts as overflow though no ink is there and nothing clips it.
      if (process.env.KB_SHOTS_OUT) {
        await page.screenshot({
          path: `${process.env.KB_SHOTS_OUT}/count-in-topbar-${width}x${height}.png`,
          clip: { x: 0, y: 0, width, height: 130 },
          animations: 'disabled',
        });
      }
    });
  });
}

test.describe('pictures for the report', () => {
  test.skip(!process.env.KB_SHOTS_OUT, 'set KB_SHOTS_OUT to write them');
  for (const style of ['cream', 'night'] as const) {
    test(`recording header and lane in ${style}`, async ({ page, core }) => {
      await openApp(page, core, { style, place: { start: 64, pxPerBeat: PPB, cursor: 88 } });
      // RHYTHM too: the widest volume readout (-10.5 dB) beside the badge.
      core.emit('recording', { takeNumber: 4, tracks: ['t1', VOCALS] });
      roll(core, 83.52, { countIn: true });
      roll(core, 85.05, { countIn: true });
      await expect(page.locator('.t-pos b')).toHaveText('2');
      await page.screenshot({
        path: `${process.env.KB_SHOTS_OUT}/count-in-after-${style}.png`,
        animations: 'disabled',
      });
      roll(core, 88.01);
      roll(core, 95);
      const vocalsBlock = `.takeblock[data-take-track="${VOCALS}"]`;
      await expect.poll(async () => px(page, vocalsBlock, 'width')).toBeGreaterThan(100);
      await page.screenshot({
        path: `${process.env.KB_SHOTS_OUT}/recording-header-and-lane-${style}.png`,
        animations: 'disabled',
      });
    });
  }
});
