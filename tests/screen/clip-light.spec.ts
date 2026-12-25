// With both hands on the guitar the player cannot watch the input meters, and
// a clipped take showed nothing afterwards. An input whose peak reaches -0.5 dBFS lights a red
// CLIP beside its name in the IN box, which stays lit until clicked. The engine reports the
// true sample peak since its previous report (`takeInputPeak`), so a short peak is not missed.
import type { Page } from '@playwright/test';
import type { MockCore } from './mock-core.ts';
import { expect, openApp, test } from './helpers.ts';

const light = (page: Page, i: number) =>
  page.locator('.t-meters .inrow').nth(i).locator('.cliplight');
const meters = (core: MockCore, in1: number, in2: number) =>
  core.emit('meters', { inputs: [in1, in2], tracks: {}, reverb: [-60, -60], master: [-60, -60] });

test('a peak at -0.5 dBFS lights CLIP on its input until clicked', async ({ page, core }) => {
  await openApp(page, core);
  await expect(light(page, 0)).toBeHidden();
  await expect(light(page, 1)).toBeHidden();
  meters(core, -0.4, -30);
  await expect(light(page, 0)).toBeVisible();
  await expect(light(page, 0)).toHaveText('CLIP');
  await expect(light(page, 0)).toHaveAccessibleName('IN 1 clipped: peak -0.4 dB. Click to clear');
  await expect(light(page, 1)).toBeHidden();
  // It stays lit while the level falls, and shows the highest peak.
  for (let i = 0; i < 6; i++) {
    meters(core, -24, -30);
    await page.waitForTimeout(40);
  }
  await expect(light(page, 0)).toBeVisible();
  meters(core, 0, -30);
  await expect(light(page, 0)).toHaveAttribute(
    'title',
    'IN 1 clipped: peak 0.0 dB. Click to clear',
  );
  // A click clears it, and only it, and tells the core nothing.
  const sent = core.commands.length;
  await light(page, 0).click();
  await expect(light(page, 0)).toBeHidden();
  await page.waitForTimeout(200);
  expect(core.commands.slice(sent).map((c) => c.name)).toEqual([]);
  // Just under the line stays dark; on it lights.
  meters(core, -0.6, -0.5);
  await expect(light(page, 1)).toBeVisible();
  await expect(light(page, 0)).toBeHidden();
});

test('a take that clipped says so when it stops, naming the track and its peak', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // The mock records take 4 on VOCALS, which listens to IN 2.
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(page.locator('.t-rec')).toContainText(/recording/i);
  meters(core, 0.4, -24); // IN 1 is not in this take
  meters(core, -30, -0.3);
  meters(core, -30, -12);
  await page.keyboard.press('Space');
  await core.waitFor('transport.stop');
  await expect(page.locator('.toast')).toHaveText(
    'Take 4 may be clipped: VOCALS (IN 2) peaked at -0.3 dB',
  );
  // The light stays lit after the take, for both inputs that went over.
  await expect(light(page, 0)).toBeVisible();
  await expect(light(page, 1)).toBeVisible();
});

test('a clean take stops without a word', async ({ page, core }) => {
  await openApp(page, core);
  meters(core, -0.1, -0.1); // over before the take: not the take's problem
  await expect(light(page, 1)).toBeVisible();
  await page.keyboard.press('F9');
  await core.waitFor('transport.record');
  await expect(page.locator('.t-rec')).toContainText(/recording/i);
  meters(core, -30, -6);
  await page.keyboard.press('Space');
  await core.waitFor('transport.stop');
  await page.waitForTimeout(400);
  await expect(page.locator('.toast')).toHaveCount(0);
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1570, height: 824 },
]) {
  test.describe(`at ${size.width}×${size.height} with 8 tracks`, () => {
    test.use({ viewport: size });
    test('dark lights take no room from the names; lit, they fit and nothing moves', async ({
      page,
      core,
    }) => {
      await openApp(page, core);
      for (let n = await page.locator('.hd').count(); n < 8; n++) {
        await page.locator('.addtrack .sq').first().click();
        await expect(page.locator('.hd')).toHaveCount(n + 1);
      }
      const rows = () =>
        page
          .locator('.t-meters .hmeter')
          .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      // Dark, the names show whole, as before the lights: the IN box is at its narrowest here.
      const cut = () =>
        page
          .locator('.t-meters .inname')
          .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).length);
      expect(await cut()).toBe(0);
      const before = await rows();
      meters(core, 0.1, -0.2);
      await expect(light(page, 1)).toBeVisible();
      expect(await rows()).toEqual(before);
      const box = (await page.locator('.t-meters').boundingBox())!;
      for (const i of [0, 1]) {
        const b = (await light(page, i).boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(box.x);
        expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
        expect(b.y).toBeGreaterThanOrEqual(box.y);
        expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
      }
      for (const child of await page.locator('.topbar > *').all()) {
        if (!(await child.isVisible())) continue;
        const b = (await child.boundingBox())!;
        expect(b.x + b.width).toBeLessThanOrEqual(size.width);
      }
    });
  });
}
