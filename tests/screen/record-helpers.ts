// The panel DRUMS FROM A LINK as the tests use it.
import type { Page } from '@playwright/test';
import type { DrumClip } from '../../core/src/model/types.ts';
import { expect, openApp, type OpenOptions } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

export const LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
export const OTHER_LINK = 'https://youtu.be/9bZkp7q19f0';
export const TITLE = 'Some Band - A Song';

export const panel = (page: Page) => page.getByRole('dialog', { name: 'Drums from a link' });
export const field = (page: Page) => panel(page).getByRole('textbox', { name: /^YouTube link/ });
export const button = (page: Page, name: string | RegExp) =>
  panel(page).getByRole('button', { name });
export const result = (page: Page) => panel(page).getByRole('region', { name: 'What was written' });
export const bar = (page: Page) => panel(page).getByRole('progressbar');
export const toast = (page: Page) => page.locator('.toast');
export const calls = (core: MockCore) =>
  core.commands.filter((c) => c.name === 'drums.fromRecord').map((c) => c.args);
/** The clips a record was written to. */
export const written = (core: MockCore) =>
  core.song.tracks.flatMap((t) => t.clips).filter((c) => c.name === TITLE) as DrumClip[];

export async function open(page: Page): Promise<void> {
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Drums from a link…' }).click();
  await expect(panel(page)).toBeVisible();
}

/** The drums of LINK, written with the panel. */
export async function write(page: Page, core: MockCore, opts: OpenOptions = {}): Promise<void> {
  await openApp(page, core, opts);
  await open(page);
  await field(page).fill(LINK);
  await page.keyboard.press('Enter');
  await expect(result(page)).toBeVisible();
}

/** Presses a correction and waits until its clip is written and the panel is ready again. */
export async function correct(page: Page, core: MockCore, name: string | RegExp): Promise<void> {
  const before = calls(core).length;
  await button(page, name).click();
  await expect.poll(() => calls(core).length).toBe(before + 1);
  await expect(button(page, 'A beat later')).toBeEnabled();
}

/** Something copied in another program: it only shows in the system's clipboard. */
export async function copiedElsewhere(page: Page, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
}
