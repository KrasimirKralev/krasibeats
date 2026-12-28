import type { Page } from '@playwright/test';
import { DRUM_IDS, type DrumClip } from '../../core/src/model/types.ts';
import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';

const clipAt = (core: { song: { tracks: { id: string; clips: unknown[] }[] } }, beat: number) => {
  const drums = core.song.tracks.find((t) => t.id === 't5');
  const clip = (drums?.clips as DrumClip[]).find(
    (c) => c.start <= beat && c.start + c.length > beat,
  );
  if (!clip) throw new Error('no drum clip');
  return clip;
};

test('drum grid: open, add, set velocity, remove, close', async ({ page, core }) => {
  await openApp(page, core);
  const clip = clipAt(core, 88);
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  const grid = page.locator('.drums');
  await expect(grid).toBeVisible();
  await expect(page.locator('.mixer')).toHaveCount(0);
  await expect(grid.locator('.dlabel')).toHaveCount(9);

  // Column 2 at 1/16 is beat 0.5 of the clip; the fixture has no tom there.
  const cell = grid.locator('[data-drum="tomMid"][data-col="2"]');
  await expect(cell).toHaveAttribute('data-velocity', '');
  await cell.click();
  expect((await core.waitFor('drums.addNote')).args).toEqual({
    clipId: clip.id,
    beat: 0.5,
    drum: 'tomMid',
    velocity: 100,
  });
  await expect(cell).toHaveAttribute('data-velocity', '100');

  const box = await cell.boundingBox();
  if (!box) throw new Error('no cell');
  const at: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  await drag(page, at, [at[0], at[1] + 30], 6);
  const note = clipAt(core, 88).notes.find((n) => n.drum === 'tomMid' && n.beat === 0.5);
  expect((await core.waitFor('drums.setVelocity')).args).toEqual({
    clipId: clip.id,
    noteId: note?.id,
    velocity: 70,
  });
  await expect(cell).toHaveAttribute('data-velocity', '70');

  await cell.click();
  expect((await core.waitFor('drums.removeNote')).args).toEqual({
    clipId: clip.id,
    noteId: note?.id,
  });
  await expect(cell).toHaveAttribute('data-velocity', '');
  expect(core.edits().map((c) => c.name)).toEqual([
    'drums.addNote',
    'drums.setVelocity',
    'drums.removeNote',
  ]);

  await page.keyboard.press('Escape');
  await expect(grid).toHaveCount(0);
  await expect(page.locator('.mixer')).toBeVisible();
});

test('drum grid resolution and CLOSE', async ({ page, core }) => {
  await openApp(page, core);
  await page.mouse.dblclick(await beatX(page, 70), await laneY(page, 3, 50));
  const grid = page.locator('.drums');
  const cols = () => grid.locator('[data-drum="kick"]').count();
  await expect.poll(cols).toBe(64);
  await grid.getByRole('button', { name: '1/8' }).click();
  await expect.poll(cols).toBe(32);
  await grid.getByRole('button', { name: '1/32' }).click();
  await expect.poll(cols).toBe(128);
  await grid.getByRole('button', { name: 'CLOSE' }).click();
  await expect(grid).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('double-click on an empty drum lane makes a 4-bar clip there', async ({ page, core }) => {
  // Bars 37-56 in view: the drum track ends at beat 144.
  await openApp(page, core, { place: { start: 144, pxPerBeat: 15.5, cursor: 144 } });
  const place = { start: 144, pxPerBeat: 15.5, cursor: 144 };
  await page.mouse.dblclick(await beatX(page, 161, place), await laneY(page, 3, 50));
  expect((await core.waitFor('drums.addClip')).args).toEqual({
    trackId: 't5',
    start: 160,
    length: 16,
  });
  await expect(page.locator('.drums')).toBeVisible();
});

test('double-click in a gap between drum clips fills the gap and cuts neither', async ({
  page,
  core,
}) => {
  const drums = core.song.tracks.find((t) => t.id === 't5')!;
  const [first] = drums.clips;
  const at = (id: string, start: number, length: number) =>
    ({ ...first, id, start, length, notes: [] }) as (typeof drums.clips)[number];
  drums.clips = [at('before', 64, 10), at('after', 80, 16)];
  await openApp(page, core);
  await page.mouse.dblclick(await beatX(page, 75), await laneY(page, 3, 50));
  // Bar 19 begins at 72, under the clip before: it ends at 74.
  expect((await core.waitFor('drums.addClip')).args).toEqual({
    trackId: 't5',
    start: 74,
    length: 6,
  });
});

test('a new drum clip opens its grid whether its reply or its song event comes first', async ({
  page,
  core,
}) => {
  const place = { start: 144, pxPerBeat: 15.5, cursor: 144 };
  await openApp(page, core, { place });
  const grid = page.locator('.drums');
  const mixer = page.getByRole('region', { name: 'Mixer' });
  const newClips = page.locator('[data-track-id="t5"][data-clip-id]');
  const before = await newClips.count();
  const at = async () => [await beatX(page, 161, place), await laneY(page, 3, 50)] as const;

  // The reply first, the song event with the new clip 300 ms after it.
  core.holdSongEvents(true);
  await page.mouse.dblclick(...(await at()));
  await core.waitFor('drums.addClip');
  await page.waitForTimeout(300);
  core.holdSongEvents(false);
  await expect(newClips).toHaveCount(before + 1);
  await expect(grid).toBeVisible();

  // The clip really goes (undo): the grid closes, the mixer is back.
  await page.keyboard.press('Control+z');
  await expect(newClips).toHaveCount(before);
  await expect(grid).toHaveCount(0);
  await expect(mixer).toBeVisible();

  // The song event first, the reply after it.
  core.holdReplies(true);
  await page.mouse.dblclick(...(await at()));
  await core.waitFor('drums.addClip', 2);
  await expect(newClips).toHaveCount(before + 1);
  core.holdReplies(false);
  await expect(grid).toBeVisible();
});

test('the grid of a new clip fills its window, also when the clip comes after the reply', async ({
  page,
  core,
}) => {
  const place = { start: 144, pxPerBeat: 15.5, cursor: 144 };
  await openApp(page, core, { place });
  core.holdSongEvents(true);
  await page.mouse.dblclick(await beatX(page, 161, place), await laneY(page, 3, 50));
  await core.waitFor('drums.addClip');
  await page.waitForTimeout(200);
  core.holdSongEvents(false);
  /** What is free beside the columns and below the rows of the grid, in px. */
  const free = async () => {
    const cell = (await page.locator('.dcell[data-drum="ride"]').last().boundingBox())!;
    const box = (await page.locator('.dscroll').boundingBox())!;
    return {
      right: box.x + box.width - (cell.x + cell.width),
      bottom: box.y + box.height - (cell.y + cell.height),
    };
  };
  await expect(page.locator('.drums')).toBeVisible();
  await expect.poll(async () => (await free()).right).toBeLessThan(10);
  // Nine rows of whole pixels: less than one is left for each.
  expect((await free()).bottom).toBeLessThan(15);
});

test('a clip clicked before the new drum clip is there stays chosen, and no grid opens over it', async ({
  page,
  core,
}) => {
  // The end of the song in view: RHYTHM still has a clip there, and DRUMS has room after it.
  const place = { start: 128, pxPerBeat: 15.5, cursor: 144 };
  await openApp(page, core, { place });
  const newClips = page.locator('[data-track-id="t5"][data-clip-id]');
  const before = await newClips.count();
  core.holdCommand('drums.addClip', true);
  await page.mouse.dblclick(await beatX(page, 161, place), await laneY(page, 3, 50));
  await core.waitFor('drums.addClip');
  await page.mouse.click(await beatX(page, 140, place), await laneY(page, 0, 20));
  const chosen = page.locator('.lanes .clip.sel');
  await expect(chosen).toHaveCount(1);
  const id = await chosen.getAttribute('data-clip-id');
  core.holdCommand('drums.addClip', false);
  await expect(newClips).toHaveCount(before + 1);
  await page.waitForTimeout(300);
  await expect(page.locator('.drums')).toHaveCount(0);
  await expect(chosen).toHaveCount(1);
  await expect(chosen).toHaveAttribute('data-clip-id', id!);
});

test('Delete in the open drum grid removes the focused hit, never the clip', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const clip = clipAt(core, 88);
  // A hit right on a 1/16 line, alone in its cell.
  const note = clip.notes.find(
    (n) =>
      Number.isInteger(n.beat / 0.25) &&
      clip.notes.filter((m) => m.drum === n.drum && Math.abs(m.beat - n.beat) < 0.125).length === 1,
  );
  if (!note) throw new Error('no hit');
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  const grid = page.locator('.drums');
  await expect(grid).toBeVisible();
  // Walk the keyboard focus from the first cell to the hit (1/16 columns).
  await grid.locator('.dgrid').focus();
  for (let i = 0; i < DRUM_IDS.indexOf(note.drum); i++) await page.keyboard.press('ArrowDown');
  for (let i = 0; i < note.beat / 0.25; i++) await page.keyboard.press('ArrowRight');
  const cell = grid.locator(`[data-drum="${note.drum}"][data-col="${note.beat / 0.25}"]`);
  await expect(cell).toHaveClass(/focus/);
  await page.keyboard.press('Delete');
  expect((await core.waitFor('drums.removeNote')).args).toEqual({
    clipId: clip.id,
    noteId: note.id,
  });
  await expect(cell).toHaveAttribute('data-velocity', '');
  // An empty cell, a button of the grid, or no focus at all: nothing to delete.
  await page.keyboard.press('Backspace');
  await grid.getByRole('button', { name: '1/16' }).click();
  await page.keyboard.press('Delete');
  await grid.locator('.hint').click();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(300);
  expect(core.edits().map((c) => c.name)).toEqual(['drums.removeNote']);
  await expect(grid).toBeVisible();
});

// The drums of a whole record are one clip of hundreds of bars, tens of thousands of cells.
test('a clip as long as a song: only what is in sight is drawn, and all of it can be reached', async ({
  page,
  core,
}) => {
  const bars = 279;
  const drums = core.song.tracks.find((t) => t.id === 't5')!;
  const notes = Array.from({ length: bars * 4 }, (_, i) => {
    return { id: `k${i}`, beat: i, drum: 'kick' as const, velocity: 100 };
  });
  drums.clips = [{ id: 'long', kind: 'drums', name: 'A song', start: 64, length: bars * 4, notes }];
  await openApp(page, core);
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  const grid = page.locator('.drums .dgrid');
  const cell = (drum: string, col: number) =>
    grid.locator(`[data-drum="${drum}"][data-col="${col}"]`);
  await expect(cell('kick', 4)).toHaveAttribute('data-velocity', '100');
  expect(await grid.locator('.dcell').count()).toBeLessThan(9 * 300);
  await expect(grid).toHaveAttribute('aria-colcount', String(bars * 16 + 1));

  // To the end with the wheel or the bar: the last column is there, in its place and usable.
  const last = bars * 16 - 1;
  await page.locator('.drums .dscroll').evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await expect(cell('kick', last - 3)).toHaveAttribute('data-velocity', '100');
  expect(await grid.locator('.dcell').count()).toBeLessThan(9 * 300);
  const at = (await cell('ride', last).boundingBox())!;
  const frame = (await page.locator('.drums .dscroll').boundingBox())!;
  expect(at.x + at.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
  // The names of the drums stay at the left, each beside its own row.
  const labels = await grid
    .locator('.dlabel')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((b) => [b.x, b.y]));
  // At the left of what shows, inside its 3 px border: all at one x they are out of sight, too.
  for (const [x] of labels) expect(x).toBeCloseTo(frame.x + 3, 0);
  expect(labels.at(-1)![1]).toBeCloseTo(at.y, 0);
  // So does the number of a bar whose beginning is out of sight, until the next one takes its place.
  await page.locator('.drums .dscroll').evaluate((el) => (el.scrollLeft = 20.5 * 16 * 16));
  const names = (await grid.locator('.dlabel').first().boundingBox())!;
  await expect
    .poll(() =>
      grid.locator('.dbar span').evaluateAll(
        (els, edge) =>
          els
            .map((el) => ({ bar: el.textContent, x: el.getBoundingClientRect().x }))
            .filter(({ x }) => x >= edge)
            .map(({ bar }) => bar)[0],
        names.x + names.width - 1,
      ),
    )
    // The clip starts at bar 17.
    .toBe('37');
  await page.locator('.drums .dscroll').evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await cell('ride', last).click();
  expect((await core.waitFor('drums.addNote')).args).toMatchObject({
    clipId: 'long',
    beat: last / 4,
    drum: 'ride',
  });

  // The arrows take the cell they walk to into sight.
  await page.locator('.drums .dscroll').evaluate((el) => (el.scrollLeft = 0));
  await expect(cell('kick', 0)).toBeVisible();
  await grid.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(cell('ride', last - 1)).toHaveClass(/focus/);
  await expect(cell('ride', last - 1)).toBeInViewport();
});

test('Esc while a hit is held for its loudness puts it back; the grid stays open', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  const grid = page.locator('.drums');
  const hit = grid.locator('.dcell[aria-selected="true"]').first();
  const before = await hit.getAttribute('data-velocity');
  const box = (await hit.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 30, { steps: 5 });
  await expect(hit).not.toHaveAttribute('data-velocity', before!);
  await page.keyboard.press('Escape');
  await expect(hit).toHaveAttribute('data-velocity', before!);
  await page.mouse.move(x, y + 40, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  // Its loudness stayed, and it was no click either: that takes a hit out.
  expect(core.edits()).toEqual([]);
  await expect(grid).toBeVisible();
});

// The clip open in the grid is the chosen one, and Delete in there is about a hit: the clip stays.
// CUT and DELETE in its menu looked as if they could take it, did nothing and said nothing; CUT
// copied it.
test.describe('the clip open in the drum grid stays', () => {
  const menu = (page: Page) => page.getByRole('menu', { name: 'Edit' });
  const row = (page: Page, name: string) =>
    menu(page).getByRole('menuitem', { name: new RegExp(`^${name}\\b`) });
  const openMenu = async (page: Page) => {
    await page.mouse.click(await beatX(page, 88), await laneY(page, 3, 50), { button: 'right' });
    await expect(menu(page)).toBeVisible();
  };
  const openGrid = async (page: Page) => {
    await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
    await expect(page.locator('.drums')).toBeVisible();
  };

  test('CUT and DELETE in its menu are grey, and one line says why', async ({ page, core }) => {
    await openApp(page, core);
    await openGrid(page);
    await openMenu(page);
    for (const name of ['CUT', 'DELETE']) {
      await expect(row(page, name)).toBeDisabled();
      await expect(row(page, name)).toHaveAccessibleDescription(
        'Open in the drum grid: close the grid first',
      );
    }
    for (const name of ['COPY', 'DUPLICATE', 'SPLIT']) await expect(row(page, name)).toBeEnabled();
    await expect(menu(page).locator('.why')).toHaveCount(1);
    await page.keyboard.press('Escape');

    // With the grid closed it goes as any other clip.
    await page.locator('.drums').getByRole('button', { name: 'Close' }).click();
    await openMenu(page);
    await expect(menu(page).locator('.why')).toHaveCount(0);
    await row(page, 'DELETE').click();
    expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c419'] });
  });

  test('Delete and Ctrl+X say so, and Ctrl+X does not copy it', async ({ page, core }) => {
    await openApp(page, core);
    await openGrid(page);
    const word = page.locator('.notice');
    for (const key of ['Delete', 'Control+x']) {
      await page.keyboard.press(key);
      await expect(word).toHaveText(
        `${clipAt(core, 88).name} stays: it is open in the drum grid · ESC closes it`,
      );
    }
    await page.waitForTimeout(200);
    expect(core.edits()).toEqual([]);
    await openMenu(page);
    await expect(row(page, 'PASTE')).toBeDisabled();
  });

  test('the clips chosen with it go, by Delete as by Ctrl+X', async ({ page, core }) => {
    await openApp(page, core);
    await openGrid(page);
    const other = page.locator('.lanes .clip[data-clip-id="c418"]');
    const chooseBoth = async () => {
      await page.mouse.click(await beatX(page, 82), await laneY(page, 3, 18));
      await page.keyboard.down('Shift');
      await page.mouse.click(await beatX(page, 100), await laneY(page, 3, 18));
      await page.keyboard.up('Shift');
      await expect(page.locator('.lanes .clip.sel')).toHaveCount(2);
    };
    await chooseBoth();
    await page.keyboard.press('Delete');
    expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c418'] });
    await expect(page.locator('.notice')).toContainText('open in the drum grid');
    await expect(page.locator('.drums')).toBeVisible();

    await page.keyboard.press('Control+z');
    await expect(other).toBeVisible();
    await chooseBoth();
    await page.keyboard.press('Control+x');
    expect((await core.waitFor('clip.delete', 2)).args).toEqual({ clipIds: ['c418'] });
    // Only what went was copied: a paste does not make a second one of the open clip.
    await page.keyboard.press('Control+v');
    const paste = await core.waitFor('clip.paste');
    expect(JSON.stringify(paste.args)).not.toContain('c419');
    expect((paste.args.clips as unknown[]).length).toBe(1);
  });
});

test('the bars above the grid have the numbers of the song, and its lines', async ({
  page,
  core,
}) => {
  const drums = core.song.tracks.find((t) => t.id === 't5')!;
  const [first] = drums.clips;
  // One starts on the third beat of bar 17.
  drums.clips = [{ ...first!, id: 'late', start: 66, length: 18, notes: [] } as DrumClip];
  await openApp(page, core);
  await page.mouse.dblclick(await beatX(page, 70), await laneY(page, 3, 50));
  const bars = page.locator('.dbar');
  await expect(bars).toHaveText(['17', '18', '19', '20', '21']);
  // Bar 18 begins eight sixteenths after the clip, where the line is.
  const x = async (sel: string) => (await page.locator(sel).first().boundingBox())!.x;
  const begins = (await bars.nth(1).boundingBox())!.x;
  expect(begins).toBeCloseTo(await x('.dcell[data-drum="kick"][data-col="8"]'), 0);
  await expect(page.locator('.dcell[data-drum="kick"][data-col="7"]')).toHaveClass(/ bar/);
  await expect(page.locator('.dcell[data-drum="kick"][data-col="15"]')).not.toHaveClass(/ bar/);
});
