// The mouse holds a clip, a track, a stretch of time or a control, and something else happens: Esc,
// another song, a track or a clip that goes. What is held must never land where nobody aimed it.
import type { Locator, Page } from '@playwright/test';
import { beatX, expect, laneY, meanwhile, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const edits = (core: MockCore) => core.edits().map((c) => ({ name: c.name, args: c.args }));

/** Presses at a beat of LEAD's lane and drags to another one, still holding. */
async function holdAt(page: Page, from: number, to: number, offset: number): Promise<void> {
  const y = await laneY(page, 2, offset);
  await page.mouse.move(await beatX(page, from), y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++)
    await page.mouse.move(await beatX(page, from + ((to - from) * i) / 8), y);
}

/** Holds a track by its header, over the line above row `slot`. */
async function holdHeader(page: Page, name: string, slot: number): Promise<void> {
  const at = (await page.locator('.hname', { hasText: name }).boundingBox())!;
  const head = (await page.locator('.headcol').boundingBox())!;
  const [x, y] = [at.x + 20, at.y + 8];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++)
    await page.mouse.move(x, y + ((head.y + slot * 85 + 6 - y) * i) / 10);
  await expect(page.locator('.reorderline')).toBeVisible();
}

/** The hand is never quite still, then it lets go. */
async function letGo(page: Page): Promise<void> {
  const at = await page.locator('.lanes').boundingBox();
  await page.mouse.move(at!.x + 700, at!.y + 190);
  await page.mouse.move(at!.x + 702, at!.y + 191);
  await page.mouse.up();
  await page.waitForTimeout(250);
}

const BAR = 18;
const BODY = 50;

const clipBox = (page: Page) =>
  page.locator('.lanes .clip[data-clip-id="c180"]').first().boundingBox();

/** The controls that a drag up or down turns. */
const CONTROLS: [string, (page: Page) => Locator][] = [
  ['a fader', (page) => page.locator('[data-strip="t1"] .fader')],
  ['a knob', (page) => page.locator('[data-strip="t1"]').getByRole('slider', { name: 'PAN' })],
  ["the level in a track's header", (page) => page.locator('.hdb').first()],
  ['the tempo', (page) => page.getByRole('spinbutton', { name: /^Tempo in BPM/ })],
];

const middle = async (el: Locator): Promise<[number, number]> => {
  const b = (await el.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const valueOf = (el: Locator) => el.getAttribute('aria-valuenow');

const HOLDS: [string, (page: Page) => Promise<void>, (page: Page) => Promise<unknown>][] = [
  ['a clip', (page) => holdAt(page, 100, 104, BAR), clipBox],
  ["a clip's edge", (page) => holdAt(page, 96.2, 100, BODY), clipBox],
  [
    'a track',
    (page) => holdHeader(page, 'RHYTHM', 3),
    (page) => page.locator('.reorderline').count(),
  ],
  ...CONTROLS.map(([what, of]): (typeof HOLDS)[number] => [
    what,
    async (page) => {
      const [x, y] = await middle(of(page));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 20, { steps: 4 });
    },
    (page) => valueOf(of(page)),
  ]),
];

for (const [what, hold, look] of HOLDS)
  test(`Esc drops ${what} that the mouse holds, and nothing moves`, async ({ page, core }) => {
    await openApp(page, core);
    // A chosen clip stands 2 px higher, and the press chooses it.
    await page.mouse.click(await beatX(page, 98), await laneY(page, 2, BAR));
    // With a panel open Esc is not the panel's either while something is held.
    await page.keyboard.press('Control+k');
    const agent = page.getByRole('dialog', { name: 'Agent' });
    await expect(agent).toBeVisible();
    const before = await look(page);
    await hold(page);
    await expect.poll(() => look(page)).not.toEqual(before);
    await page.keyboard.press('Escape');
    await expect.poll(() => look(page)).toEqual(before);
    await letGo(page);
    expect(await look(page)).toEqual(before);
    expect(edits(core)).toEqual([]);
    // A level or a pan was heard while it was held: that ends too.
    const heard = core.commands.filter((c) => c.name === 'mix.preview');
    if (heard.length > 0) expect(heard.at(-1)!.args.clear).toBe(true);
    await expect(agent).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(agent).toHaveCount(0);
  });

for (const [what, of] of CONTROLS)
  test(`a click on ${what} with a shaking hand changes nothing`, async ({ page, core }) => {
    await openApp(page, core);
    const el = of(page);
    const before = await valueOf(el);
    const [x, y] = await middle(el);
    for (const dy of [3, -3]) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 3 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      if (what === 'the tempo') {
        // A click there opens it for typing.
        await expect(page.getByRole('textbox', { name: 'Tempo' })).toBeFocused();
        await page.keyboard.press('Escape');
      }
    }
    expect(edits(core)).toEqual([]);
    expect(await valueOf(el)).toBe(before);
  });

test('a fader starts to move from its level: the first pixels are not counted', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const fader = page.locator('[data-strip="t1"] .fader');
  const before = Number(await valueOf(fader));
  const [x, y] = await middle(fader);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 5, { steps: 5 });
  const first = Number(await valueOf(fader));
  expect(first).toBeGreaterThan(before);
  expect(first - before).toBeLessThan(1);
  // Back where it was pressed it is the level from before, and there is nothing to send.
  await page.mouse.move(x, y, { steps: 5 });
  expect(Number(await valueOf(fader))).toBe(before);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(edits(core)).toEqual([]);
});

test('an arrow on a fader or a knob that the mouse holds goes nowhere', async ({ page, core }) => {
  await openApp(page, core);
  for (const [i, [, of]] of CONTROLS.slice(0, 2).entries()) {
    const el = of(page);
    const [x, y] = await middle(el);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 20, { steps: 4 });
    const held = await valueOf(el);
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(500);
    expect(await valueOf(el)).toBe(held);
    expect(edits(core)).toHaveLength(i);
    await page.mouse.up();
    await expect.poll(() => edits(core).length).toBe(i + 1);
    await expect(el).toHaveAttribute('aria-valuenow', held!);
  }
});

test('Esc ends a drag over the time: nothing is selected, and the hand selects no more', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdAt(page, 98, 106, BODY);
  await expect(page.locator('.selrect').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.selrect')).toHaveCount(0);
  await letGo(page);
  await expect(page.locator('.selrect')).toHaveCount(0);
});

test('a held clip ends with its song: nothing moves in the one that opens', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // A copied song folder: its clips have the same ids.
  await holdAt(page, 100, 104, BAR);
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await letGo(page);
  // And one that has nothing of it.
  await holdAt(page, 100, 104, BAR);
  await meanwhile(core, 'song.new', { name: 'Fresh' });
  await expect(page.locator('.songname')).toContainText('FRESH');
  await letGo(page);
  expect(edits(core).filter((c) => c.name === 'clip.move')).toEqual([]);
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('a held track ends with its song: nothing moves in the one that opens', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdHeader(page, 'RHYTHM', 3);
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await expect(page.locator('.reorderline')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(250);
  expect(edits(core).filter((c) => c.name === 'track.move')).toEqual([]);
});

test('the track that was taken moves, also when another one goes meanwhile', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdHeader(page, 'DOUBLE', 3);
  await meanwhile(core, 'track.remove', { trackId: 't1' });
  await expect(page.locator('.hd')).toHaveCount(4);
  await page.mouse.up();
  // Below DRUMS now, where the line is.
  expect((await core.waitFor('track.move')).args).toEqual({ trackId: 't3', toIndex: 2 });
  // The next one is taken where it is after that move, not where it was before.
  await expect(page.locator('.hname').first()).toHaveText('LEAD');

  // The one in the hand goes: there is nothing left to move.
  await holdHeader(page, 'LEAD', 3);
  await meanwhile(core, 'track.remove', { trackId: 't24' });
  await expect(page.locator('.hd')).toHaveCount(3);
  await expect(page.locator('.reorderline')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(250);
  expect(edits(core).filter((c) => c.name === 'track.move')).toHaveLength(1);
});

test('Delete takes the held clip; the hand has nothing left to move', async ({ page, core }) => {
  await openApp(page, core);
  await holdAt(page, 100, 104, BAR);
  await page.keyboard.press('Delete');
  await core.waitFor('clip.delete');
  await expect(page.locator('.lanes .clip[data-clip-id="c180"]')).toHaveCount(0);
  await letGo(page);
  expect(edits(core).map((c) => c.name)).toEqual(['clip.delete']);
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('a click on a header chooses the track alone: Delete does not reach the clip before', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const chosen = page.locator('.lanes .clip[data-clip-id="c180"]');
  await page.mouse.click(await beatX(page, 98), await laneY(page, 2, BAR));
  await expect(chosen).toHaveClass(/sel/);
  // A button of another track is no choice of a track's place: the clip stays chosen.
  await page.getByRole('button', { name: 'Mute RHYTHM' }).first().click();
  await expect(chosen).toHaveClass(/sel/);
  await page.locator('.hname', { hasText: 'DRUMS' }).click();
  await expect(page.locator('.hd.selected .hname')).toHaveText('DRUMS');
  await expect(chosen).not.toHaveClass(/sel/);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  expect(edits(core).map((c) => c.name)).toEqual(['track.mute']);
});
