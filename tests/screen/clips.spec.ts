import type { Page } from '@playwright/test';
import { beatX, charShows, drag, expect, gapBetween, laneY, openApp, test } from './helpers.ts';

const BAR = 20;
const BODY = 50;

test.describe('clip editing by mouse', () => {
  test('move a clip by its top bar along its track (snapped)', async ({ page, core }) => {
    await openApp(page, core);
    // Grid 1/4: a drop 5 px (a third of a beat) past beat 108 lands on 108.
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+2');
    await expect(page.locator('.status')).toContainText('GRID 1/4');
    const y = await laneY(page, 2, BAR);
    await drag(page, [await beatX(page, 104), y], [(await beatX(page, 108)) + 5, y]);
    const cmd = await core.waitFor('clip.move');
    expect(cmd.args).toEqual({ clipIds: ['c180'], delta: 4 });
    const clip = page.locator('[data-clip-id="c180"]');
    await expect
      .poll(async () => Math.round((await clip.boundingBox())?.x ?? 0))
      .toBe(Math.round(await beatX(page, 100)) - 2);
    expect(core.edits().filter((c) => c.name === 'clip.move')).toHaveLength(1);
  });

  test('move a clip onto another track', async ({ page, core }) => {
    await openApp(page, core);
    const x = await beatX(page, 120);
    await drag(page, [x, await laneY(page, 2, BAR)], [x, await laneY(page, 1, BAR)]);
    const cmd = await core.waitFor('clip.move');
    expect(cmd.args).toEqual({ clipIds: ['c505'], delta: 0, toTrackId: 't3' });
    await expect(page.locator('[data-lane="t3"] [data-clip-id="c505"]')).toBeVisible();
  });

  test('a drum clip cannot be dropped on an audio track', async ({ page, core }) => {
    await openApp(page, core);
    const x = await beatX(page, 88);
    await drag(page, [x, await laneY(page, 3, BAR)], [x, await laneY(page, 2, BAR)]);
    await page.waitForTimeout(300);
    expect(core.edits()).toEqual([]);
  });

  test('trim the start and the end edge', async ({ page, core }) => {
    await openApp(page, core);
    const y = await laneY(page, 2, BODY);
    await drag(page, [(await beatX(page, 96)) + 4, y], [(await beatX(page, 98)) + 4, y]);
    expect((await core.waitFor('clip.trim')).args).toEqual({
      clipId: 'c180',
      edge: 'start',
      to: 98,
    });
    await drag(page, [(await beatX(page, 112)) - 4, y], [(await beatX(page, 110)) - 4, y]);
    expect((await core.waitFor('clip.trim', 2)).args).toEqual({
      clipId: 'c180',
      edge: 'end',
      to: 110,
    });
    await expect
      .poll(async () =>
        Math.round((await page.locator('[data-clip-id="c180"]').boundingBox())?.width ?? 0),
      )
      .toBe(Math.round(12 * 15.5));
  });

  test('a trim right after a move builds on where the clip shows, before its song event', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+2');
    await expect(page.locator('.status')).toContainText('GRID 1/4');
    const clip = page.locator('[data-clip-id="c180"]');
    const shownAt = async () => {
      const box = await clip.boundingBox();
      return [Math.round(box?.x ?? 0), Math.round(box?.width ?? 0)];
    };
    const at100 = Math.round(await beatX(page, 100)) - 2;
    // A slow event stream: the core has the move, the screen has not heard of it yet.
    core.holdSongEvents(true);
    const bar = await laneY(page, 2, BAR);
    await drag(page, [await beatX(page, 104), bar], [await beatX(page, 108), bar]);
    expect((await core.waitFor('clip.move')).args).toEqual({ clipIds: ['c180'], delta: 4 });
    await expect.poll(shownAt).toEqual([at100, Math.round(16 * 15.5)]);
    const body = await laneY(page, 2, BODY);
    await drag(page, [(await beatX(page, 116)) - 4, body], [(await beatX(page, 112)) - 4, body]);
    expect((await core.waitFor('clip.trim')).args).toEqual({
      clipId: 'c180',
      edge: 'end',
      to: 112,
    });
    await expect.poll(shownAt).toEqual([at100, Math.round(12 * 15.5)]);
    core.holdSongEvents(false);
    const c180 = () => core.song.tracks.flatMap((t) => t.clips).find((c) => c.id === 'c180');
    expect([c180()?.start, c180()?.length]).toEqual([100, 12]);
    await page.waitForTimeout(300);
    expect(await shownAt()).toEqual([at100, Math.round(12 * 15.5)]);
  });

  test('a dropped clip stays in its place while its song event takes 3 s', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const clip = page.locator('[data-clip-id="c180"]');
    const at100 = Math.round(await beatX(page, 100)) - 2;
    const x = async () => Math.round((await clip.boundingBox())?.x ?? 0);
    core.holdSongEvents(true);
    const bar = await laneY(page, 2, BAR);
    await drag(page, [await beatX(page, 104), bar], [await beatX(page, 108), bar]);
    await core.waitFor('clip.move');
    await expect.poll(x).toBe(at100);
    await page.waitForTimeout(3000);
    expect(await x()).toBe(at100);
    core.holdSongEvents(false);
    await page.waitForTimeout(300);
    expect(await x()).toBe(at100);
  });

  test('a dropped move shows once when its song event comes before the reply', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+2');
    await expect(page.locator('.status')).toContainText('GRID 1/4');
    const clip = page.locator('[data-clip-id="c180"]');
    const shownAt = async () => {
      const box = await clip.boundingBox();
      return [Math.round(box?.x ?? 0), Math.round(box?.width ?? 0)];
    };
    const at100 = Math.round(await beatX(page, 100)) - 2;
    // The real core sends the song event, then the reply; a slow reply must not move it twice.
    core.holdReplies(true);
    const bar = await laneY(page, 2, BAR);
    await drag(page, [await beatX(page, 104), bar], [await beatX(page, 108), bar]);
    expect((await core.waitFor('clip.move')).args).toEqual({ clipIds: ['c180'], delta: 4 });
    await page.waitForTimeout(300);
    expect(await shownAt()).toEqual([at100, Math.round(16 * 15.5)]);
    const body = await laneY(page, 2, BODY);
    await drag(page, [(await beatX(page, 116)) - 4, body], [(await beatX(page, 112)) - 4, body]);
    expect((await core.waitFor('clip.trim')).args).toEqual({
      clipId: 'c180',
      edge: 'end',
      to: 112,
    });
    await page.waitForTimeout(300);
    expect(await shownAt()).toEqual([at100, Math.round(12 * 15.5)]);
    core.holdReplies(false);
    await page.waitForTimeout(300);
    expect(await shownAt()).toEqual([at100, Math.round(12 * 15.5)]);
  });

  test('drag across lanes selects time; Ctrl+L loops it', async ({ page, core }) => {
    await openApp(page, core);
    await drag(
      page,
      [await beatX(page, 68), await laneY(page, 2)],
      [await beatX(page, 76), await laneY(page, 3)],
    );
    await expect(page.locator('.selrect')).toHaveCount(2);
    await page.keyboard.press('Control+l');
    expect((await core.waitFor('loop.set')).args).toEqual({ on: true, start: 68, end: 76 });
    await expect
      .poll(async () => Math.round((await page.locator('.loopr').boundingBox())?.x ?? 0))
      .toBe(Math.round(await beatX(page, 68)));
  });

  // A one-bar clip with three takes at the zoom a new song opens with (bars 1–8 across the lanes:
  // about 113 px a bar at 1280 wide, the narrowest window).
  for (const [width, height] of [
    [1280, 720],
    [1570, 824],
  ] as const) {
    test(`the take switch stays on a one-bar clip, selected or not, at ${width}x${height}`, async ({
      page,
      core,
    }) => {
      await page.setViewportSize({ width, height });
      // VOCALS alone, so its lane is the first one and in view at 720 px high.
      core.song.tracks = core.song.tracks.filter((t) => t.name === 'VOCALS');
      const vocals = core.song.tracks[0]!;
      vocals.clips = vocals.clips.filter((c) => c.id === 'c990');
      Object.assign(vocals.clips[0]!, { start: 0, length: 4 });
      core.song.session.loop = { on: false, start: 0, end: 16 };
      await openApp(page, core, { place: null });
      const clip = page.locator('[data-clip-id="c990"]');
      const badge = clip.locator('.takebadge');
      /** The whole switch inside the clip, and a click on its middle lands on it. */
      const reachable = async () => {
        const c = (await clip.boundingBox())!;
        const b = (await badge.boundingBox())!;
        const hit = await badge.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return top !== null && el.contains(top);
        });
        return { inside: b.x >= c.x + 3 && b.x + b.width <= c.x + c.width - 3, hit };
      };
      const bar = (await clip.boundingBox())!.width;
      expect(bar).toBeGreaterThan(100);
      expect(bar).toBeLessThan(160);
      await expect(badge).toHaveText('TAKE 3/3');
      expect(await reachable()).toEqual({ inside: true, hit: true });

      // Selected (a click on its top bar): SELECTED · and the repeat grip take room too.
      await clip.locator('.cbar').click({ position: { x: 8, y: 9 } });
      await expect(clip).toHaveClass(/sel/);
      await expect(clip.locator('[data-repeat-grip]')).toBeVisible();
      expect(await reachable()).toEqual({ inside: true, hit: true });
      // The name beside it is cut plainly: no "TAKE 3" of its own (it names the take the clip
      // was born with; the switch says which take plays).
      await expect(clip.locator('.tl-take')).toHaveCount(0);
      await badge.click();
      expect((await core.waitFor('clip.setTake')).args).toEqual({ clipId: 'c990', take: 0 });
      await expect(badge).toHaveText('TAKE 1/3');
    });
  }

  test('a cut clip name keeps its take number, selected or not', async ({ page, core }) => {
    // A 2-beat take at the zoom a new song opens with at 1440x900 (about 33 px a beat), and a
    // one-bar take beside it that gets selected (SELECTED · and the repeat grip take room too).
    await page.setViewportSize({ width: 1440, height: 900 });
    core.song.tracks = core.song.tracks.filter((t) => t.name === 'VOCALS');
    const vocals = core.song.tracks[0]!;
    const base = vocals.clips.find((c) => c.id === 'c990')!;
    const single = (id: string, name: string, start: number, length: number) => {
      const clip = { ...structuredClone(base), id, name, start, length };
      if (clip.kind === 'audio')
        Object.assign(clip, { takes: clip.takes.slice(0, 1), activeTake: 0 });
      return clip;
    };
    vocals.clips = [single('c991', 'AUDIO take 1', 0, 2), single('c992', 'AUDIO take 2', 8, 4)];
    core.song.session.loop = { on: false, start: 0, end: 16 };
    await openApp(page, core, { place: null });
    const width = (await page.locator('[data-clip-id="c991"]').boundingBox())!.width;
    expect(Math.abs(width - 66)).toBeLessThan(3);
    // "AUDIO TAKE" lost the one thing that tells the takes apart.
    expect(await charShows(page, '[data-clip-id="c991"] .cbar', '1', { hit: true })).toBe(true);
    // The name's own letters are lower case ("take 1"); the bar shows them in capitals.
    expect(await gapBetween(page, '[data-clip-id="c991"] .cbar', 'e', '1')).toBeGreaterThan(2);
    await page.locator('[data-clip-id="c992"] .cbar').click({ position: { x: 8, y: 9 } });
    await expect(page.locator('[data-clip-id="c992"]')).toHaveClass(/sel/);
    await expect(page.locator('[data-clip-id="c992"] [data-repeat-grip]')).toBeVisible();
    expect(await charShows(page, '[data-clip-id="c992"] .cbar', '2', { hit: true })).toBe(true);
  });

  test('take badge cycles the takes', async ({ page, core }) => {
    await openApp(page, core);
    const badge = page.locator('[data-clip-id="c990"] .takebadge');
    await expect(badge).toHaveText('TAKE 3/3');
    await badge.click();
    expect((await core.waitFor('clip.setTake')).args).toEqual({ clipId: 'c990', take: 0 });
    await expect(badge).toHaveText('TAKE 1/3');
    expect(core.edits().map((c) => c.name)).toEqual(['clip.setTake']);
  });
});

test.describe('keys', () => {
  test('Space plays from the cursor and stops; F9 records from it', async ({ page, core }) => {
    core.song.session.loop.on = false;
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 80), await laneY(page, 2));
    await page.keyboard.press('Space');
    expect((await core.waitFor('transport.play')).args).toEqual({ from: 80 });
    await expect(page.locator('.t-play')).toHaveText('■ STOP');
    await page.keyboard.press('Space');
    await core.waitFor('transport.stop');
    await expect(page.locator('.t-play')).toHaveText('▶ PLAY');
    await page.keyboard.press('F9');
    expect((await core.waitFor('transport.record')).args).toEqual({ from: 80 });
    await expect(page.locator('.t-rec')).toContainText(/take 4/i);
  });

  test('with the loop on, F9 and REC record from the loop start', async ({ page, core }) => {
    await openApp(page, core);
    expect(core.song.session.loop).toMatchObject({ on: true, start: 120 });
    await page.mouse.click(await beatX(page, 80), await laneY(page, 2));
    await page.keyboard.press('F9');
    expect((await core.waitFor('transport.record')).args).toEqual({ from: 120 });
    await expect(page.locator('.t-rec')).toContainText(/take 4/i);
    await page.keyboard.press('F9');
    await core.waitFor('transport.stop');
    await page.getByRole('button', { name: 'Record (F9)' }).click();
    expect((await core.waitFor('transport.record', 2)).args).toEqual({ from: 120 });
  });

  test('Space on a selection plays from its start', async ({ page, core }) => {
    await openApp(page, core);
    await drag(
      page,
      [await beatX(page, 70), await laneY(page, 2)],
      [await beatX(page, 74), await laneY(page, 2)],
    );
    await page.keyboard.press('Space');
    expect((await core.waitFor('transport.play')).args).toEqual({ from: 70 });
  });

  test('Space after clicking a button plays and does not press the button again', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.locator('.hd').first().getByRole('button', { name: 'Mute RHYTHM' }).click();
    await core.waitFor('track.mute');
    await page.keyboard.press('Space');
    await core.waitFor('transport.play');
    await page.waitForTimeout(250);
    expect(core.edits().map((c) => c.name)).toEqual(['track.mute', 'transport.play']);
  });

  test('Ctrl+E splits the selected clip at the cursor, Ctrl+D duplicates it', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 100), await laneY(page, 2, BODY));
    await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);
    await page.keyboard.press('Control+e');
    expect((await core.waitFor('clip.split')).args).toEqual({ at: 100, clipIds: ['c180'] });
    await page.keyboard.press('Control+d');
    expect((await core.waitFor('clip.duplicate')).args).toEqual({ clipIds: ['c180'] });
  });

  test('Ctrl+D selects the copy even when its reply comes before the song event', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 100), await laneY(page, 2, BAR));
    await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);
    const ids = () => new Set(core.song.tracks.flatMap((t) => t.clips.map((c) => c.id)));
    const before = ids();
    core.holdSongEvents(true);
    await page.keyboard.press('Control+d');
    await core.waitFor('clip.duplicate');
    await page.waitForTimeout(300);
    core.holdSongEvents(false);
    const copy = [...ids()].find((id) => !before.has(id));
    await expect(page.locator(`[data-clip-id="${copy}"]`)).toHaveClass(/sel/);
    await expect(page.locator('[data-clip-id="c180"]')).not.toHaveClass(/sel/);
  });

  test('Ctrl+J joins clips picked with Shift; Delete deletes; Ctrl+Z and Ctrl+Shift+Z', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 100), await laneY(page, 0, BAR));
    await page.keyboard.down('Shift');
    await page.mouse.click(await beatX(page, 112), await laneY(page, 0, BAR));
    await page.keyboard.up('Shift');
    await expect(page.locator('.clip.sel')).toHaveCount(2);
    await page.keyboard.press('Control+j');
    expect((await core.waitFor('clip.join')).args).toEqual({ clipIds: ['c516', 'c512'] });
    await expect(page.locator('[data-clip-id="c512"]')).toHaveCount(0);
    await page.keyboard.press('Delete');
    expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c516'] });
    await expect(page.locator('[data-clip-id="c516"]')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await core.waitFor('undo');
    await expect(page.locator('[data-clip-id="c516"]')).toHaveCount(1);
    await page.keyboard.press('Control+Shift+z');
    await core.waitFor('redo');
    await expect(page.locator('[data-clip-id="c516"]')).toHaveCount(0);
  });

  test('Ctrl+E on a time selection splits the range', async ({ page, core }) => {
    await openApp(page, core);
    await drag(
      page,
      [await beatX(page, 100), await laneY(page, 0, BODY)],
      [await beatX(page, 104), await laneY(page, 1, BODY)],
    );
    await page.keyboard.press('Control+e');
    expect((await core.waitFor('range.split')).args).toEqual({
      trackIds: ['t1', 't3'],
      start: 100,
      end: 104,
    });
  });

  test('copy and paste at the cursor on the selected track', async ({ page, core }) => {
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
    await page.keyboard.press('Control+c');
    await page.mouse.click(await beatX(page, 70), await laneY(page, 1));
    await page.keyboard.press('Control+v');
    const cmd = await core.waitFor('clip.paste');
    expect(cmd.args.trackId).toBe('t3');
    expect(cmd.args.at).toBe(70);
    expect(cmd.args.clips).toHaveLength(1);
    expect(cmd.args.clips[0]).toMatchObject({ id: 'c180', start: 0, length: 16 });
  });

  test('a copied clip is not pasted into another song', async ({ page, core }) => {
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 104), await laneY(page, 2, BAR));
    await page.keyboard.press('Control+c');
    await page.locator('.songname').click();
    await page.getByRole('menuitem', { name: 'Open song' }).click();
    await page.getByRole('menuitem', { name: 'Second Song' }).click();
    await expect(page.locator('.songname')).toContainText('SECOND SONG');
    await page.mouse.click(await beatX(page, 70), await laneY(page, 1));
    await page.keyboard.press('Control+v');
    await page.waitForTimeout(300);
    // Its takes are files of the first song's folder; the second song has no such recordings.
    expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
  });

  test('Ctrl+X copies and deletes the selected clip; Ctrl+V puts it back at the cursor', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.mouse.click(await beatX(page, 120), await laneY(page, 2, BAR));
    await page.keyboard.press('Control+x');
    expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c505'] });
    await expect(page.locator('[data-clip-id="c505"]')).toHaveCount(0);
    await page.mouse.click(await beatX(page, 128), await laneY(page, 2));
    await page.keyboard.press('Control+v');
    const paste = await core.waitFor('clip.paste');
    expect(paste.args).toMatchObject({ trackId: 't24', at: 128 });
    expect(paste.args.clips[0]).toMatchObject({ start: 0, length: 16 });
  });

  test('Ctrl+X on a stretch of time cuts that, whatever is clicked while the core copies it', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const y = await laneY(page, 2);
    await drag(page, [await beatX(page, 98), y], [await beatX(page, 106), y]);
    await expect(page.locator('.selrect').first()).toBeVisible();
    core.holdCommand('range.copy', true);
    await page.keyboard.press('Control+x');
    await core.waitFor('range.copy');
    await page.mouse.click(await beatX(page, 70), await laneY(page, 0, BAR));
    await expect(page.locator('[data-clip-id="c535"]')).toHaveClass(/sel/);
    core.holdCommand('range.copy', false);
    await expect
      .poll(() => core.edits().map((c) => [c.name, c.args]))
      .toEqual([['range.delete', { trackIds: ['t24'], start: 98, end: 106 }]]);
    await page.waitForTimeout(300);
    expect(core.edits()).toHaveLength(1);
    await expect(page.locator('[data-clip-id="c535"]')).toHaveClass(/sel/);
  });

  test('Z zooms to the selection', async ({ page, core }) => {
    await openApp(page, core);
    // Inside the clip, clear of its 12 px edge zones (a press on an edge would trim).
    await drag(
      page,
      [await beatX(page, 98), await laneY(page, 2)],
      [await beatX(page, 106), await laneY(page, 2)],
    );
    await page.keyboard.press('KeyZ');
    const lanes = await page.locator('.lanes').boundingBox();
    // Eight beats now fill (most of) the lanes.
    await expect
      .poll(async () => (await page.locator('[data-clip-id="c180"]').boundingBox())?.width ?? 0)
      .toBeGreaterThan((lanes?.width ?? 0) * 1.6);
    expect(core.edits()).toEqual([]);
  });

  test('zoom, grid and snap keys change the view, not the song', async ({ page, core }) => {
    await openApp(page, core);
    const width = async () =>
      (await page.locator('[data-clip-id="c180"]').boundingBox())?.width ?? 0;
    const before = await width();
    await page.keyboard.press('Equal');
    await expect.poll(width).toBeGreaterThan(before * 1.4);
    await page.keyboard.press('Minus');
    await expect.poll(async () => Math.round(await width())).toBe(Math.round(before));
    await page.keyboard.press('KeyW');
    await expect.poll(width).toBeLessThan(before);
    await page.keyboard.press('Control+1');
    await expect(page.locator('.status')).toContainText('GRID 1/32');
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+2');
    await expect(page.locator('.status')).toContainText('GRID 1/8');
    await page.keyboard.press('Control+4');
    await expect(page.locator('.status')).toContainText('SNAP OFF');
    await page.keyboard.press('Home');
    await expect(page.locator('.t-pos b')).toHaveText('1.1.1');
    expect(core.edits()).toEqual([]);
  });
});

// A command that chooses what it made can take a while: a join writes new audio. The player goes on
// meanwhile, and the next Delete is about the clip that was clicked, not about what just arrived.
test.describe('an answer that comes late', () => {
  const clipOf = (page: Page, id: string) => page.locator(`.lanes [data-clip-id="${id}"]`);
  const click = async (page: Page, id: string, beat: number, row: number) => {
    await page.mouse.click(await beatX(page, beat), await laneY(page, row, BAR));
    await expect(clipOf(page, id)).toHaveClass(/sel/);
  };
  /** c180 and c505, the two clips of LEAD. */
  const clickBoth = async (page: Page) => {
    await click(page, 'c180', 98, 2);
    await page.keyboard.down('Shift');
    await click(page, 'c505', 125, 2);
    await page.keyboard.up('Shift');
  };
  const chooseTime = async (page: Page) => {
    const y = await laneY(page, 2, BODY);
    await drag(page, [await beatX(page, 100), y], [await beatX(page, 104), y]);
    await expect(page.locator('.selrect')).toBeVisible();
  };

  for (const [what, command, keys, choose] of [
    ['a join', 'clip.join', 'Control+j', clickBoth],
    ['a copy', 'clip.duplicate', 'Control+d', (page: Page) => click(page, 'c180', 98, 2)],
    ['a copy of time', 'range.duplicate', 'Control+d', chooseTime],
  ] as const)
    test(`${what} leaves the clip clicked meanwhile chosen`, async ({ page, core }) => {
      await openApp(page, core);
      await choose(page);
      core.holdCommand(command, true);
      await page.keyboard.press(keys);
      await core.waitFor(command);
      await click(page, 'c535', 70, 0);
      const rev = core.rev;
      core.holdCommand(command, false);
      await expect.poll(() => core.rev).toBeGreaterThan(rev);
      await page.waitForTimeout(300);
      await expect(page.locator('.lanes .clip.sel')).toHaveCount(1);
      await expect(page.locator('.selrect')).toHaveCount(0);
      await page.keyboard.press('Delete');
      expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c535'] });
    });

  test('a copy does not change the clip that an open menu is about', async ({ page, core }) => {
    await openApp(page, core);
    await click(page, 'c180', 98, 2);
    core.holdCommand('clip.duplicate', true);
    await page.keyboard.press('Control+d');
    await core.waitFor('clip.duplicate');
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'Edit' });
    await expect(menu).toBeVisible();
    const rev = core.rev;
    core.holdCommand('clip.duplicate', false);
    await expect.poll(() => core.rev).toBeGreaterThan(rev);
    await page.waitForTimeout(300);
    await menu.getByRole('menuitem', { name: /^DELETE/ }).click();
    expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c180'] });
  });

  test('with nothing chosen meanwhile the new clip is the chosen one', async ({ page, core }) => {
    await openApp(page, core);
    await clickBoth(page);
    // The song without the second clip comes first, then the answer.
    core.holdReplies(true);
    await page.keyboard.press('Control+j');
    await expect(clipOf(page, 'c505')).toHaveCount(0);
    core.holdReplies(false);
    await expect(page.locator('.lanes .clip.sel')).toHaveCount(1);
    await page.keyboard.press('Control+d');
    await core.waitFor('clip.duplicate');
    await expect(clipOf(page, 'c180')).not.toHaveClass(/sel/);
    await expect(page.locator('.lanes .clip.sel')).toHaveCount(1);
  });
});
