// The crowded mixer in the real window, where a scrollbar takes real room (the window suite's
// browser draws none): the track strips and the two buses still stand on one line and no part
// of a strip overlaps another, at the default size, at 1570×824 and at the smallest supported.
import { expect, openWindow, test } from './fixture.ts';

const SIZES = [
  { w: 1440, h: 900 },
  { w: 1570, h: 824 },
  { w: 1280, h: 720 },
];

for (const { w, h } of SIZES) {
  test(`8 tracks at ${w}×${h}: strips scroll beside the buses, on one line, nothing squeezed`, async ({
    stack,
  }) => {
    const screen = await openWindow(stack);
    const page = screen.page;
    await stack.app!.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size.w, size.h),
      { w, h },
    );
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([w, h]);
    for (let n = await page.locator('.hd').count(); n < 8; n++) {
      await page.getByRole('button', { name: 'Add an audio track' }).click();
      await expect(page.locator('.hd')).toHaveCount(n + 1);
    }
    await expect(page.locator('.mixer')).toHaveClass(/crowded/);
    const area = page.locator('.mixer .strips');
    const box = (sel: string) =>
      page
        .locator(sel)
        .first()
        .evaluate((el) => {
          const b = el.getBoundingClientRect();
          return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
        });

    // The strips' own scrollbar is there to show that more strips wait.
    const bar = await area.evaluate((el: HTMLElement) => el.offsetHeight - el.clientHeight);
    expect(bar).toBeGreaterThan(0);

    // Track strips and buses: same top, same bottom, the bottom rows on one line.
    const strip = await box('.mixer .strips .strip');
    const bus = await box('.mixer .buses .strip');
    expect(Math.abs(strip.top - bus.top)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(strip.bottom - bus.bottom)).toBeLessThanOrEqual(0.5);
    const busRow = await box('.mixer .buses .strip .hrow');
    expect(Math.abs((await box('.mixer .strips .strip .hrow')).bottom - busRow.bottom)).toBe(0);

    // Nothing of a strip is cut by the scrollbar, and no strip reaches under a bus.
    const view = await box('.mixer .strips');
    expect(strip.bottom).toBeLessThanOrEqual(view.bottom - bar + 0.5);
    for (const s of await page.locator('.mixer .strips .strip').all()) {
      const b = await s.evaluate((el) => el.getBoundingClientRect().toJSON());
      const inside = b.left >= view.left - 0.5 && b.right <= view.right + 0.5;
      const outside = b.left >= view.right - 0.5 || b.right <= view.left + 0.5;
      expect(inside || outside, `a strip is cut at ${b.left}..${b.right}`).toBe(true);
    }

    // The bar's room is not taken out of the strips: name, slots, fader with knobs and the
    // bottom row keep apart, in a track strip and in a bus (as tests/screen/layout.spec.ts).
    const slack = 0.5;
    for (const root of ['.mixer .strips .strip', '.mixer .buses .strip']) {
      const part = (sel: string) => box(`${root} ${sel}`);
      const [name, ins, smid, knobs, fader, hrow] = await Promise.all([
        part('.sname'),
        part('.ins'),
        part('.smid'),
        part('.knobs'),
        part('.fader'),
        part('.hrow'),
      ]);
      expect(name.bottom).toBeLessThanOrEqual(ins.top + slack);
      expect(ins.bottom).toBeLessThanOrEqual(smid.top + slack);
      expect(knobs.top).toBeGreaterThanOrEqual(smid.top - slack);
      expect(knobs.bottom).toBeLessThanOrEqual(smid.bottom + slack);
      expect(fader.bottom).toBeLessThanOrEqual(smid.bottom + slack);
      expect(knobs.left).toBeGreaterThanOrEqual(fader.right - slack);
      expect(smid.bottom).toBeLessThanOrEqual(hrow.top + slack);
      // Every knob with its value and label stands whole inside the knobs' column.
      for (const k of await page.locator(`${root}`).first().locator('.knobs > *').all()) {
        const b = await k.evaluate((el) => el.getBoundingClientRect().toJSON());
        expect(b.top).toBeGreaterThanOrEqual(knobs.top - slack);
        expect(b.bottom).toBeLessThanOrEqual(knobs.bottom + slack);
      }
      // The three slot rows are whole, not scrolled away inside the slots.
      const rows = page.locator(`${root}`).first().locator('.ins > *');
      for (const r of await rows.all()) {
        const b = await r.evaluate((el) => el.getBoundingClientRect().toJSON());
        expect(b.bottom).toBeLessThanOrEqual(ins.bottom + slack);
      }
    }
    // The song keeps at least two full tracks in view, and the page itself never scrolls.
    const tracks = await box('.tracks');
    expect(tracks.bottom - tracks.top).toBeGreaterThanOrEqual(2 * 85);
    const doc = await page.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
    }));
    expect(doc.w).toBeLessThanOrEqual(w);
    expect(doc.h).toBeLessThanOrEqual(h);
    await page.screenshot({
      path: test.info().outputPath(`crowded-${w}x${h}.png`),
    });
    expect(stack.consoleLines).toEqual([]);
  });
}
