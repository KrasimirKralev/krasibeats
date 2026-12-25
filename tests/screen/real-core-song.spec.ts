// The song menu's panels and the agent pop-up against the real core (fake engine): that they ask for
// what the core has, and read what it answers. Their looks and corners are tested with the mock.
import type { Song } from '../../core/src/model/types.ts';
import { readdir } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { test, type RealCore } from './real-core.ts';

// One core for the file: the tests take turns on it.
test.describe.configure({ mode: 'serial' });

let page: Page;
const song = async (real: RealCore) => (await real.cmd<{ song: Song }>('song.get')).song;
const versions = async (real: RealCore) =>
  (await real.cmd<{ versions: { tracks: number; clips: number }[] }>('song.versions')).versions;
const counts = async (real: RealCore) => {
  const { tracks } = await song(real);
  return { tracks: tracks.length, clips: tracks.flatMap((t) => t.clips).length };
};
const panel = (name: string) => page.getByRole('dialog', { name });

async function fromMenu(line: string | RegExp): Promise<void> {
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: line }).click();
}

test.beforeAll(async ({ browser, real }) => {
  test.skip(!real, 'no real core: set KB_REAL_CORE_CONFIG or add core/src/main.ts');
  if (!real) return;
  await real.cmd('song.new', { name: 'Menu Smoke' });
  page = await browser.newPage();
  await page.addInitScript(() => localStorage.clear());
  await page.goto(`${real.url}/#t=${real.token}`);
  await expect(page.locator('.songname')).toContainText('MENU SMOKE');
});

test.afterAll(async () => {
  await page?.close();
});

test('a new song shows the first steps, until its first clip', async ({ real }) => {
  if (!real) return;
  const first = page.getByRole('region', { name: 'Empty song' });
  await expect(first).toBeVisible();
  const { trackId } = await real.cmd('track.add', { kind: 'drums', name: 'KIT' });
  await real.cmd('drums.addClip', { trackId, start: 0, length: 8 });
  await expect(page.locator('.clip')).toHaveCount(1);
  await expect(first).toHaveCount(0);
});

test('the menu ends on the version of the core, and OPEN SONG says when it was changed', async ({
  real,
}) => {
  if (!real) return;
  const { version } = await real.cmd<{ version: string }>('app.info');
  await page.locator('.songname').click();
  await expect(page.locator('.songmenu .ver')).toHaveText(`KrasiBeats ${version}`);
  await page.getByRole('menuitem', { name: 'Open song' }).click();
  await expect(page.locator('.songmenu')).toContainText(/MENU SMOKE\s*TODAY \d\d:\d\d/i);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.songmenu')).toHaveCount(0);
});

test('an earlier version comes back, and CTRL+Z returns to the song before', async ({ real }) => {
  if (!real) return;
  // The core keeps the first copy of a song when it saves the first change.
  await expect.poll(async () => (await versions(real)).length).toBe(1);
  const kept = (await versions(real))[0]!;
  await real.cmd('track.add', { kind: 'audio', name: 'GUITAR' });
  const now = await counts(real);
  expect(now.tracks).toBe(kept.tracks + 1);

  await fromMenu('Earlier versions…');
  const rows = panel('Earlier versions').getByRole('listitem');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${kept.tracks} tracks · `);
  await rows.getByRole('button').click();
  await expect(page.locator('.toast')).toContainText('CTRL+Z returns to where you were');
  await expect(page.locator('.hd')).toHaveCount(kept.tracks);
  expect(await counts(real)).toEqual({ tracks: kept.tracks, clips: kept.clips });
  // The song before is a version of its own now.
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${now.tracks} tracks · `);
  await expect(rows.last()).toContainText('YOU ARE HERE');

  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.hd')).toHaveCount(now.tracks);
  expect(await counts(real)).toEqual(now);
});

test('stems: the panel names the folder the core wrote them to', async ({ real }) => {
  if (!real) return;
  await page.keyboard.press('Control+Shift+E');
  const exp = panel('Export');
  await exp.getByRole('radio', { name: /^STEMS/ }).check();
  await exp.getByRole('button', { name: 'Export stems' }).click();
  const saved = exp.locator('.xp-saved p').first();
  await expect(saved).toHaveText(/^Saved: 1 stem in \/.+-stems$/, { timeout: 10_000 });
  const folder = (await saved.textContent())!.replace('Saved: 1 stem in ', '');
  expect(await readdir(folder)).toEqual(['01 KIT.wav']);
});

test('an MP3: the panel names the file and how loud it came out', async ({ real }) => {
  if (!real) return;
  const { ffmpeg } = await real.cmd<{ ffmpeg: boolean }>('app.info');
  test.skip(!ffmpeg, 'there is no ffmpeg on this computer');
  const exp = panel('Export');
  await exp.getByRole('radio', { name: /^MP3/ }).check();
  await exp.getByRole('radio', { name: /^STREAMING/ }).check();
  await exp.getByRole('button', { name: 'Export MP3' }).click();
  const saved = exp.locator('.xp-saved p');
  await expect(saved.first()).toHaveText(/^Saved: \/.+\.mp3$/, { timeout: 20_000 });
  await expect(saved.last()).toHaveText(/^Loudness −1[34]\.\d LUFS · peak −\d+\.\d dB$/);
});

test('OPUS in the agent pop-up is the model of the core from then on', async ({ real }) => {
  if (!real) return;
  const model = async () => (await real.cmd('app.info')).agent.model;
  expect(await model()).toBe('sonnet');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const opus = panel('Agent').getByRole('button', { name: 'OPUS' });
  await opus.click();
  await expect.poll(model).toBe('opus');
  await expect(opus).toHaveAttribute('aria-pressed', 'true');
});

test('a message goes to the agent with what is selected in the song', async ({ real }) => {
  if (!real) return;
  await page.keyboard.press('Escape');
  await page.locator('.clip').first().click();
  await page.keyboard.press('Control+k');
  const pop = panel('Agent');
  await expect(pop.getByRole('group', { name: 'Selected in the song' })).toBeVisible();
  const answered = page.waitForResponse((r) =>
    (r.request().postData() ?? '').includes('"agent.send"'),
  );
  const field = pop.getByRole('textbox', { name: 'Tell the agent' });
  await field.fill('make it louder');
  await field.press('Enter');
  const answer = await answered;
  expect(answer.request().postDataJSON().args.focus).toBeTruthy();
  // The core refuses a word it does not know: it took this one.
  expect(await answer.json()).toMatchObject({ ok: true });
});

test('OPEN THE DEMO SONG on a new song: the core builds it, the window shows it', async ({
  real,
}) => {
  if (!real) return;
  await page.keyboard.press('Escape');
  await real.cmd('song.new', { name: 'Empty Again' });
  await page.getByRole('button', { name: 'Open the demo song' }).click();
  await expect(page.locator('.songname')).toContainText('DEMO SONG', { timeout: 20_000 });
  await expect(page.locator('.clip').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Empty song' })).toHaveCount(0);
  expect((await counts(real)).clips).toBeGreaterThan(0);
});
