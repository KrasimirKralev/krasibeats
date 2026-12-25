// Window sizes from the smallest supported (1280×720) up to 1600×1000:
// no part of a strip may overlap another.
import { expect, openApp, test } from './helpers.ts';

const HEIGHTS = [720, 768, 820, 821, 960, 961, 1000];

for (const height of HEIGHTS) {
  test.describe(`at 1280×${height}`, () => {
    test.use({ viewport: { width: 1280, height } });

    test('a strip keeps name, slots, fader with knobs and its bottom row apart', async ({
      page,
      core,
    }) => {
      await openApp(page, core);
      const strip = page.getByRole('group', { name: 'RHYTHM channel' });
      const box = async (sel: string) => {
        const b = await strip.locator(sel).first().boundingBox();
        if (!b) throw new Error(`no ${sel}`);
        return { top: b.y, bottom: b.y + b.height, left: b.x, right: b.x + b.width };
      };
      const [name, ins, smid, knobs, fader, hrow] = await Promise.all([
        box('.sname'),
        box('.ins'),
        box('.smid'),
        box('.knobs'),
        box('.fader'),
        box('.hrow'),
      ]);
      const mixer = await page.locator('.mixer').boundingBox();
      if (!mixer) throw new Error('no mixer');
      const slack = 0.5;
      expect(name.bottom).toBeLessThanOrEqual(ins.top + slack);
      expect(ins.bottom).toBeLessThanOrEqual(smid.top + slack);
      expect(knobs.top).toBeGreaterThanOrEqual(smid.top - slack);
      expect(knobs.bottom).toBeLessThanOrEqual(smid.bottom + slack);
      expect(fader.bottom).toBeLessThanOrEqual(smid.bottom + slack);
      expect(knobs.left).toBeGreaterThanOrEqual(fader.right - slack);
      expect(smid.bottom).toBeLessThanOrEqual(hrow.top + slack);
      expect(hrow.bottom).toBeLessThanOrEqual(mixer.y + mixer.height);
      // All three effects of the strip are on screen, not scrolled away inside the slots.
      const slots = strip.locator('.ins button');
      await expect(slots).toHaveCount(3);
      for (const slot of await slots.all()) {
        const b = await slot.boundingBox();
        expect((b?.y ?? 0) + (b?.height ?? 0)).toBeLessThanOrEqual(ins.bottom + slack);
      }
      const page2 = await page.evaluate(() => ({
        w: document.documentElement.scrollWidth,
        h: document.documentElement.scrollHeight,
      }));
      expect(page2.w).toBeLessThanOrEqual(1280);
      expect(page2.h).toBeLessThanOrEqual(height);
      // The song keeps at least two full tracks in view.
      const tracks = await page.locator('.tracks').boundingBox();
      expect(tracks?.height ?? 0).toBeGreaterThanOrEqual(2 * 85);
    });
  });
}

for (const width of [1280, 1366, 1440, 1570])
  test(`${width}: SAVED, SAVING… and NOT SAVED fit in the top bar, and nothing moves with them`, async ({
    page,
    core,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    core.song.timeSig = [12, 16];
    await openApp(page, core);
    const [box, agent] = [page.locator('.t-saved'), page.locator('.t-agent')];
    await expect(box).toHaveText('SAVED');
    const [at, beside] = [(await box.boundingBox())!, await agent.boundingBox()];
    // Its shadow too, and some air to the window's edge.
    expect(at.x + at.width).toBeLessThanOrEqual(width - 12);
    const same = async (word: string) => {
      await expect(box).toHaveText(word);
      expect(await box.boundingBox()).toEqual(at);
      expect(await agent.boundingBox()).toEqual(beside);
      const over = await box.evaluate((el) => [
        el.scrollWidth - el.clientWidth,
        el.scrollHeight - el.clientHeight,
      ]);
      expect(over).toEqual([0, 0]);
    };
    core.emit('saved', { at: Date.now(), ok: false, error: 'disk full' });
    await same('NOT SAVED');
    core.emit('saved', { at: Date.now(), ok: true });
    await expect(box).toHaveText('SAVED');
    // A slow disk: the word stays.
    const { emit } = core;
    core.emit = (type, data) => {
      if (type !== 'saved') emit(type, data);
    };
    await page.keyboard.press('k');
    await same('SAVING…');
  });
