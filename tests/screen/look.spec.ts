import { fileURLToPath } from 'node:url';
import { expect, openApp, test } from './helpers.ts';

/** Pictures to look at, not to compare with: they go next to the other test results. */
const picture = (file: string) =>
  fileURLToPath(new URL(`../../test-results/look/${file}`, import.meta.url));

test.use({ coreOptions: { meters: true } });

test('a level lights cells that can be seen: beside a track, on a fader and for the inputs', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  for (const meter of ['.hd .vmeter', '.fader .vmeter', '.t-meters .hmeter']) {
    const lit = page.locator(`${meter} i.lo`).first();
    await expect(lit).toBeAttached();
    const colour = await lit.evaluate((el) => Math.min(el.clientWidth, el.clientHeight));
    expect(colour, `${meter}: what the frame of a cell leaves for its colour`).toBeGreaterThan(2);
  }
});

const SHOTS = [
  { style: 'cream', file: 'tape-cream.png' },
  { style: 'night', file: 'tape-night.png' },
] as const;

for (const shot of SHOTS) {
  test(`${shot.style} tape view at 1600x1000`, async ({ page, core }) => {
    await openApp(page, core, { style: shot.style });
    await page.keyboard.press('Control+k');
    const input = page.getByRole('textbox', { name: 'Tell the agent' });
    for (const text of [
      'tighten bars 25-27 on the rhythm guitar',
      'make the chorus vocals louder',
      'bounce a rough mix for the singer',
    ]) {
      await input.fill(text);
      await input.press('Enter');
      await expect(input).toHaveValue('');
      // The turn is over when SEND is back (STOP shows while the agent works).
      await expect(page.locator('.ain .send')).toHaveText('Send');
    }
    await page.locator('.ain input').blur();
    await page.waitForTimeout(400);
    await page.screenshot({
      path: picture(shot.file),
      animations: 'disabled',
    });
  });
}

test.describe('smallest window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test('cream tape view at 1280x720', async ({ page, core }) => {
    await openApp(page, core);
    await page.waitForTimeout(400);
    await page.screenshot({
      path: picture('tape-cream-1280.png'),
      animations: 'disabled',
    });
  });
});
