// Delete, Backspace and Ctrl+X take clips away. They mean the chosen clips while the hand is on the
// song: with something open over it, or after a press in a panel beside it, they do nothing. A clip
// that was chosen before went unseen behind it.
import type { Page } from '@playwright/test';
import { beatX, expect, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const clipEl = (page: Page, id: string) => page.locator(`.lanes .clip[data-clip-id="${id}"]`);

/** A click on the bar of c180, the clip of LEAD: it is the chosen one. */
async function choose(page: Page): Promise<void> {
  await page.mouse.click(await beatX(page, 98), await laneY(page, 2, 18));
  await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
}

async function trackMenu(page: Page, trackId: string, line?: RegExp): Promise<void> {
  await page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'DELETE TRACK' })).toBeVisible();
  if (line) await page.getByRole('menuitem', { name: line }).click();
}

const effect = (page: Page) => page.locator('[data-strip="t1"] .ins button').first();

const BEHIND: Record<string, (page: Page, core: MockCore) => Promise<void>> = {
  'the list of songs': async (page) => {
    await page.locator('.songname').click();
    await page.getByRole('menuitem', { name: 'Open song' }).click();
    await expect(page.getByRole('menuitem', { name: 'Second Song' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
  },
  'an effect that was just opened': async (page) => {
    await effect(page).click();
    await expect(page.locator('.fxed')).toBeVisible();
  },
  'a knob of an open effect': async (page) => {
    await effect(page).click();
    await page.locator('.fxed').getByRole('slider').first().focus();
  },
  'the list of effects to add': async (page) => {
    const strip = page.getByRole('group', { name: 'DOUBLE channel' });
    await strip.getByRole('button', { name: 'Add an effect' }).first().click();
    await expect(page.getByRole('menu', { name: 'Add an effect' })).toBeVisible();
  },
  'the menu of a track': (page) => trackMenu(page, 't5'),
  'the words of the window’s question': async (page) => {
    await trackMenu(page, 't1', /^MAKE DRUMS FROM THIS/);
    await page.locator('.askp .asktext').click();
  },
  'the words of EXPORT': async (page) => {
    await page.keyboard.press('Control+Shift+E');
    await page.locator('.songp').getByText('How loud', { exact: true }).click();
  },
  // The button that was pressed goes grey, and the focus falls to the page.
  'EXPORT MP3 at work': async (page, core) => {
    await page.keyboard.press('Control+Shift+E');
    const go = page.locator('.songp').getByRole('button', { name: 'Export MP3' });
    await go.focus();
    core.holdCommand('export.mp3', true);
    await page.keyboard.press('Enter');
    await expect(go).toBeDisabled();
  },
  'an UNDO of the agent': async (page, core) => {
    await page.keyboard.press('Control+k');
    const agent = page.getByRole('dialog', { name: 'Agent' });
    await agent.getByRole('textbox').fill('make the vocals louder');
    await page.keyboard.press('Enter');
    const undo = agent.getByRole('button', { name: 'Undo' });
    await expect(undo).toBeEnabled();
    await undo.focus();
    await page.keyboard.press('Enter');
    await core.waitFor('undo');
    await expect(undo).toBeDisabled();
  },
  'the words of CHECK SYNC': async (page) => {
    await trackMenu(page, 't1', /^CHECK SYNC/);
    await expect(page.locator('.syncp .sy-row').first()).toBeVisible();
    await page.locator('.syncp .sy-intro').click();
  },
};

for (const [name, open] of Object.entries(BEHIND))
  test(`the chosen clip stays when Delete is pressed on ${name}`, async ({ page, core }) => {
    await openApp(page, core);
    await choose(page);
    await open(page, core);
    const before = core.edits().length;
    for (const key of ['Delete', 'Backspace', 'Control+x']) await page.keyboard.press(key);
    await page.waitForTimeout(300);
    expect(core.edits().slice(before)).toEqual([]);
    await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
  });

for (const [name, key] of [
  ['EXPORT', 'Control+Shift+E'],
  ['the agent', 'Control+k'],
] as const)
  test(`with ${name} open beside the song, a clip clicked since is what Delete takes`, async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await page.keyboard.press(key);
    await choose(page);
    await page.keyboard.press('Delete');
    expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c180'] });
  });

test('an effect that went while its knobs were open leaves Delete to the clips', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await choose(page);
  await effect(page).click();
  await expect(page.locator('.fxed')).toBeVisible();
  // Another hand took it out (the agent, an undo): nothing is open any more.
  const effectId = core.song.tracks[0]!.effects[0]!.id;
  await fetch(`${core.url}/api/cmd`, {
    method: 'POST',
    headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'effect.remove', args: { target: 't1', effectId } }),
  });
  await expect(page.locator('.fxed')).toHaveCount(0);
  await page.keyboard.press('Delete');
  expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c180'] });
});
