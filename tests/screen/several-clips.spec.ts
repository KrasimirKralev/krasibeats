// Two clips and more: picked with Shift or Ctrl, dragged from anywhere on them, copied with Ctrl
// held or with Ctrl+C, and pasted back onto the tracks they are from.
import type { Locator, Page } from '@playwright/test';
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';

const BAR = 20;
const BODY = 50;

const chosen = (page: Page) => page.locator('.clip.sel');
const lanes = (page: Page) => page.locator('.lanes');
const hints = (page: Page) => page.locator('.status .hints');
const ghosts = (page: Page) => page.locator('.clip.ghost');
const spot = async (page: Page, beat: number, row: number, y = BODY): Promise<[number, number]> => [
  await beatX(page, beat),
  await laneY(page, row, y),
];
const click = async (page: Page, beat: number, row: number, y = BODY) =>
  page.mouse.click(...(await spot(page, beat, row, y)));

/** Shift+click or Ctrl+click. */
async function pick(page: Page, key: 'Shift' | 'Control', beat: number, row: number) {
  await page.keyboard.down(key);
  await click(page, beat, row);
  await page.keyboard.up(key);
}

/** LEAD's two clips: beats 96-112 (c180) and 112-128 (c505), in row 2. */
async function pickLead(page: Page) {
  await click(page, 100, 2);
  await pick(page, 'Shift', 120, 2);
  await expect(chosen(page)).toHaveCount(2);
}

/** Presses at `from` and goes to `to`; the button stays down. */
async function hold(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
}

/** Where a clip shows: a chosen one is lifted by 2 px. */
async function showsAt(page: Page, clip: Locator, beat: number) {
  const { x } = (await clip.boundingBox())!;
  expect(Math.abs(x - (await beatX(page, beat)))).toBeLessThan(3);
}

test('Ctrl+click picks one more clip, as Shift+click does, and lets it go again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await click(page, 100, 2);
  for (const key of ['Control', 'Shift'] as const) {
    await pick(page, key, 120, 2);
    await expect(chosen(page)).toHaveCount(2);
    // Beside a clip: a hand that missed one does not lose the others.
    await pick(page, key, 140, 2);
    await expect(chosen(page)).toHaveCount(2);
    await pick(page, key, 120, 2);
    await expect(chosen(page)).toHaveCount(1);
  }
  await click(page, 140, 2);
  await expect(chosen(page)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('two picked clips move together, wherever on them the drag begins; the pointer says so', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await pickLead(page);
  for (const y of [BODY, BAR]) {
    await page.mouse.move(...(await spot(page, 104, 2, y)));
    await expect(lanes(page)).toHaveAttribute('data-cursor', 'grab');
    await expect(hints(page)).toHaveText('DRAG: MOVE ALL 2 · CTRL+DRAG: COPY · ESC: NONE');
  }
  await drag(page, await spot(page, 104, 2), await spot(page, 108, 2));
  const clipIds = ['c180', 'c505'];
  expect((await core.waitFor('clip.move')).args).toEqual({ clipIds, delta: 4 });
  await expect(page.locator('.selrect')).toHaveCount(0);
  // They stay picked: the next drag takes both again, from the other one too.
  await drag(page, await spot(page, 126, 2), await spot(page, 122, 2));
  expect((await core.waitFor('clip.move', 2)).args).toEqual({ clipIds, delta: -4 });

  // Esc lets go of them, and a drag on a clip selects time again.
  await page.keyboard.press('Escape');
  await expect(chosen(page)).toHaveCount(0);
  await page.mouse.move(...(await spot(page, 104, 2)));
  await expect(lanes(page)).toHaveAttribute('data-cursor', 'text');
  await drag(page, await spot(page, 104, 2), await spot(page, 108, 2));
  await expect(page.locator('.selrect')).toHaveCount(1);
  expect(core.edits()).toHaveLength(2);
});

test('one chosen clip: a drag on its body selects time, its top bar moves it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await click(page, 100, 2);
  await drag(page, await spot(page, 100, 2), await spot(page, 104, 2));
  await expect(page.locator('.selrect')).toHaveCount(1);
  expect(core.edits()).toEqual([]);
  await click(page, 100, 2);
  await drag(page, await spot(page, 100, 2, BAR), await spot(page, 104, 2, BAR));
  expect((await core.waitFor('clip.move')).args).toEqual({ clipIds: ['c180'], delta: 4 });
});

test('a stretch of time over clips: the top bar of one takes them all, but not one it brushes', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // RHYTHM: 96.8-109.5 (c516), -115.9 (c512), -119 (c592), then one of 22 beats (c591).
  await drag(page, await spot(page, 98, 0), await spot(page, 120, 0));
  await expect(page.locator('.selrect')).toHaveCount(1);
  await page.mouse.move(...(await spot(page, 112, 0, BAR)));
  await expect(hints(page)).toHaveText('DRAG: MOVE ALL 3 · CTRL+DRAG: COPY · ESC: NONE');
  await drag(page, await spot(page, 112, 0, BAR), await spot(page, 116, 0, BAR));
  const { args } = await core.waitFor('clip.move');
  expect(args.clipIds).toEqual(['c516', 'c512', 'c592']);
  // They are what is chosen now: Delete is about them, not about the stretch they left.
  await expect(page.locator('.selrect')).toHaveCount(0);
  await expect(chosen(page)).toHaveCount(3);
  // A clip outside the stretch moves alone.
  await page.keyboard.press('Escape');
  await drag(page, await spot(page, 98, 2), await spot(page, 108, 2));
  await drag(page, await spot(page, 120, 2, BAR), await spot(page, 124, 2, BAR));
  expect((await core.waitFor('clip.move', 2)).args).toEqual({ clipIds: ['c505'], delta: 4 });
});

test('Ctrl held at the drop: the clips stay, copies lie there and are chosen, in one step', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await pickLead(page);
  const first = page.locator('[data-clip-id="c180"]');
  await page.keyboard.down('Control');
  // Before them the lane is empty: copies after them would lie on the second one.
  await hold(page, await spot(page, 120, 2), await spot(page, 88, 2));
  await expect(ghosts(page)).toHaveCount(2);
  await expect(lanes(page)).toHaveAttribute('data-cursor', 'copy');
  await showsAt(page, first, 96);
  await showsAt(page, ghosts(page).first(), 64);
  // Without Ctrl it is a move, at once and with the hand still.
  await page.keyboard.up('Control');
  await expect(ghosts(page)).toHaveCount(0);
  await expect(lanes(page)).toHaveAttribute('data-cursor', 'grabbing');
  await showsAt(page, first, 64);
  await page.keyboard.down('Control');
  await expect(ghosts(page)).toHaveCount(2);
  // With both of the keys that copy down, one of them is enough.
  await page.keyboard.down('Meta');
  await page.keyboard.up('Meta');
  await page.waitForTimeout(100);
  await expect(ghosts(page)).toHaveCount(2);

  await page.mouse.up();
  await page.keyboard.up('Control');
  expect((await core.waitFor('clip.move')).args).toEqual({
    clipIds: ['c180', 'c505'],
    delta: -32,
    copy: true,
  });
  await expect(ghosts(page)).toHaveCount(0);
  await expect(page.locator('[data-lane="t24"] .clip')).toHaveCount(4);
  await showsAt(page, first, 96);
  await expect(chosen(page)).toHaveCount(2);
  await expect(first).not.toHaveClass(/\bsel\b/);
  expect(core.edits()).toHaveLength(1);
  // The copies are in the hand now, as the clips were: a drag on the body of one moves both.
  await drag(page, await spot(page, 70, 2), await spot(page, 74, 2));
  const { args } = await core.waitFor('clip.move', 2);
  expect(args).toEqual({ clipIds: [expect.any(String), expect.any(String)], delta: 4 });
  expect(args.clipIds).not.toContain('c180');
});

test('copies in the hand: Esc drops them, and back at the start nothing is sent', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await pickLead(page);
  await page.keyboard.down('Control');
  await hold(page, await spot(page, 100, 2), await spot(page, 116, 2));
  await expect(ghosts(page)).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(ghosts(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(chosen(page)).toHaveCount(2);
  await hold(page, await spot(page, 100, 2), await spot(page, 116, 2));
  await page.mouse.move(...(await spot(page, 100, 2)));
  await page.mouse.up();
  await page.keyboard.up('Control');
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
});

test('Ctrl+drag copies a clip that is not picked alone; one picked by hand goes along, Shift adds', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // VOCALS was only looked at: nobody wants a second one of it.
  await click(page, 90, 4);
  await page.keyboard.down('Control');
  await drag(page, await spot(page, 100, 2), await spot(page, 116, 2));
  await page.keyboard.up('Control');
  expect((await core.waitFor('clip.move')).args).toEqual({
    clipIds: ['c180'],
    delta: 16,
    copy: true,
  });
  await page.keyboard.press('Control+z');
  await core.waitFor('undo');
  await expect(page.locator('[data-lane="t24"] .clip')).toHaveCount(2);

  // Ctrl down all the way: a click on the first, the drag from the second.
  await page.keyboard.press('Escape');
  await page.keyboard.down('Control');
  await click(page, 100, 2);
  await drag(page, await spot(page, 120, 2), await spot(page, 136, 2));
  await page.keyboard.up('Control');
  expect((await core.waitFor('clip.move', 2)).args).toMatchObject({
    clipIds: ['c180', 'c505'],
    copy: true,
  });
  await page.keyboard.press('Control+z');
  await core.waitFor('undo', 2);
  await expect(page.locator('[data-lane="t24"] .clip')).toHaveCount(2);

  await click(page, 100, 2);
  await page.keyboard.down('Shift');
  await drag(page, await spot(page, 120, 2), await spot(page, 124, 2));
  await page.keyboard.up('Shift');
  expect((await core.waitFor('clip.move', 3)).args).toEqual({
    clipIds: ['c180', 'c505'],
    delta: 4,
  });
});

test('clips from two tracks change tracks together, and only where each of them fits', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // RHYTHM 96.8-109.5 and DOUBLE 96.9-108.5; below them LEAD, then the drums.
  await click(page, 100, 0);
  await pick(page, 'Shift', 100, 1);
  await hold(page, await spot(page, 100, 0), await spot(page, 100, 1));
  await expect(page.locator('.lane.drop')).toHaveCount(2);
  await page.mouse.up();
  const clipIds = ['c516', 'c518'];
  // Straight down: the time of a clip that is not on the grid stays what it was.
  expect((await core.waitFor('clip.move')).args).toEqual({ clipIds, delta: 0, rows: 1 });
  await expect(page.locator('[data-lane="t3"] [data-clip-id="c516"]')).toBeVisible();
  await expect(page.locator('[data-lane="t24"] [data-clip-id="c518"]')).toBeVisible();

  // One row more and the lower one would lie on the drums: they stay on their tracks.
  await hold(page, await spot(page, 100, 1), await spot(page, 100, 2));
  await expect(page.locator('.lane.drop')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(core.edits()).toHaveLength(1);
});

test('copied from two tracks, pasted onto the same two, whichever was clicked: one step, chosen', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await click(page, 100, 0);
  await pick(page, 'Control', 100, 1);
  await page.keyboard.press('Control+c');
  // The click that says when lands on the lower one.
  await click(page, 70, 1);
  await page.keyboard.press('Control+v');
  const { args } = await core.waitFor('range.paste');
  expect(args.at).toBe(70);
  expect(
    args.clips.map((r: { trackId: string; clips: object[] }) => [r.trackId, r.clips.length]),
  ).toEqual([
    ['t1', 1],
    ['t3', 1],
  ]);
  expect(args.clips[1].clips[0].start).toBeCloseTo(0.074, 2);
  await expect(chosen(page)).toHaveCount(2);
  expect(core.edits()).toHaveLength(1);
  // The cursor stays at their start: Space plays them.
  await page.keyboard.press('Space');
  expect((await core.waitFor('transport.play')).args).toEqual({ from: 70 });
  await expect(page.locator('.t-play')).toHaveText('■ STOP');
  await page.keyboard.press('Space');
  await core.waitFor('transport.stop');
  // Nobody picked them one by one: a drag on them still selects time, their top bar moves both.
  await drag(page, await spot(page, 72, 0), await spot(page, 76, 0));
  await expect(page.locator('.selrect')).toHaveCount(1);
  expect(core.edits().map((c) => c.name)).not.toContain('clip.move');
});

test('pasted on another track the copy goes from there down; where it does not fit, nothing', async ({
  page,
  core,
}) => {
  const vocals = core.song.tracks[4]!;
  core.song.tracks.push({ ...structuredClone(vocals), id: 't100', name: 'CHOIR', clips: [] });
  await openApp(page, core);
  await click(page, 100, 0);
  await pick(page, 'Shift', 100, 1);
  await page.keyboard.press('Control+c');
  await click(page, 70, 4);
  await page.keyboard.press('Control+v');
  const { args } = await core.waitFor('range.paste');
  expect(args.clips.map((r: { trackId: string }) => r.trackId)).toEqual(['t99', 't100']);

  // LEAD would do for the first, but the drums are below it.
  await click(page, 130, 2);
  await page.keyboard.press('Control+v');
  await expect(page.locator('.toast')).toHaveText(
    'Nothing pasted: the copy is from 2 tracks and does not fit from LEAD down. ' +
      'Click one of the tracks it is from, or the first of 2 that fit',
  );
  expect(core.edits()).toHaveLength(1);
});
