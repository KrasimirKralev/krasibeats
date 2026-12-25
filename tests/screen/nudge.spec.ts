// Alt+← and Alt+→ (Shift: 10 ms): the chosen clips a little earlier or later. The clip moves with
// each press, and the presses of one go are one command and one undo step once the keys rest.
import type { Page } from '@playwright/test';
import type { Clip } from '../../core/src/model/types.ts';
import {
  B1_PLACE,
  beatX,
  drag,
  expect,
  holdTime,
  laneY,
  meanwhile,
  openApp,
  test,
} from './helpers.ts';
import type { MockCore } from './mock-core.ts';

/** LEAD's first clip: beats 96 to 112, 120 bpm. It has the track to itself. */
const LEAD = 'c180';
/** The clip that follows it, for the tests about neighbours: beats 112 to 128. */
let next: Clip;
test.beforeEach(({ core }) => {
  next = core.song.tracks[2]!.clips.pop()!;
});
const clip = (page: Page, id = LEAD) => page.locator(`.lanes .clip[data-clip-id="${id}"]`);
const notice = (page: Page) => page.locator('.notice');
const sent = (core: MockCore) => core.edits().filter((c) => c.name === 'clip.move');
/** The beat a clip shows at (the chosen one stands 2 px to the left of its place). */
const shownAt = async (page: Page, id = LEAD) => {
  const x = (await clip(page, id).boundingBox())!.x + 2;
  return B1_PLACE.start + (x - (await beatX(page, B1_PLACE.start))) / B1_PLACE.pxPerBeat;
};
const near = async (page: Page, beat: number, id = LEAD) =>
  expect.poll(async () => Math.abs((await shownAt(page, id)) - beat)).toBeLessThan(0.07);

/** Clicks the bar of LEAD's first clip, a little inside. */
async function choose(page: Page): Promise<void> {
  await page.mouse.click(await beatX(page, 98), await laneY(page, 2, 18));
  await expect(clip(page)).toHaveClass(/sel/);
}

/** Another window opens a copy of the song: every id in it is the same. */
async function openCopy(page: Page, core: MockCore): Promise<void> {
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
}

test('Alt+→ moves the chosen clip by the grid at each press; the presses are one command', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  core.holdSongEvents(true);
  const go = await holdTime(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+ArrowRight');
  await near(page, 96.75);
  await expect(notice(page)).toHaveText('LEAD TAKE 1: 3 × 1/16 later');
  expect(core.edits()).toEqual([]);
  await go();
  expect((await core.waitFor('clip.move')).args).toEqual({ clipIds: [LEAD], delta: 0.75 });
  // Answered, its song event still on the way: the clip stays where the keys left it.
  await page.waitForTimeout(400);
  await near(page, 96.75);
  core.holdSongEvents(false);
  await expect.poll(() => core.song.tracks[2]!.clips[0]!.start).toBe(96.75);
  await near(page, 96.75);
  expect(sent(core)).toHaveLength(1);
  // The next go is a step of its own.
  await page.keyboard.press('Alt+ArrowLeft');
  expect((await core.waitFor('clip.move', 2)).args).toEqual({ clipIds: [LEAD], delta: -0.25 });
});

test('Alt+Shift+← moves it by 10 ms and says how far; there and back sends nothing', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  let go = await holdTime(page);
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect(notice(page)).toHaveText('LEAD TAKE 1: 20 ms earlier');
  await go();
  const { args } = await core.waitFor('clip.move');
  expect(args.delta).toBeCloseTo(-0.04, 9);

  go = await holdTime(page);
  await page.keyboard.press('Alt+Shift+ArrowRight');
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect(notice(page)).toHaveText('LEAD TAKE 1: back in its place');
  await go();
  await page.waitForTimeout(600);
  expect(sent(core)).toHaveLength(1);
});

test('Esc or Ctrl+Z takes back what is not sent yet, and the clip stays chosen', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  for (const key of ['Escape', 'Control+z']) {
    const go = await holdTime(page);
    await page.keyboard.press('Alt+ArrowRight');
    await near(page, 96.25);
    await page.keyboard.press(key);
    await near(page, 96);
    await expect(notice(page)).toHaveText('LEAD TAKE 1: back in its place');
    await go();
    await page.waitForTimeout(600);
    expect(core.edits()).toEqual([]);
    await expect(clip(page)).toHaveClass(/sel/);
  }
});

test('after there and back Ctrl+Z is an undo again: nothing of the nudge is left to take back', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  await holdTime(page);
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowLeft');
  await page.keyboard.press('Control+z');
  await core.waitFor('undo');
  expect(sent(core)).toEqual([]);
});

test('the core refuses: the clip goes back and only the reason stays on the screen', async ({
  page,
  core,
}) => {
  // With the page's time held, a word that is left over does not go by itself.
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  await holdTime(page);
  core.failNext('clip.move', 'That clip is being recorded');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(notice(page)).toHaveCount(1);
  await page.clock.runFor(400);
  await core.waitFor('clip.move');
  await expect(page.locator('.toast')).toContainText('That clip is being recorded');
  await near(page, 96);
  await expect(notice(page)).toHaveCount(0);
});

test('the clips move as a group, and the first one stops at bar 1', async ({ page, core }) => {
  const [rhythm, , lead] = core.song.tracks;
  rhythm!.clips = [{ ...rhythm!.clips[0]!, start: 64.3, length: 8 }];
  lead!.clips[0]!.start = 66;
  for (const t of core.song.tracks) for (const c of t.clips) c.start -= 64;
  await page.clock.install();
  await openApp(page, core, { place: { ...B1_PLACE, start: 0, cursor: 0 } });
  await page.mouse.click(await beatX(page, 64 + 2), await laneY(page, 0, 18));
  await page.keyboard.down('Shift');
  await page.mouse.click(await beatX(page, 64 + 4), await laneY(page, 2, 18));
  await page.keyboard.up('Shift');
  const go = await holdTime(page);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(notice(page)).toHaveText('2 clips: 1/16 earlier');
  // 0.05 beats are left: 25 ms at 120 bpm.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(notice(page)).toHaveText('2 clips: 150 ms earlier');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(notice(page)).toHaveText('2 clips cannot go earlier: the song starts here');
  await go();
  const { args } = await core.waitFor('clip.move');
  expect(args.clipIds).toHaveLength(2);
  expect(args.delta).toBeCloseTo(-0.3, 9);
  await page.waitForTimeout(500);
  expect(sent(core)).toHaveLength(1);
});

test('it goes over the clip beside it as a drag does, and the words say what it covers', async ({
  page,
  core,
}) => {
  core.song.tracks[2]!.clips.push(next);
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  const go = await holdTime(page);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(notice(page)).toHaveText(
    'LEAD TAKE 1: 1/16 later · covers the start of LEAD TAKE 2',
  );
  // There and back in one go covers nothing: only the sum would be sent.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(notice(page)).toHaveText('LEAD TAKE 1: back in its place');
  await go();
  await page.waitForTimeout(600);
  expect(core.edits()).toEqual([]);

  // The late half of a take that was cut in two: a little earlier.
  await page.mouse.click(await beatX(page, 120), await laneY(page, 2, 18));
  await expect(clip(page, next.id)).toHaveClass(/sel/);
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect(notice(page)).toHaveText(
    'LEAD TAKE 2: 10 ms earlier · covers the end of LEAD TAKE 1',
  );
  const first = await core.waitFor('clip.move');
  expect(first.args.clipIds).toEqual([next.id]);
  expect(first.args.delta).toBeCloseTo(-0.02, 9);

  // Both chosen: they go together and cover nothing.
  await page.keyboard.down('Shift');
  await page.mouse.click(await beatX(page, 98), await laneY(page, 2, 18));
  await page.keyboard.up('Shift');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(notice(page)).toHaveText('2 clips: 1/16 earlier');
  const { args } = await core.waitFor('clip.move', 2);
  expect(new Set(args.clipIds as string[])).toEqual(new Set([LEAD, next.id]));
  expect(args.delta).toBe(-0.25);
});

test('a key held down goes on nudging', async ({ page, core }) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  const go = await holdTime(page);
  await page.keyboard.down('Alt');
  for (let i = 0; i < 5; i++) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await page.keyboard.up('Alt');
  await expect(notice(page)).toHaveText('LEAD TAKE 1: 5 × 1/16 later');
  await go();
  expect((await core.waitFor('clip.move')).args.delta).toBe(1.25);
});

test('a key for the clips waits until the core has the nudge; Space does not', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await choose(page);
  core.holdCommand('clip.move', true);
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  const names = () =>
    core
      .edits()
      .map((c) => c.name)
      .filter((n) => n.startsWith('clip.'));
  expect(names()).not.toContain('clip.duplicate');
  core.holdCommand('clip.move', false);
  await core.waitFor('clip.duplicate');
  expect(names()).toEqual(['clip.move', 'clip.duplicate']);
  // The copy stands behind the moved clip.
  await expect.poll(() => core.song.tracks[2]!.clips.map((c) => c.start)).toContain(96.25 + 16);
});

for (const [key, command, args] of [
  ['Delete', 'clip.delete', { clipIds: [LEAD] }],
  ['Control+x', 'clip.delete', { clipIds: [LEAD] }],
  ['Control+d', 'clip.duplicate', { clipIds: [LEAD] }],
  ['Control+e', 'clip.split', { at: 104, clipIds: [LEAD] }],
] as const) {
  test(`${key} that waits for the nudge is for the clip of that moment, not for one clicked since`, async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    // On its body: chosen, and the cursor stands in it.
    await page.mouse.click(await beatX(page, 104), await laneY(page, 2, 50));
    await expect(clip(page)).toHaveClass(/sel/);
    core.holdCommand('clip.move', true);
    await page.keyboard.press('Alt+ArrowRight');
    await page.keyboard.press(key);
    await core.waitFor('clip.move');
    await page.mouse.click(await beatX(page, 70), await laneY(page, 0, 50));
    await expect(clip(page, 'c535')).toHaveClass(/sel/);
    core.holdCommand('clip.move', false);
    expect((await core.waitFor(command)).args).toEqual(args);
    // The clip clicked since, and the cursor there, are left alone.
    await page.waitForTimeout(300);
    expect(core.edits().map((c) => c.name)).toEqual(['clip.move', command]);
    if (key !== 'Control+d') await expect(clip(page, 'c535')).toHaveClass(/sel/);
    await expect(page.locator('.t-pos b')).toHaveText('18.3.1');
  });
}

test('a key that waits for the nudge ends with its song', async ({ page, core }) => {
  await openApp(page, core);
  await choose(page);
  core.holdCommand('clip.move', true);
  await page.keyboard.press('Alt+ArrowRight');
  // With no clip chosen, as in a song just opened, Ctrl+E cuts every track.
  await page.keyboard.press('Control+e');
  await openCopy(page, core);
  core.holdCommand('clip.move', false);
  await page.waitForTimeout(600);
  expect(core.edits().map((c) => c.name)).not.toContain('clip.split');
});

test('with a knob in focus Alt+→ is still the clip’s, and the knob stays', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await choose(page);
  const pan = page
    .getByRole('group', { name: 'LEAD channel' })
    .getByRole('slider', { name: 'PAN' });
  await pan.focus();
  const before = await pan.getAttribute('aria-valuenow');
  await page.keyboard.press('Alt+ArrowRight');
  await core.waitFor('clip.move');
  await expect(pan).toHaveAttribute('aria-valuenow', before!);
  expect(core.edits().map((c) => c.name)).toEqual(['clip.move']);
});

test('a press of the mouse sends the nudge, and a drag goes on from where the clip shows', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  core.holdSongEvents(true);
  const go = await holdTime(page);
  await page.keyboard.press('Alt+ArrowLeft');
  await near(page, 95.75);
  const y = await laneY(page, 2, 18);
  // Two beats to the right, from the nudged place.
  await drag(page, [await beatX(page, 100), y], [await beatX(page, 102), y]);
  await go();
  await core.waitFor('clip.move', 2);
  core.holdSongEvents(false);
  await expect.poll(() => core.song.tracks[2]!.clips[0]!.start).toBe(97.75);
  await near(page, 97.75);
  expect(sent(core).map((c) => c.args.delta)).toEqual([-0.25, 2]);
});

test('a nudge belongs to its song: a copy opened meanwhile is not changed', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await choose(page);
  const go = await holdTime(page);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Alt+ArrowRight');
  await near(page, 97);
  await openCopy(page, core);
  // The copy has a clip of the same id: it shows where the copy has it (and is not chosen).
  const place = await beatX(page, 96);
  await expect
    .poll(async () => Math.abs(((await clip(page).boundingBox())?.x ?? 0) - place))
    .toBeLessThan(1.5);
  await go();
  await page.waitForTimeout(600);
  expect(sent(core)).toEqual([]);
});

test('a chosen clip that is out of sight comes into view with the first nudge', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await choose(page);
  await page.keyboard.press('PageUp');
  await expect(clip(page)).toHaveCount(0);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(clip(page)).toBeVisible();
  await core.waitFor('clip.move');
});

test('a clip with the endless name of a sound file: the words stay inside their box', async ({
  page,
  core,
}) => {
  core.song.tracks[2]!.clips[0]!.name = `${'rehearsal_room_guitar_'.repeat(5)}final_v3`;
  await openApp(page, core);
  await choose(page);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(notice(page)).toContainText('_final_v3: 1/16 later');
  expect(await notice(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('with no clip chosen a word says what to do, and the page stays', async ({ page, core }) => {
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 70), await laneY(page, 2));
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(notice(page)).toHaveText('Choose a clip first: ALT+← and ALT+→ move it');
  await expect(page.locator('.lanes')).toBeVisible();
  await page.waitForTimeout(400);
  expect(core.edits()).toEqual([]);
});
