// Tap tempo: T, or the TAP button in the tempo box. Four taps or more are one new tempo, set once
// when the hand rests. The page's time stands still between the taps, so the pace is exact.
import type { Page } from '@playwright/test';
import { expect, holdTime, meanwhile, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const tempo = (page: Page) => page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
const number = (page: Page) => page.locator('.t-tempo b');
const button = (page: Page) => page.getByRole('button', { name: 'Tap the tempo (T)' });
const notice = (page: Page) => page.locator('.notice');
const sent = (core: MockCore) =>
  core
    .edits()
    .filter((c) => c.name === 'song.setTempo')
    .map((c) => c.args);

/** `count` taps, `beat` ms from one to the next. */
async function tap(page: Page, count: number, beat: number, how?: () => Promise<void>) {
  const once = how ?? (() => page.keyboard.press('t'));
  for (let i = 0; i < count; i++) {
    if (i > 0) await page.clock.runFor(beat);
    await once();
  }
}

test.beforeEach(({ page }) => page.clock.install());

test('T on the beat: the fourth tap shows the tempo, a rest sets it, in one step', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const go = await holdTime(page);
  await tap(page, 1, 0);
  await expect(notice(page)).toHaveText('Tap the beat: 3 more');
  await page.clock.runFor(467);
  await tap(page, 2, 467);
  await expect(notice(page)).toHaveText('Tap the beat: 1 more');
  await expect(number(page)).toHaveText('120');
  await page.clock.runFor(467);
  await tap(page, 1, 0);
  await expect(number(page)).toHaveText('128.5');
  await expect(notice(page)).toHaveText('Tempo 128.5: tap on, or stop to set it');
  await page.clock.runFor(467);
  await tap(page, 3, 467);
  expect(core.edits()).toEqual([]);
  // The song's answer takes its time: the number stays where the hand left it.
  core.holdSongEvents(true);
  await page.clock.runFor(800);
  await core.waitFor('song.setTempo');
  expect(sent(core)).toEqual([{ bpm: 128.5 }]);
  await page.clock.runFor(4000);
  await expect(number(page)).toHaveText('128.5');
  core.holdSongEvents(false);
  await expect(notice(page)).toHaveText('Tempo 128.5 · CTRL+Z undoes it');
  await expect(tempo(page)).toHaveAttribute('aria-valuenow', '128.5');
  await go();
  await page.waitForTimeout(300);
  expect(core.edits()).toHaveLength(1);
});

test('three taps are no tempo, and after a pause the count begins again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdTime(page);
  await tap(page, 3, 400);
  await page.clock.runFor(2500);
  await tap(page, 3, 400);
  await expect(notice(page)).toHaveText('Tap the beat: 1 more');
  await page.clock.runFor(2500);
  await expect(number(page)).toHaveText('120');
  expect(core.edits()).toEqual([]);
});

test('TAP under the mouse counts at the press; it neither drags the tempo nor opens it for typing', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdTime(page);
  const box = (await button(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // The presses are 600 ms apart; the releases come when they come.
  for (const held of [20, 180, 60, 240]) {
    await page.mouse.down();
    await page.clock.runFor(held);
    await page.mouse.up();
    await page.clock.runFor(600 - held);
  }
  await expect(number(page)).toHaveText('100');
  await expect(page.getByRole('textbox', { name: 'Tempo' })).toHaveCount(0);
  await page.clock.runFor(1000);
  await core.waitFor('song.setTempo');
  expect(sent(core)).toEqual([{ bpm: 100 }]);
  // The right button is no tap.
  await page.mouse.click(box.x + 4, box.y + 4, { button: 'right' });
  await expect(notice(page)).not.toHaveText(/^Tap the beat/);
});

test('Enter on the focused button is a tap; Space on it is play, as everywhere', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdTime(page);
  await button(page).focus();
  await tap(page, 4, 500, () => page.keyboard.press('Enter'));
  await expect(notice(page)).toHaveText('Tempo 120: tap on, or stop to set it');
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  await page.clock.runFor(1000);
  // It is the song's tempo already: no command, no undo step.
  await expect(notice(page)).toHaveText('Tempo 120: the song has it already');
  expect(sent(core)).toEqual([]);
});

test('Esc or Ctrl+Z before the hand rests: the song keeps its tempo', async ({ page, core }) => {
  await openApp(page, core);
  await holdTime(page);
  for (const key of ['Escape', 'Control+z']) {
    await tap(page, 5, 400);
    await expect(number(page)).toHaveText('150');
    await page.keyboard.press(key);
    await expect(number(page)).toHaveText('120');
    await expect(notice(page)).toHaveText('Tempo 120, as it was');
    await page.clock.runFor(3000);
  }
  expect(core.edits()).toEqual([]);
});

test('the tempo box goes on from the tapped tempo: one command, its own', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdTime(page);
  const four = async () => {
    await tap(page, 4, 400);
    await expect(number(page)).toHaveText('150');
  };
  // A drag, slower than the rest after the taps.
  await four();
  const box = (await number(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 12, y);
  await page.mouse.down();
  await page.clock.runFor(2500);
  await expect(number(page)).toHaveText('150');
  await page.mouse.move(box.x + 12, y - 40, { steps: 4 });
  await expect(number(page)).toHaveText('160');
  expect(sent(core)).toEqual([]);
  await page.mouse.up();
  await core.waitFor('song.setTempo');
  await page.clock.runFor(2500);
  expect(sent(core)).toEqual([{ bpm: 160 }]);
  // The arrows.
  await four();
  await tempo(page).focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(number(page)).toHaveText('152');
  await page.clock.runFor(2500);
  await core.waitFor('song.setTempo', 2);
  expect(sent(core)).toEqual([{ bpm: 160 }, { bpm: 152 }]);
  // Typing: the box holds the tapped tempo, and Esc in it sends nothing.
  await four();
  await number(page).click();
  await expect(page.getByRole('textbox', { name: 'Tempo' })).toHaveValue('150');
  await page.clock.runFor(2500);
  await page.keyboard.press('Escape');
  await expect(number(page)).toHaveText('152');
  await page.clock.runFor(2500);
  expect(sent(core)).toHaveLength(2);
});

for (const [name, start, command] of [
  ['F9', (page: Page) => page.keyboard.press('F9'), 'transport.record'],
  ['Space', (page: Page) => page.keyboard.press('Space'), 'transport.play'],
  ['REC', (page: Page) => page.locator('.t-rec').click(), 'transport.record'],
  ['PLAY', (page: Page) => page.locator('.t-play').click(), 'transport.play'],
] as const) {
  test(`${name} right after the taps: the song has the tempo first`, async ({ page, core }) => {
    await openApp(page, core);
    await holdTime(page);
    core.holdCommand('song.setTempo', true);
    await tap(page, 4, 400);
    await expect(number(page)).toHaveText('150');
    await start(page);
    await core.waitFor('song.setTempo');
    await page.clock.runFor(200);
    expect(core.edits().map((c) => c.name)).toEqual(['song.setTempo']);
    core.holdCommand('song.setTempo', false);
    await core.waitFor(command);
    expect(core.edits().map((c) => c.name)).toEqual(['song.setTempo', command]);
    // The song rolls: the same key stops it at once, whatever the hand taps meanwhile.
    await tap(page, 4, 500);
    await start(page);
    await core.waitFor('transport.stop');
    expect(sent(core)).toEqual([{ bpm: 150 }]);
  });
}

test('F10 right after the taps: the song has the tempo first, then the place is recorded again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('F9');
  await expect(page.locator('.t-rec')).toHaveClass(/rolling/);
  await page.keyboard.press('F9');
  await expect(page.locator('.t-rec')).not.toHaveClass(/rolling/);
  await holdTime(page);
  core.holdCommand('song.setTempo', true);
  await tap(page, 4, 400);
  await expect(number(page)).toHaveText('150');
  await page.keyboard.press('F10');
  await core.waitFor('song.setTempo');
  await page.clock.runFor(200);
  const names = () => core.edits().map((c) => c.name);
  expect(names()).toEqual(['transport.record', 'transport.stop', 'song.setTempo']);
  core.holdCommand('song.setTempo', false);
  await core.waitFor('transport.retake');
  expect(names().slice(2)).toEqual(['song.setTempo', 'transport.retake']);
});

test('the core refuses: the number goes back and the reason is said', async ({ page, core }) => {
  await openApp(page, core);
  await holdTime(page);
  core.failNext('song.setTempo', 'Stop recording before changing the tempo');
  await tap(page, 4, 400);
  await page.clock.runFor(1000);
  await expect(page.locator('.toast')).toContainText('Stop recording before changing the tempo');
  await expect(number(page)).toHaveText('120');
  await expect(notice(page)).toHaveCount(0);
});

test('taps belong to their song: a copy opened meanwhile keeps its tempo', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdTime(page);
  await tap(page, 4, 400);
  await expect(number(page)).toHaveText('150');
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await expect(number(page)).toHaveText('120');
  await page.clock.runFor(3000);
  expect(sent(core)).toEqual([]);
});

test('another song opened before the answer: the tempo of the first one is not said in it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await holdTime(page);
  core.holdCommand('song.setTempo', true);
  await tap(page, 4, 400);
  await page.clock.runFor(1000);
  await core.waitFor('song.setTempo');
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  core.holdCommand('song.setTempo', false);
  await page.waitForTimeout(400);
  // The page's time stands still: a word that was said would still be there.
  await expect(notice(page)).toHaveCount(0);
});

test('a pace no song can have is said and not set', async ({ page, core }) => {
  await openApp(page, core);
  await holdTime(page);
  await tap(page, 6, 180);
  await expect(notice(page)).toHaveText('333.3 is too fast: a tempo is 40 to 300');
  await expect(number(page)).toHaveText('120');
  await page.clock.runFor(3000);
  expect(core.edits()).toEqual([]);
});

for (const [width, height] of [
  [1280, 720],
  [1570, 824],
] as const) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('every tempo fits its box, and TAP stands clear of the word and the number', async ({
      page,
      core,
    }) => {
      await openApp(page, core);
      const button = page.getByRole('button', { name: 'Tap the tempo (T)' });
      const words = new Set<number>();
      for (const bpm of [120, 128.4, 97.5, 97.25, 123.45]) {
        const res = await fetch(`${core.url}/api/cmd`, {
          method: 'POST',
          headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'song.setTempo', args: { bpm } }),
        });
        expect(res.ok).toBe(true);
        await expect(number(page)).toHaveText(String(bpm));
        const seen = await page.evaluate(() => {
          const box = document.querySelector('.t-tempo')!.getBoundingClientRect();
          const tap = document.querySelector('.t-tap')!.getBoundingClientRect();
          const of = (el: Element) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getBoundingClientRect();
          };
          const word = of(document.querySelector('.t-tempo .lbl')!);
          const b = document.querySelector('.t-tempo b')!;
          const digits = of(b);
          // Where the digits themselves begin: their line is taller than they are.
          const pen = document.createElement('canvas').getContext('2d')!;
          const { fontWeight, fontSize, fontFamily } = getComputedStyle(b);
          pen.font = `${fontWeight} ${fontSize} ${fontFamily}`;
          const ink = pen.measureText(b.textContent);
          const top = digits.top + ink.fontBoundingBoxAscent - ink.actualBoundingBoxAscent;
          return {
            word: word.top,
            fits: digits.right <= box.right - 6,
            tapInBox: tap.left > box.left && tap.right < box.right && tap.top > box.top,
            tapBesideWord: word.right < tap.left,
            tapOverNumber: tap.bottom + 3 <= top,
          };
        });
        words.add(seen.word);
        expect(seen, String(bpm)).toEqual({
          word: seen.word,
          fits: true,
          tapInBox: true,
          tapBesideWord: true,
          tapOverNumber: true,
        });
      }
      // TEMPO stays in its place, however long the number is.
      expect([...words]).toHaveLength(1);
      // As much room to press as the smallest control should have (24 px).
      const at = (await button.boundingBox())!;
      const hit = await page.evaluate(
        ({ x, y }) => [y - 12, y + 12].map((v) => document.elementFromPoint(x, v)?.className ?? ''),
        { x: at.x + at.width / 2, y: at.y + at.height / 2 },
      );
      expect(hit).toEqual(['sq t-tap', 'sq t-tap']);
    });
  });
}
