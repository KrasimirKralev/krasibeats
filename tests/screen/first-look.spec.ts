// The first look of someone who has never used a music program: a sign or a short word says under
// the pointer what it does, the foot names keys that work, and nothing runs out of its box.
import type { Locator } from '@playwright/test';
import type { Action } from '../../screen/src/interaction/keyboard.ts';
import { shortcuts } from '../../screen/src/interaction/keys.ts';
import { EFFECT_WORDS, KNOB_WORDS, SIGNS } from '../../screen/src/interaction/signs.ts';
import { beatX, expect, laneY, openApp, test } from './helpers.ts';

/** What each of these shows, and what it says under the pointer. */
const said = (signs: Locator) =>
  signs.evaluateAll((els) => els.map((el) => [el.textContent, el.getAttribute('title')]));

test('the signs of a track say what they do, the same in its header and in the mixer', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  expect(await said(page.locator('.hd').first().locator('.sq'))).toEqual([
    ['●', SIGNS.arm],
    ['MON', SIGNS.monitor],
    ['M', SIGNS.mute],
    ['S', SIGNS.solo],
    ['BASS', SIGNS.bass],
  ]);
  const strip = page.getByRole('group', { name: 'RHYTHM channel' });
  expect(await said(strip.locator('.sq'))).toEqual([
    ['M', SIGNS.mute],
    ['S', SIGNS.solo],
    ['●', SIGNS.arm],
  ]);
  expect(await said(strip.locator('.ins button'))).toEqual([
    ['GATE', `NOISE GATE: ${EFFECT_WORDS.gate}`],
    ['EQ', `EQ: ${EFFECT_WORDS.eq}`],
    ['COMP', `COMPRESSOR: ${EFFECT_WORDS.compressor}`],
  ]);
  expect(await said(page.locator('.buses .sname'))).toEqual([
    ['REVERB', SIGNS.reverb],
    ['MASTER', SIGNS.master],
  ]);
  // The menu that adds one is where the choice is made.
  await page
    .getByRole('group', { name: 'LEAD channel' })
    .getByRole('button', { name: 'Add an effect' })
    .click();
  const menu = page.getByRole('menu', { name: 'Add an effect' });
  for (const [, words] of await said(menu.getByRole('menuitem'))) expect(words).toBeTruthy();
});

test('every knob says what it does: in the mixer, on the buses and in an effect', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const words = (knobs: Locator) =>
    knobs.evaluateAll((els) =>
      els.map((el) => [el.getAttribute('aria-label'), el.getAttribute('title')]),
    );
  const strip = page.getByRole('group', { name: 'RHYTHM channel' });
  expect(await words(strip.locator('.knob'))).toEqual([
    ['PAN', SIGNS.pan],
    ['REVERB', SIGNS.send],
  ]);
  expect(await words(page.locator('.buses .knob'))).toEqual([
    ['SIZE', KNOB_WORDS.reverb.size],
    ['CEILING', KNOB_WORDS.limiter.ceiling],
  ]);
  await strip.getByRole('button', { name: 'NOISE GATE' }).click();
  expect(await words(page.getByRole('dialog', { name: 'NOISE GATE' }).locator('.knob'))).toEqual([
    ['THRESH', KNOB_WORDS.gate.threshold],
    ['ATTACK', KNOB_WORDS.gate.attack],
    ['RELEASE', KNOB_WORDS.gate.release],
  ]);
});

test('the short words of the top bar and + AUDIO, + DRUMS say what they mean', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  expect(await said(page.locator('.t-click .btn'))).toEqual([
    ['Click', SIGNS.click],
    ['Count-in 1', SIGNS.countIn],
    ['Loop', expect.stringContaining('(L)')],
  ]);
  await expect(page.locator('.t-pos')).toHaveAttribute('title', SIGNS.position);
  await expect(page.locator('.t-sig')).toHaveAttribute('title', SIGNS.timeSig);
  await expect(page.locator('.t-agent')).toHaveAttribute('title', SIGNS.agent);
  expect(await said(page.locator('.addtrack button'))).toEqual([
    ['+ AUDIO', SIGNS.addAudio],
    ['+ DRUMS', SIGNS.addDrums],
  ]);
});

test('the foot names keys that do what it says, and ? shows the rest', async ({ page, core }) => {
  await openApp(page, core);
  const does = new Map(shortcuts().map((s) => [s.name, s.action]));
  const hints = (await page.locator('.hints').innerText()).split(' · ');
  const named = hints.map((h) => [h.replace(/^\S+ /, ''), does.get(h.split(' ')[0]!)]);
  expect(named).toEqual([
    ['PLAY', 'playStop'],
    ['REC', 'record'],
    ['UNDO', 'undo'],
    ['KEYS', 'keys'],
  ] satisfies [string, Action][]);
  const grid = page.locator('.status', { hasText: 'GRID' }).getByTitle(SIGNS.grid);
  await expect(grid).toHaveText('GRID 1/16 · SNAP ON');
  const [finer, coarser, onOff] = SIGNS.grid.match(/CTRL\+\d/g)!;
  expect([finer, coarser, onOff].map((k) => does.get(k!))).toEqual([
    'gridFiner',
    'gridCoarser',
    'snapToggle',
  ] satisfies Action[]);
  await page.keyboard.press('Shift+Slash');
  await expect(page.getByRole('dialog', { name: 'Keys' })).toBeVisible();
});

test('plain words: a reverb that is off says OFF, a drum hit is louder or softer', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const knob = page
    .getByRole('group', { name: 'RHYTHM channel' })
    .getByRole('slider', { name: 'REVERB' });
  await expect(knob.locator('b')).toHaveText('OFF');
  await expect(knob).toHaveAttribute('aria-valuetext', 'off');
  await knob.focus();
  await page.keyboard.press('ArrowUp');
  await expect(knob.locator('b')).toHaveText('-57.4');
  await expect(knob).toHaveAttribute('aria-valuetext', '-57.4 dB');
  await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 3, 50));
  await expect(page.locator('.drums .hint')).toHaveText(/drag a hit up or down for loudness$/);
});

for (const [width, height] of [
  [1280, 720],
  [1440, 900],
  [1570, 824],
] as const) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('nothing in the top bar or at the foot runs out of its box', async ({ page, core }) => {
      await openApp(page, core);
      const out = await page.evaluate(() => {
        const bad: (string | null)[] = [];
        for (const box of document.querySelectorAll('.topbar .read, .topbar .btn, .status > *')) {
          const r = box.getBoundingClientRect();
          const cs = getComputedStyle(box);
          // Words may lean into the padding, but keep half of it to the border.
          const side = (s: 'Left' | 'Right') =>
            parseFloat(cs[`border${s}Width`]) + parseFloat(cs[`padding${s}`]) / 2;
          const words = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
          for (let n = words.nextNode(); n; n = words.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(n);
            const t = range.getBoundingClientRect();
            if (!t.width) continue;
            if (t.left < r.left + side('Left') - 0.5 || t.right > r.right - side('Right') + 0.5)
              bad.push(n.textContent);
          }
        }
        return bad;
      });
      expect(out).toEqual([]);
    });

    test('what the pointer can do stands whole at the foot', async ({ page, core }) => {
      core.song.markers = [{ id: 'mk1', beat: 72, name: 'INTRO' }];
      await openApp(page, core);
      // The longest the save's own words get in the first hour: the least room for the hints.
      core.emit('saved', { at: Date.now() - 50_000, ok: true });
      await expect(page.locator('.status')).toContainText(/AUTOSAVE 5\d S AGO/i);
      // And 44 px less: the audio device a user has can have a longer name than the mock's.
      await page.locator('.status').evaluate((el) => (el.style.paddingRight = '60px'));
      const hints = page.locator('.status .hints');
      const cut: (string | null)[] = [];
      const over = async (x: number, y: number, says: string) => {
        await page.mouse.move(x, y);
        await expect(hints).toContainText(says);
        if (await hints.evaluate((el) => el.scrollWidth > el.clientWidth))
          cut.push(await hints.textContent());
      };
      const ruler = (await page.locator('.ruler').boundingBox())!;
      const flag = (await page.locator('.marker').boundingBox())!;
      await over(await beatX(page, 70), await laneY(page, 2, 40), 'RIGHT-CLICK: PASTE');
      await over(await beatX(page, 70), await laneY(page, 0, 50), 'RIGHT-CLICK: MENU');
      await over(await beatX(page, 70), await laneY(page, 0, 20), 'DRAG: MOVE');
      await over(await beatX(page, 70), ruler.y + 6, 'DRAG: LOOP');
      await over(await beatX(page, 90), ruler.y + ruler.height - 10, 'NEW MARKER');
      await over(flag.x + 8, flag.y + flag.height / 2, 'DOUBLE-CLICK: NAME');
      expect(cut).toEqual([]);
    });
  });
}
