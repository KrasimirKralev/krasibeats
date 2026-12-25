// Markers on the ruler: K or a double-click on the marker row makes one, a drag moves it, a
// double-click renames it, a right-click or Delete takes it away, a click goes there.
import type { Page } from '@playwright/test';
import { beatX, drag, expect, holdTime, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const MARKERS = [
  { id: 'mk1', beat: 72, name: 'INTRO' },
  { id: 'mk2', beat: 96, name: 'CHORUS' },
];
const flag = (page: Page, name: string) => page.locator('.marker').filter({ hasText: name });
const box = (page: Page) => page.getByRole('textbox', { name: 'Marker name' });
const position = (page: Page) => page.locator('.t-pos b');

/** Screen y in the ruler: `row` is its lower part with the names, `bars` the numbers above. */
const rulerY = async (page: Page, part: 'row' | 'bars') => {
  const r = (await page.locator('.ruler').boundingBox())!;
  return part === 'row' ? r.y + r.height - 10 : r.y + 6;
};
const seed = (core: MockCore) => {
  core.song.markers = structuredClone(MARKERS);
};

test('K puts a marker at the play line; the next one gets the next number', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  // The notices go after three seconds: held while the test reads them.
  const go = await holdTime(page);
  await page.keyboard.press('KeyK');
  expect((await core.waitFor('marker.add')).args).toEqual({ beat: 96, name: 'MARKER 1' });
  await expect(flag(page, 'MARKER 1')).toBeVisible();
  expect((await flag(page, 'MARKER 1').boundingBox())!.x).toBeCloseTo(await beatX(page, 96), 0);
  await expect(page.locator('.notice')).toContainText('MARKER 1 at 25.1.1');
  // The same place again: one marker is enough there.
  await page.keyboard.press('KeyK');
  await expect(page.locator('.notice')).toContainText('MARKER 1 is here already');
  await go();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('KeyK');
  expect((await core.waitFor('marker.add', 2)).args).toMatchObject({ name: 'MARKER 2' });
  expect(core.edits()).toHaveLength(2);
});

test('while the song plays K lands on the grid line nearest to the play line', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Control+2');
  await page.keyboard.press('Control+2');
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await expect.poll(() => position(page).textContent()).not.toBe('25.1.1');
  await page.keyboard.press('KeyK');
  const { beat } = (await core.waitFor('marker.add')).args as { beat: number };
  // A quarter note after two steps up from 1/16.
  expect(beat % 1).toBe(0);
  expect(beat).toBeGreaterThanOrEqual(96);
});

test('two quick K presses while it plays are two markers with two names', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Control+4');
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await expect.poll(() => position(page).textContent()).not.toBe('25.1.1');
  core.holdCommand('marker.add', true);
  await page.keyboard.press('KeyK');
  await page.waitForTimeout(120);
  await page.keyboard.press('KeyK');
  core.holdCommand('marker.add', false);
  await core.waitFor('marker.add', 2);
  const added = core.commands.filter((c) => c.name === 'marker.add');
  expect(added.map((c) => c.args.name)).toEqual(['MARKER 1', 'MARKER 2']);
});

test('a double-click on the marker row asks for the name first: one step with the name', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const at: [number, number] = [await beatX(page, 80), await rulerY(page, 'row')];
  await page.mouse.dblclick(...at);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue('MARKER 1');
  expect((await box(page).boundingBox())!.x).toBeCloseTo(at[0], -1);
  // Letters are letters: M is not the mixer's here, Space not PLAY.
  await page.keyboard.type('My solo');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('marker.add')).args).toEqual({ beat: 80, name: 'My solo' });
  await expect(flag(page, 'My solo')).toBeVisible();
  await expect(page.locator('.mixer')).toBeVisible();

  // Esc: no marker. A click elsewhere: the marker with the name it was offered.
  await page.mouse.dblclick(await beatX(page, 84), at[1]);
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
  await page.mouse.dblclick(await beatX(page, 88), at[1]);
  await expect(box(page)).toBeFocused();
  await page.mouse.click(await beatX(page, 70), await laneY(page, 2, 50));
  expect((await core.waitFor('marker.add', 2)).args).toEqual({ beat: 88, name: 'MARKER 1' });
  // On the bar numbers a double-click stays what it was: the cursor.
  await page.mouse.dblclick(await beatX(page, 100), await rulerY(page, 'bars'));
  await expect(box(page)).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['marker.add', 'marker.add']);
});

test('a click goes there; while the song plays it goes on from there', async ({ page, core }) => {
  seed(core);
  await openApp(page, core);
  await flag(page, 'INTRO').click();
  await expect(position(page)).toHaveText('19.1.1');
  expect(core.commands.map((c) => c.name)).not.toContain('transport.locate');
  await page.keyboard.press('Space');
  expect((await core.waitFor('transport.play')).args).toEqual({ from: 72 });
  await flag(page, 'CHORUS').click();
  expect((await core.waitFor('transport.locate')).args).toEqual({ beat: 96 });
  // Going there changes nothing in the song.
  expect(core.commands.filter((c) => c.name.startsWith('marker.'))).toEqual([]);
});

test('a double-click that renames a marker makes a playing song jump there once, not twice', async ({
  page,
  core,
}) => {
  seed(core);
  await openApp(page, core);
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await flag(page, 'CHORUS').dblclick();
  await expect(box(page)).toBeFocused();
  await page.waitForTimeout(400);
  expect(core.edits().filter((c) => c.name === 'transport.locate')).toHaveLength(1);
});

test('a drag moves it on the grid with one command, and Esc puts it back', async ({
  page,
  core,
}) => {
  seed(core);
  await openApp(page, core);
  const f = flag(page, 'CHORUS');
  const b = (await f.boundingBox())!;
  const from: [number, number] = [b.x + 5, b.y + 6];
  core.holdSongEvents(true);
  // 4.1 beats to the right: the grid takes it to 100.
  await drag(page, from, [from[0] + 4.1 * 15.5, from[1] + 4]);
  expect((await core.waitFor('marker.move')).args).toEqual({ markerId: 'mk2', beat: 100 });
  // It stays where it was dropped although the song has not answered yet, and did not jump there.
  expect((await f.boundingBox())!.x).toBeCloseTo(await beatX(page, 100), 0);
  await expect(position(page)).toHaveText('25.1.1');
  core.holdSongEvents(false);
  await page.waitForTimeout(200);
  expect((await f.boundingBox())!.x).toBeCloseTo(await beatX(page, 100), 0);

  const at = (await f.boundingBox())!;
  await page.mouse.move(at.x + 5, at.y + 6);
  await page.mouse.down();
  await page.mouse.move(at.x + 80, at.y + 6, { steps: 4 });
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await f.boundingBox())!.x).toBeCloseTo(at.x, 0);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['marker.move']);
  // The loop's brace was never touched.
  expect(core.song.session.loop).toMatchObject({ start: 120, end: 128 });
});

test('a refused move goes back and says why', async ({ page, core }) => {
  seed(core);
  await openApp(page, core);
  core.failNext('marker.move', 'Stop recording first');
  const b = (await flag(page, 'CHORUS').boundingBox())!;
  await drag(page, [b.x + 5, b.y + 6], [b.x + 67, b.y + 6]);
  await expect(page.locator('.toast')).toContainText('Stop recording first');
  await expect
    .poll(async () => (await flag(page, 'CHORUS').boundingBox())!.x)
    .toBeCloseTo(await beatX(page, 96), 0);
});

test('a double-click renames; a right-click and Delete take one away, and say how to undo', async ({
  page,
  core,
}) => {
  seed(core);
  await openApp(page, core);
  await flag(page, 'INTRO').dblclick();
  await expect(box(page)).toHaveValue('INTRO');
  await page.keyboard.type('Verse 1');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('marker.rename')).args).toEqual({ markerId: 'mk1', name: 'Verse 1' });
  await expect(flag(page, 'Verse 1')).toBeVisible();

  await flag(page, 'CHORUS').click({ button: 'right' });
  expect((await core.waitFor('marker.remove')).args).toEqual({ markerId: 'mk2' });
  await expect(page.locator('.toast')).toContainText('CHORUS removed · CTRL+Z brings it back');
  await expect(flag(page, 'CHORUS')).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);

  await flag(page, 'Verse 1').click();
  await page.keyboard.press('Delete');
  expect((await core.waitFor('marker.remove', 2)).args).toEqual({ markerId: 'mk1' });
  await expect(page.locator('.marker')).toHaveCount(0);
});

test('Delete after a click on a marker still means the clips selected since then', async ({
  page,
  core,
}) => {
  seed(core);
  await openApp(page, core);
  // A clip selected before the marker was clicked: Delete is about the marker.
  await page.mouse.click(await beatX(page, 104), await laneY(page, 2, 20));
  await flag(page, 'INTRO').click();
  await expect(page.locator('.clip[data-clip-id="c180"]')).toHaveClass(/sel/);
  await page.keyboard.press('Delete');
  await core.waitFor('marker.remove');
  expect(core.edits().map((c) => c.name)).toEqual(['marker.remove']);

  // Everything selected after it: Delete is about the clips.
  await flag(page, 'CHORUS').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await core.waitFor('clip.delete');
  expect(core.edits().map((c) => c.name)).toEqual(['marker.remove', 'clip.delete']);
});

test('Delete takes away a clicked marker, also when a stretch of time was selected before', async ({
  page,
  core,
}) => {
  seed(core);
  await openApp(page, core);
  const y = await laneY(page, 2);
  const selectTime = async () => {
    await drag(page, [await beatX(page, 76), y], [await beatX(page, 84), y]);
    await expect(page.locator('.selrect').first()).toBeVisible();
  };
  await selectTime();
  await flag(page, 'INTRO').click();
  await page.keyboard.press('Delete');
  expect((await core.waitFor('marker.remove')).args).toEqual({ markerId: 'mk1' });
  // The same with the keys alone: Enter goes there, Delete takes it away.
  await selectTime();
  await flag(page, 'CHORUS').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  expect((await core.waitFor('marker.remove', 2)).args).toEqual({ markerId: 'mk2' });
  expect(core.edits().map((c) => c.name)).toEqual(['marker.remove', 'marker.remove']);
});

test('the keyboard reaches a marker: Enter goes there, F2 renames', async ({ page, core }) => {
  seed(core);
  await openApp(page, core);
  await flag(page, 'INTRO').focus();
  await page.keyboard.press('Enter');
  await expect(position(page)).toHaveText('19.1.1');
  await page.keyboard.press('F2');
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(flag(page, 'INTRO')).toBeVisible();
  expect(core.edits()).toEqual([]);
});

test('names never cover each other or the bar numbers, and the loop still works beside them', async ({
  page,
  core,
}) => {
  core.song.markers = [
    { id: 'a', beat: 96, name: 'A LONG NAME FOR A CHORUS' },
    { id: 'b', beat: 100, name: 'BRIDGE' },
  ];
  await openApp(page, core);
  const a = (await flag(page, 'A LONG').boundingBox())!;
  const b = (await flag(page, 'BRIDGE').boundingBox())!;
  expect(a.x + a.width).toBeLessThanOrEqual(b.x);
  // Bar 25 is right above the first marker: its digits stay whole.
  const digits = await page.locator('.bnum', { hasText: /^25$/ }).evaluate((el) => {
    const cv = document.createElement('canvas').getContext('2d')!;
    const cs = getComputedStyle(el);
    cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const m = cv.measureText('25');
    const r = el.getBoundingClientRect();
    const line = parseFloat(cs.lineHeight);
    const base =
      r.top +
      (line - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 +
      m.fontBoundingBoxAscent;
    return base + m.actualBoundingBoxDescent;
  });
  expect(digits).toBeLessThanOrEqual(a.y + 0.5);

  const y = await rulerY(page, 'row');
  await drag(page, [await beatX(page, 70), y], [await beatX(page, 78), y]);
  expect((await core.waitFor('loop.set')).args).toEqual({ on: true, start: 70, end: 78 });
  expect(core.edits().filter((c) => c.name.startsWith('marker'))).toEqual([]);
});
