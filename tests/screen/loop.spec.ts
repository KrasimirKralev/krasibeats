import { beatX, drag, expect, laneY, openApp, test } from './helpers.ts';

/** Screen y of the middle of the ruler. */
const rulerY = async (page: import('@playwright/test').Page) => {
  const box = await page.locator('.ruler').boundingBox();
  if (!box) throw new Error('no ruler');
  return box.y + box.height / 2;
};

test('the LOOP button and L toggle the loop, or loop the time selection', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const button = page.getByRole('button', { name: 'Loop (L)' });
  // The fixture's loop is on (bars 31-32): the button is lit.
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('KeyL');
  expect((await core.waitFor('loop.set')).args).toEqual({ on: false });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  expect((await core.waitFor('loop.set', 2)).args).toEqual({ on: true });
  await expect(button).toHaveAttribute('aria-pressed', 'true');

  await drag(
    page,
    [await beatX(page, 70), await laneY(page, 2)],
    [await beatX(page, 74), await laneY(page, 2)],
  );
  await page.keyboard.press('KeyL');
  expect((await core.waitFor('loop.set', 3)).args).toEqual({ on: true, start: 70, end: 74 });

  // Enter on the focused button toggles it; Esc first drops the selection.
  await button.focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('loop.set', 4)).args).toEqual({ on: false });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
});

/** Waits until the screen shows the loop brace starting at this beat (the default view). */
const braceAt = async (page: import('@playwright/test').Page, beat: number) => {
  const brace = page.locator('.loopr');
  await expect
    .poll(async () => Math.round((await brace.boundingBox())?.x ?? 0))
    .toBe(Math.round(await beatX(page, beat)));
};

test('L on a looped clip stops the loop, again loops it; another clip moves it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const button = page.getByRole('button', { name: 'Loop (L)' });
  const loops = () => core.edits().filter((c) => c.name === 'loop.set').length;
  const next = async () => (await core.waitFor('loop.set', loops() + 1)).args;
  // c180 on lane 2: beats 96-112. The fixture's loop is on, bars 31-32.
  await page.mouse.click(await beatX(page, 100), await laneY(page, 2, 20));
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);

  let sent = next();
  await page.keyboard.press('KeyL');
  expect(await sent).toEqual({ on: true, start: 96, end: 112 });
  await braceAt(page, 96);
  sent = next();
  await page.keyboard.press('KeyL');
  expect(await sent).toEqual({ on: false });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  sent = next();
  await page.keyboard.press('KeyL');
  expect(await sent).toEqual({ on: true, start: 96, end: 112 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');

  // The LOOP button does the same; the clip stays selected.
  sent = next();
  await button.click();
  expect(await sent).toEqual({ on: false });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  sent = next();
  await button.click();
  expect(await sent).toEqual({ on: true, start: 96, end: 112 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');

  // Another clip selected while the loop plays the first: L moves the loop there, still on.
  const other = core.song.tracks[0]?.clips.find((c) => c.start <= 100 && c.start + c.length > 100);
  if (!other) throw new Error('no clip on lane 0 at beat 100');
  await page.mouse.click(await beatX(page, 100), await laneY(page, 0, 20));
  await expect(page.locator(`[data-clip-id="${other.id}"]`)).toHaveClass(/sel/);
  sent = next();
  await page.keyboard.press('KeyL');
  const end = other.start + other.length;
  expect(await sent).toEqual({ on: true, start: other.start, end });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
});

test('L on a time selection the loop plays stops it; a third L loops it again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const button = page.getByRole('button', { name: 'Loop (L)' });
  await drag(
    page,
    [await beatX(page, 70), await laneY(page, 2)],
    [await beatX(page, 74), await laneY(page, 2)],
  );
  await page.keyboard.press('KeyL');
  expect((await core.waitFor('loop.set')).args).toEqual({ on: true, start: 70, end: 74 });
  await braceAt(page, 70);
  await page.keyboard.press('KeyL');
  expect((await core.waitFor('loop.set', 2)).args).toEqual({ on: false });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('KeyL');
  expect((await core.waitFor('loop.set', 3)).args).toEqual({ on: true, start: 70, end: 74 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
});

test('with no loop, L loops the 4 bars from the bar under the cursor; not while typing', async ({
  page,
  core,
}) => {
  core.song.session.loop = { on: false, start: 0, end: 0 };
  await openApp(page, core);
  // The ruler places the cursor on beat 98, in bar 25 (beats 96-100).
  await page.mouse.click(await beatX(page, 98), await rulerY(page));
  await page.keyboard.press('KeyL');
  expect((await core.waitFor('loop.set')).args).toEqual({ on: true, start: 96, end: 112 });
  await expect(page.getByRole('button', { name: 'Loop (L)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.keyboard.press('Control+k');
  const input = page.getByRole('textbox', { name: 'Tell the agent' });
  await input.pressSequentially('loop it');
  await expect(input).toHaveValue('loop it');
  await page.waitForTimeout(200);
  expect(core.edits().filter((c) => c.name === 'loop.set')).toHaveLength(1);
});

test('a ruler drag makes the loop, with a live brace; a click only moves the cursor', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const y = await rulerY(page);
  const pos = page.locator('.t-pos b');
  await expect(pos).toHaveText('25.1.1');
  const brace = page.locator('.loopr');
  await page.mouse.move(await beatX(page, 70), y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(await beatX(page, 70 + i), y);
  // The brace follows before anything is sent.
  await expect
    .poll(async () => Math.round((await brace.boundingBox())?.x ?? 0))
    .toBe(Math.round(await beatX(page, 70)));
  expect(core.edits()).toEqual([]);
  await page.mouse.up();
  expect((await core.waitFor('loop.set')).args).toEqual({ on: true, start: 70, end: 78 });
  // The drag did not also place the cursor.
  await expect(pos).toHaveText('25.1.1');

  // A press that moves 3 px is a click: the cursor moves, the loop stays.
  await page.mouse.move(await beatX(page, 90), y);
  await page.mouse.down();
  await page.mouse.move((await beatX(page, 90)) + 3, y);
  await page.mouse.up();
  await expect(pos).toHaveText(/^23\.3\./);
  await page.waitForTimeout(200);
  expect(core.edits().filter((c) => c.name === 'loop.set')).toHaveLength(1);
});

test('on a fresh song the loop is off: a drag over its dashed brace makes a new loop', async ({
  page,
  core,
}) => {
  // A new song: the loop is off, its range the default bars 1-4.
  core.song.session.loop = { on: false, start: 0, end: 16 };
  const place = { start: 0, pxPerBeat: 15.5, cursor: 0 };
  await openApp(page, core, { place });
  const y = await rulerY(page);
  const ruler = page.locator('.ruler');
  const brace = page.locator('.loopr');
  await expect(brace).toHaveClass(/off/);
  // Over an off brace the ruler keeps the cursor it has elsewhere, not grab or resize.
  await page.mouse.move(await beatX(page, 40, place), y);
  const plain = await ruler.evaluate((el) => getComputedStyle(el).cursor);
  await page.mouse.move(await beatX(page, 8, place), y);
  await expect(ruler).toHaveCSS('cursor', plain);
  await page.mouse.move(await beatX(page, 15.8, place), y);
  await expect(ruler).toHaveCSS('cursor', plain);

  await drag(page, [await beatX(page, 4, place), y], [await beatX(page, 12, place), y]);
  expect((await core.waitFor('loop.set')).args).toEqual({ on: true, start: 4, end: 12 });
  await expect(brace).not.toHaveClass(/off/);
  await expect(page.getByRole('button', { name: 'Loop (L)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['loop.set']);
});

test('Esc cancels a ruler drag: nothing is sent and the cursor stays', async ({ page, core }) => {
  await openApp(page, core);
  const y = await rulerY(page);
  const brace = page.locator('.loopr');
  const before = await brace.boundingBox();
  await page.mouse.move(await beatX(page, 70), y);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, 80), y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.move((await beatX(page, 80)) + 1, y);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
  await expect(page.locator('.t-pos b')).toHaveText('25.1.1');
  expect(Math.round((await brace.boundingBox())?.x ?? 0)).toBe(Math.round(before?.x ?? -1));
});

test('drag the brace to move the loop and its edges to resize it; one loop.set each', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const y = await rulerY(page);
  const brace = page.locator('.loopr');
  const braceX = async () => Math.round((await brace.boundingBox())?.x ?? 0);
  // The fixture's loop is beats 120-128; the body moves it by 4 beats.
  await drag(page, [await beatX(page, 124), y], [await beatX(page, 128), y]);
  expect((await core.waitFor('loop.set')).args).toEqual({ start: 124, end: 132 });
  await expect.poll(braceX).toBe(Math.round(await beatX(page, 124)));
  // 3 px inside the right edge: the end follows the pointer's travel.
  const right = await beatX(page, 132);
  await drag(page, [right - 3, y], [right - 3 + 4 * 15.5, y]);
  expect((await core.waitFor('loop.set', 2)).args).toEqual({ start: 124, end: 136 });
  const left = await beatX(page, 124);
  await drag(page, [left + 3, y], [left + 3 - 2 * 15.5, y]);
  expect((await core.waitFor('loop.set', 3)).args).toEqual({ start: 122, end: 136 });
  await expect.poll(braceX).toBe(Math.round(await beatX(page, 122)));
  // A press on the brace that does not drag is a ruler click: the cursor, no toggle.
  await page.mouse.click(await beatX(page, 130), y);
  await expect(page.locator('.t-pos b')).toHaveText(/^33\.3\./);
  await page.waitForTimeout(200);
  expect(core.edits().filter((c) => c.name === 'loop.set')).toHaveLength(3);
});

test('Esc cancels a brace drag; while recording the refusal puts the brace back', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const y = await rulerY(page);
  const brace = page.locator('.loopr');
  const braceX = async () => Math.round((await brace.boundingBox())?.x ?? 0);
  const home = Math.round(await beatX(page, 120));
  await page.mouse.move(await beatX(page, 124), y);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, 130), y, { steps: 5 });
  await expect.poll(braceX).toBe(Math.round(await beatX(page, 126)));
  await page.keyboard.press('Escape');
  await page.mouse.move((await beatX(page, 130)) + 1, y);
  await page.mouse.up();
  await expect.poll(braceX).toBe(home);
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);

  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(page.locator('.t-rec')).toContainText(/recording/i);
  await drag(page, [await beatX(page, 124), y], [await beatX(page, 128), y]);
  await core.waitFor('loop.set');
  await expect(page.locator('.toast')).toContainText('Stop recording before changing the loop');
  await expect.poll(braceX).toBe(home);
});

// Zoomed out so several 16-beat repeats fit on screen: beats 64-224.
const WIDE = { start: 64, pxPerBeat: 7.75, cursor: 96 };

test('the repeat grip repeats the clip N times in one step; back left or Esc cancels', async ({
  page,
  core,
}) => {
  await openApp(page, core, { place: WIDE });
  // c180 on lane 2: beats 96-112. A click on its top bar selects it.
  await page.mouse.click(await beatX(page, 100, WIDE), await laneY(page, 2, 20));
  const grip = page.locator('[data-clip-id="c180"] [data-repeat-grip]');
  await expect(grip).toBeVisible();
  const g = await grip.boundingBox();
  if (!g) throw new Error('no grip');
  const at: [number, number] = [g.x + g.width / 2, g.y + g.height / 2];
  const ghosts = page.locator('.clip.ghost');

  // Three whole repeats fit up to beat 162; back left of the clip end there are none.
  await page.mouse.move(...at);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, 162, WIDE), at[1], { steps: 8 });
  await expect(ghosts).toHaveCount(3);
  await page.mouse.move(await beatX(page, 108, WIDE), at[1], { steps: 4 });
  await expect(ghosts).toHaveCount(0);
  await page.mouse.up();

  // Esc drops the drag; a move and the release after it send nothing.
  await page.mouse.move(...at);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, 150, WIDE), at[1], { steps: 8 });
  await expect(ghosts).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(ghosts).toHaveCount(0);
  await page.mouse.move((await beatX(page, 150, WIDE)) + 1, at[1]);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
  // Esc dropped only the drag: the clip is still selected.
  await expect(page.locator('[data-clip-id="c180"]')).toHaveClass(/sel/);

  await page.mouse.move(...at);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, 147, WIDE), at[1], { steps: 8 });
  await expect(ghosts).toHaveCount(2);
  await page.mouse.up();
  expect((await core.waitFor('clip.duplicate')).args).toEqual({ clipIds: ['c180'], count: 2 });
  const lane = core.song.tracks[2];
  const starts = lane?.clips.map((c) => c.start).sort((a, b) => a - b) ?? [];
  expect(starts).toEqual(expect.arrayContaining([96, 112, 128]));
  expect(core.edits().map((c) => c.name)).toEqual(['clip.duplicate']);
});

test('a selection of clips repeats as one block, the grip on its last clip', async ({
  page,
  core,
}) => {
  await openApp(page, core, { place: WIDE });
  await page.mouse.click(await beatX(page, 100, WIDE), await laneY(page, 2, 20));
  await page.keyboard.down('Shift');
  await page.mouse.click(await beatX(page, 100, WIDE), await laneY(page, 0, 20));
  await page.keyboard.up('Shift');
  const ids = await page
    .locator('.clip.sel')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.clipId ?? ''));
  expect(ids).toHaveLength(2);
  const clips = core.song.tracks.flatMap((t) => t.clips).filter((c) => ids.includes(c.id));
  const first = Math.min(...clips.map((c) => c.start));
  const last = Math.max(...clips.map((c) => c.start + c.length));
  const lastClip = clips.find((c) => c.start + c.length === last);
  await expect(page.locator('[data-repeat-grip]')).toHaveCount(1);
  const grip = page.locator(`[data-clip-id="${lastClip?.id}"] [data-repeat-grip]`);
  const g = await grip.boundingBox();
  if (!g) throw new Error('no grip');
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, last + (last - first) + 1, WIDE), g.y + 5, { steps: 8 });
  await page.mouse.up();
  const sent = await core.waitFor('clip.duplicate');
  expect(sent.args.count).toBe(1);
  expect([...sent.args.clipIds].sort()).toEqual([...ids].sort());
});
