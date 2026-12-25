// What the agent works with: the model that answers, what is selected in the song, and what the
// pop-up says when the agent cannot run on this computer.
import type { Page } from '@playwright/test';
import { beatX, charShows, drag, expect, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';
import { setAgent } from './mock-song.ts';

const agent = (page: Page) => page.getByRole('dialog', { name: 'Agent' });
const field = (page: Page) => agent(page).getByRole('textbox', { name: 'Tell the agent' });
const model = (page: Page, name: string) =>
  agent(page).getByRole('group', { name: 'Model' }).getByRole('button', { name });
const chip = (page: Page) => agent(page).getByRole('group', { name: 'Selected in the song' });
const leaveOut = (page: Page) => chip(page).getByRole('button', { name: /^Leave it out/ });
const sent = (core: MockCore, name: string) => core.commands.filter((c) => c.name === name);

/** Says something to the agent; the arguments its command arrived with. */
async function say(page: Page, core: MockCore, words: string) {
  const before = sent(core, 'agent.send').length;
  await field(page).fill(words);
  await field(page).press('Enter');
  const { args } = await core.waitFor('agent.send', before + 1);
  await expect(agent(page).locator('.ain .send')).toHaveText('Send');
  return args;
}

/** A drag across the lanes, over the song's own (empty) part of rows `a` to `b`. */
async function selectBars(page: Page, from: number, to: number, a: number, b = a) {
  await drag(
    page,
    [await beatX(page, from), await laneY(page, a)],
    [await beatX(page, to), await laneY(page, b)],
  );
}

test.describe('the model', () => {
  test('SONNET or OPUS: the one in use is pressed, the other takes over from the next message', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    await expect(model(page, 'SONNET')).toHaveAttribute('aria-pressed', 'true');
    await expect(model(page, 'OPUS')).toHaveAttribute('aria-pressed', 'false');
    await model(page, 'OPUS').click();
    expect((await core.waitFor('agent.setModel')).args).toEqual({ model: 'opus' });
    await expect(model(page, 'OPUS')).toHaveAttribute('aria-pressed', 'true');
    await expect(model(page, 'SONNET')).toHaveAttribute('aria-pressed', 'false');
    // The words typed next are for the agent, not for the song's keys.
    await expect(field(page)).toBeFocused();
    // The one in use sends nothing.
    await model(page, 'OPUS').click();
    // The core keeps it: opened again, the pop-up asks it.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await expect(model(page, 'OPUS')).toHaveAttribute('aria-pressed', 'true');
    expect(sent(core, 'agent.setModel')).toHaveLength(1);
  });

  test('a refused change goes back and says why', async ({ page, core }) => {
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    core.failNext('agent.setModel', 'Could not save the settings: the disk is full');
    await model(page, 'OPUS').click();
    await expect(page.locator('.toast')).toContainText('the disk is full');
    await expect(model(page, 'SONNET')).toHaveAttribute('aria-pressed', 'true');
  });

  test('a core that does not say leaves the pop-up as it was, without a toast', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.failNext('app.info', 'unknown command app.info');
    await page.keyboard.press('Control+k');
    await core.waitFor('app.info');
    await expect(field(page)).toBeFocused();
    await expect(agent(page).getByRole('group', { name: 'Model' })).toHaveCount(0);
    expect(await say(page, core, 'make it louder')).toEqual({ text: 'make it louder' });
    await expect(page.locator('.toast')).toHaveCount(0);
  });
});

test.describe('what is selected', () => {
  test('bars on a track: the chip says which, and every way to send takes them along', async ({
    page,
    core,
  }) => {
    core.song.tracks[1]!.clips = [];
    await openApp(page, core);
    await selectBars(page, 96, 104, 1);
    await page.keyboard.press('Control+k');
    await expect(chip(page)).toContainText('DOUBLE, bars 25–26');
    const focus = { trackIds: [core.song.tracks[1]!.id], start: 96, end: 104 };
    expect(await say(page, core, 'write something here')).toEqual({
      text: 'write something here',
      focus,
    });
    // It stays: the next sentence is about the same bars. So is a ready-made one.
    await expect(chip(page)).toBeVisible();
    await agent(page).getByRole('button', { name: 'CLEAN NOISE' }).click();
    expect((await core.waitFor('agent.send', 2)).args).toMatchObject({
      text: 'clean noise',
      focus,
    });
  });

  test('chosen clips go along too, and the chip follows the song while the pop-up is open', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    await expect(chip(page)).toHaveCount(0);
    const [rhythm] = core.song.tracks;
    const clip = rhythm!.clips.find((c) => c.start >= 64)!;
    // Its left end: the pop-up may lie over the rest.
    await page.locator(`[data-clip-id="${clip.id}"]`).click({ position: { x: 20, y: 40 } });
    await expect(chip(page)).toContainText(/^Selected\s*RHYTHM, bars? \d/);
    const args = await say(page, core, 'make this louder');
    expect(args.focus).toEqual({
      trackIds: [rhythm!.id],
      clipIds: [clip.id],
      start: clip.start,
      end: clip.start + clip.length,
    });
  });

  test('one press leaves it out: the words go alone, the bars stay selected', async ({
    page,
    core,
  }) => {
    core.song.tracks[1]!.clips = [];
    await openApp(page, core);
    await selectBars(page, 96, 104, 1);
    await page.keyboard.press('Control+k');
    await leaveOut(page).click();
    await expect(chip(page)).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(page.locator('.selrect')).toBeVisible();
    expect(await say(page, core, 'make the song louder')).toEqual({ text: 'make the song louder' });
    // Something else selected is a new thing to speak about.
    await selectBars(page, 80, 88, 1);
    await expect(chip(page)).toContainText('DOUBLE, bars 21–22');
    // And so are the same bars, given up and selected again.
    await leaveOut(page).click();
    await expect(chip(page)).toHaveCount(0);
    await page.mouse.click(await beatX(page, 92), await laneY(page, 1));
    await expect(page.locator('.selrect')).toHaveCount(0);
    await selectBars(page, 80, 88, 1);
    await expect(chip(page)).toContainText('DOUBLE, bars 21–22');
  });

  test('a track that is only chosen is no selection', async ({ page, core }) => {
    await openApp(page, core);
    await page.locator('.hname', { hasText: 'RHYTHM' }).click();
    await page.keyboard.press('Control+k');
    await expect(chip(page)).toHaveCount(0);
    expect(await say(page, core, 'hello')).toEqual({ text: 'hello' });
  });

  test('at its shortest, with a long name, the pop-up keeps the chip, its ✕ and the talk in view', async ({
    page,
    core,
  }) => {
    core.song.tracks[1]!.name = 'Second guitar through the small amp, bridge pickup';
    core.song.tracks[1]!.clips = [];
    await page.setViewportSize({ width: 1280, height: 720 });
    await openApp(page, core);
    await selectBars(page, 96, 104, 1);
    await page.keyboard.press('Control+k');
    const grip = (await agent(page).locator('.grip').boundingBox())!;
    await drag(page, [grip.x + 10, grip.y + 5], [600, 715], 10);
    const box = (await agent(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    expect(await charShows(page, '.agent .about', 'bars 25–26', { hit: true })).toBe(true);
    const x = (await leaveOut(page).boundingBox())!;
    expect(x.x + x.width).toBeLessThanOrEqual(box.x + box.width);
    await leaveOut(page).click({ trial: true });
    expect((await agent(page).locator('.msgs').boundingBox())!.height).toBeGreaterThan(100);
  });

  test('popped out into its own window, the agent still knows what is selected in the song', async ({
    page,
    core,
  }) => {
    core.song.tracks[1]!.clips = [];
    await openApp(page, core);
    await selectBars(page, 96, 104, 1);
    await page.keyboard.press('Control+k');
    const popup = page.waitForEvent('popup');
    await agent(page).getByRole('button', { name: 'Pop out into its own window' }).click();
    const win = await popup;
    await expect(chip(win)).toContainText('DOUBLE, bars 25–26');
    await expect(model(win, 'SONNET')).toHaveAttribute('aria-pressed', 'true');
    expect((await say(win, core, 'write something here')).focus).toMatchObject({ start: 96 });
    await page.keyboard.press('Escape');
    await expect(chip(win)).toHaveCount(0);
    expect(await say(win, core, 'louder')).not.toHaveProperty('focus');
  });
});

test.describe('when the agent cannot run', () => {
  const WHY =
    'The agent runs on Claude Code, which is not on this computer: install it and sign in.';

  test('the pop-up says what to do and that the rest works; nothing can be sent', async ({
    page,
    core,
  }) => {
    setAgent(core, { available: false, why: WHY });
    core.song.tracks[1]!.clips = [];
    await openApp(page, core);
    await selectBars(page, 96, 104, 1);
    await page.keyboard.press('Control+k');
    await expect(agent(page).locator('.msgs')).toContainText(WHY);
    await expect(agent(page).locator('.msgs')).toContainText(
      'Everything else in KrasiBeats works without the agent.',
    );
    await expect(field(page)).toBeDisabled();
    for (const button of await agent(page).locator('.chips button').all())
      await expect(button).toBeDisabled();
    await expect(agent(page).getByRole('button', { name: 'Send' })).toBeDisabled();
    // Nothing is sent, so nothing goes along.
    await expect(chip(page)).toHaveCount(0);
    // The one thing to press here has the focus, and the song's keys stay out of the pop-up.
    await expect(agent(page).getByRole('button', { name: 'Check again' })).toBeFocused();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    await expect(agent(page)).toHaveCount(0);
    expect(core.edits()).toEqual([]);
  });

  test('CHECK AGAIN finds it once it is there, and the talk begins', async ({ page, core }) => {
    setAgent(core, { available: false, why: WHY });
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    const check = agent(page).getByRole('button', { name: 'Check again' });
    await expect(check).toBeFocused();
    // Still nothing there: the same words, the same button, ready for another press.
    await page.keyboard.press('Enter');
    await core.waitFor('app.info', 2);
    await expect(check).toBeFocused();
    setAgent(core, { available: true, why: undefined });
    await page.keyboard.press('Enter');
    await expect(agent(page).locator('.msgs')).not.toContainText(WHY);
    await expect(field(page)).toBeFocused();
    expect(await say(page, core, 'hello')).toEqual({ text: 'hello' });
  });

  test('CHECK AGAIN asks anew while an older question is on its way; its late answer is not taken', async ({
    page,
    core,
  }) => {
    setAgent(core, { available: false, why: WHY });
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    await expect(agent(page).getByRole('button', { name: 'Check again' })).toBeFocused();
    // The core has answered the first press, and the answer takes its time to the window.
    let arrive: (() => void) | undefined;
    await page.route('**/api/cmd', async (route) => {
      if (arrive || route.request().postDataJSON().name !== 'app.info') return route.continue();
      const answer = await route.fetch();
      await new Promise<void>((go) => (arrive = go));
      await route.fulfill({ response: answer });
    });
    await page.keyboard.press('Enter');
    await expect.poll(() => typeof arrive).toBe('function');
    setAgent(core, { available: true, why: undefined });
    await page.keyboard.press('Enter');
    await expect(field(page)).toBeFocused();
    arrive!();
    await page.waitForTimeout(200);
    await expect(field(page)).toBeEnabled();
  });

  test('it looks by itself when the window is taken up again', async ({ page, core }) => {
    setAgent(core, { available: false, why: WHY });
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    await expect(field(page)).toBeDisabled();
    setAgent(core, { available: true, why: undefined });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(field(page)).toBeEnabled();
    await expect(field(page)).toBeFocused();
  });
});
