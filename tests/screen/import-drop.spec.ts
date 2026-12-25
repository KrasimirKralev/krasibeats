// Sound files from outside: dropped on the timeline or picked with Ctrl+I. The path of a file
// comes from the program's own window (`kbShell`, app/preload.cjs), which the tests stand in for.
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { B1_PLACE, beatX, expect, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const shade = (page: Page) => page.locator('.dropin');
const tag = (page: Page) => page.locator('.dropin-tag');
const toasts = (page: Page) => page.locator('.toast');
const text = (page: Page) => page.locator('.toasts');

/** Rows of the test's song: 0 RHYTHM, 1 DOUBLE, 2 LEAD (free before beat 96), 3 DRUMS, 4 VOCALS. */
const LEAD = 2;
const DRUMS = 3;

/** The program's own window: it knows the path of a file, and its file picker answers `picks`. */
async function withShell(page: Page, picks: string[] = []): Promise<void> {
  await page.addInitScript((paths) => {
    (window as unknown as { kbShell: object }).kbShell = {
      // A picture dragged out of a web page has no place on the disk.
      pathForFile: (file: File) => (file.name.startsWith('page-') ? '' : `/files/${file.name}`),
      pickAudio: async () => paths,
    };
  }, picks);
}

/** Files held over a point of the window, or let go there. True when the window took them. */
async function files(
  page: Page,
  type: 'dragover' | 'drop' | 'dragleave',
  names: string[],
  [x, y]: [number, number],
): Promise<boolean> {
  return page.evaluate(
    ({ type, names, x, y }) => {
      const dt = new DataTransfer();
      for (const n of names) dt.items.add(new File(['sound'], n));
      const e = new DragEvent(type, {
        dataTransfer: dt,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      });
      (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(e);
      return e.defaultPrevented;
    },
    { type, names, x, y },
  );
}

const at = async (page: Page, beat: number, row: number): Promise<[number, number]> => [
  await beatX(page, beat),
  await laneY(page, row),
];
const imported = (core: MockCore) => core.edits().filter((c) => c.name === 'audio.import');

test('a file over a free place of a track is shown there, and dropped it lands there', async ({
  page,
  core,
}) => {
  await withShell(page);
  await openApp(page, core);
  // 72.1: the grid takes it to 72, bar 19.
  const point = await at(page, 72.1, LEAD);
  await files(page, 'dragover', ['riff.wav'], point);
  await expect(tag(page)).toHaveText('ON LEAD AT 19.1.1');
  const on = (await shade(page).boundingBox())!;
  const lane = (await page.locator('.lane[data-lane="t24"]').boundingBox())!;
  expect(on.y).toBeCloseTo(lane.y, 0);
  expect(on.height).toBeCloseTo(lane.height, 0);
  const line = (await page.locator('.dropin-line').boundingBox())!;
  expect(line.x + line.width / 2).toBeCloseTo(await beatX(page, 72), -1);
  expect(core.edits()).toEqual([]);

  await files(page, 'drop', ['riff.wav'], point);
  expect((await core.waitFor('audio.import')).args).toEqual({
    paths: ['/files/riff.wav'],
    trackId: 't24',
    at: 72,
  });
  const clip = page.locator('[data-lane="t24"] .clip[aria-label^="riff"]');
  await expect(clip).toBeVisible();
  // The new clip is the selected one, which stands 2 px up and left: the next key is about it.
  await expect(clip).toHaveClass(/sel/);
  expect(Math.abs((await clip.boundingBox())!.x + 2 - (await beatX(page, 72)))).toBeLessThan(1);
  await expect(shade(page)).toHaveCount(0);
  await expect(toasts(page)).toHaveText(/^riff is on LEAD · CTRL\+Z takes it out/);
});

test('on a clip, on drums and under the last track the shade says NEW TRACK, and so it is', async ({
  page,
  core,
}) => {
  await withShell(page);
  await openApp(page, core);
  // Without the mixer there is room under the last track.
  await page.keyboard.press('KeyM');
  await expect(page.locator('.mixer')).toHaveCount(0);
  await files(page, 'dragover', ['riff.wav'], await at(page, 104, LEAD));
  await expect(tag(page)).toHaveText('NEW TRACK UNDER LEAD AT 27.1.1');
  await files(page, 'dragover', ['riff.wav'], await at(page, 72, DRUMS));
  await expect(tag(page)).toHaveText('NEW TRACK UNDER DRUMS AT 19.1.1');
  await files(page, 'drop', ['riff.wav'], await at(page, 72, DRUMS));
  expect((await core.waitFor('audio.import')).args).toEqual({
    paths: ['/files/riff.wav'],
    trackId: 't5',
    at: 72,
  });
  await expect(page.locator('.hname')).toHaveText([
    'RHYTHM',
    'DOUBLE',
    'LEAD',
    'DRUMS',
    'riff',
    'VOCALS',
  ]);
  await expect(text(page)).toContainText('DRUMS is a drum track, so the file is on a new track');

  // Under the last track: no track in the command, and the new ones go to the bottom.
  const free = await at(page, 80, 6);
  await files(page, 'dragover', ['b.wav', 'c.wav'], free);
  await expect(tag(page)).toHaveText('2 NEW TRACKS AT 21.1.1');
  await files(page, 'drop', ['b.wav', 'c.wav'], free);
  expect((await core.waitFor('audio.import', 2)).args).toEqual({
    paths: ['/files/b.wav', '/files/c.wav'],
    at: 80,
  });
  await expect(page.locator('.hname').last()).toHaveText('c');
  await expect(text(page)).toContainText('2 files are on new tracks · CTRL+Z takes them out');
});

test('while the files are read their place says so, and the rest of the window goes on', async ({
  page,
  core,
}) => {
  await withShell(page);
  await openApp(page, core);
  core.holdCommand('audio.import', true);
  await files(page, 'drop', ['Long take.flac'], await at(page, 72, LEAD));
  await expect(tag(page)).toHaveText('IMPORTING Long take.flac…');
  const x = async () => (await page.locator('.dropin-line').boundingBox())!.x + 4;
  expect(Math.abs((await x()) - (await beatX(page, 72)))).toBeLessThanOrEqual(1);
  // It is a place in the song, not on the screen: a page back it stands further right.
  await page.keyboard.press('PageUp');
  const paged = await beatX(page, 72, { ...B1_PLACE, start: 0 });
  await expect.poll(async () => Math.abs((await x()) - paged)).toBeLessThanOrEqual(1);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('Space');
  await core.waitFor('transport.play');
  // The answer is not the end of it: until the song shows the clip, the place says so.
  core.holdSongEvents(true);
  core.holdCommand('audio.import', false);
  await expect(tag(page)).toBeVisible();
  core.holdSongEvents(false);
  await expect(tag(page)).toHaveCount(0);
  await expect(page.locator('[data-lane="t24"] .clip[aria-label^="Long take"]')).toBeVisible();
});

test('a clip clicked while the files are read stays the chosen one', async ({ page, core }) => {
  await withShell(page);
  await openApp(page, core);
  core.holdCommand('audio.import', true);
  await files(page, 'drop', ['riff.wav'], await at(page, 72, LEAD));
  await core.waitFor('audio.import');
  await page.mouse.click(await beatX(page, 70), await laneY(page, 0, 20));
  await expect(page.locator('.lanes .clip[data-clip-id="c535"]')).toHaveClass(/sel/);
  core.holdCommand('audio.import', false);
  await expect(toasts(page)).toHaveText(/^riff is on LEAD/);
  await expect(page.locator('.lanes .clip.sel')).toHaveCount(1);
  await expect(page.locator('.hd.selected')).toContainText('RHYTHM');
  // The next key is about the clip that was clicked, not about what just arrived.
  await page.keyboard.press('Delete');
  expect((await core.waitFor('clip.delete')).args).toEqual({ clipIds: ['c535'] });
});

test('an empty song: files go on its card as beside it, and the card makes room for their place', async ({
  page,
  core,
}) => {
  await withShell(page);
  for (const track of core.song.tracks) track.clips = [];
  core.song.session.loop.on = false;
  await openApp(page, core, { empty: true, place: { start: 0, pxPerBeat: 15.5, cursor: 0 } });
  const card = page.getByRole('region', { name: 'Empty song' });
  const box = (await card.boundingBox())!;
  const middle: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  await files(page, 'dragover', ['riff.wav'], middle);
  await expect(tag(page)).toHaveText(/^(ON|NEW TRACK UNDER) [A-Z]+ AT \d+\.\d\.\d$/);
  await expect(card).toBeHidden();
  await files(page, 'dragleave', ['riff.wav'], middle);
  await expect(shade(page)).toHaveCount(0);
  await expect(card).toBeVisible();
  // Let go there: its place says that the file is being read, with nothing over it.
  core.holdCommand('audio.import', true);
  await files(page, 'drop', ['riff.wav'], middle);
  await expect(tag(page)).toHaveText('IMPORTING riff.wav…');
  await expect(card).toBeHidden();
  core.holdCommand('audio.import', false);
  await expect(page.locator('.clip[aria-label^="riff"]')).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('what cannot be read is named with the reason; nothing readable is the core’s sentence', async ({
  page,
  core,
}) => {
  await withShell(page);
  await openApp(page, core);
  await files(page, 'drop', ['riff.wav', 'notes.txt'], await at(page, 72, LEAD));
  await core.waitFor('audio.import');
  await expect(text(page)).toContainText(
    'Not imported: notes.txt (it is not a sound file, or it is damaged)',
  );
  await expect(page.locator('[data-lane="t24"] .clip[aria-label^="riff"]')).toBeVisible();

  await files(page, 'drop', ['notes.txt'], await at(page, 80, LEAD));
  await expect(text(page)).toContainText(
    'Could not import notes.txt: it is not a sound file, or it is damaged',
  );
  await expect(shade(page)).toHaveCount(0);
  // From a web page there is no file behind the picture.
  await files(page, 'drop', ['page-cover.png'], await at(page, 80, LEAD));
  await expect(text(page)).toContainText('page-cover.png is not a file on this computer');
  // More than one import takes: said here, with the number, and nothing is sent.
  const many = Array.from({ length: 33 }, (_, i) => `${i}.wav`);
  await files(page, 'drop', many, await at(page, 80, LEAD));
  await expect(text(page)).toContainText('33 files are too many: 32 at a time');
  expect(imported(core)).toHaveLength(2);
});

test('beside the timeline files are refused, and the window never opens one', async ({
  page,
  core,
}) => {
  await withShell(page);
  await openApp(page, core);
  const mixer = (await page.locator('.mixer').boundingBox())!;
  const point: [number, number] = [mixer.x + 40, mixer.y + 40];
  // Not taken it would open in place of the program.
  expect(await files(page, 'dragover', ['riff.wav'], point)).toBe(true);
  expect(await files(page, 'drop', ['riff.wav'], point)).toBe(true);
  await expect(shade(page)).toHaveCount(0);
  // Held over the song and taken out of the window: the shade goes.
  await files(page, 'dragover', ['riff.wav'], await at(page, 72, LEAD));
  await expect(shade(page)).toHaveCount(1);
  await files(page, 'dragleave', ['riff.wav'], await at(page, 72, LEAD));
  await expect(shade(page)).toHaveCount(0);
  // A menu or a panel over the lanes is not the song.
  await page.mouse.click(await beatX(page, 70), await laneY(page, LEAD), { button: 'right' });
  const menu = (await page.getByRole('menu', { name: 'Edit' }).boundingBox())!;
  await files(page, 'dragover', ['riff.wav'], [menu.x + 40, menu.y + 40]);
  await expect(shade(page)).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(core.edits()).toEqual([]);
});

test('a real drag from the desktop: copy over the lanes, no beside them; cancelled the shade goes', async ({
  page,
  core,
}) => {
  await withShell(page);
  await openApp(page, core);
  // The effect is the pointer's look, and what lets a drop happen at all; the browser only takes
  // it from a drag of its own, not from an event made by a test.
  await page.evaluate(() => {
    window.addEventListener('dragover', (e) => {
      document.body.dataset.effect = e.dataTransfer!.dropEffect;
    });
  });
  const cdp = await page.context().newCDPSession(page);
  const file = fileURLToPath(import.meta.url);
  type Step = 'dragEnter' | 'dragOver' | 'dragCancel' | 'drop';
  const real = async (p: [number, number], ...steps: Step[]) => {
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    for (const type of steps)
      await cdp.send('Input.dispatchDragEvent', { type, x: p[0], y: p[1], data });
  };
  const lane = await at(page, 72, LEAD);
  await real(lane, 'dragEnter', 'dragOver');
  await expect(tag(page)).toHaveText('ON LEAD AT 19.1.1');
  await expect(page.locator('body')).toHaveAttribute('data-effect', 'copy');
  const mixer = (await page.locator('.mixer').boundingBox())!;
  // On a new element the browser enters it first, then is over it.
  await real([mixer.x + 40, mixer.y + 40], 'dragOver', 'dragOver');
  await expect(shade(page)).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-effect', 'none');
  await real(lane, 'dragOver', 'dragOver');
  await expect(shade(page)).toHaveCount(1);
  // Cancelled this way the page is not told at all; the pointer coming back tells it.
  await real(lane, 'dragCancel');
  await page.mouse.move(lane[0] + 20, lane[1]);
  await expect(shade(page)).toHaveCount(0);

  await real(lane, 'dragEnter', 'dragOver', 'drop');
  expect((await core.waitFor('audio.import')).args).toMatchObject({
    paths: ['/files/import-drop.spec.ts'],
    trackId: 't24',
  });
});

test('in a browser: import works in the program’s own window, for a drop and for Ctrl+I', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const point = await at(page, 72, LEAD);
  await files(page, 'dragover', ['riff.wav'], point);
  // Nothing is promised that will not happen.
  await expect(shade(page)).toHaveCount(0);
  await files(page, 'drop', ['riff.wav'], point);
  await expect(text(page)).toContainText('Import works in the program’s own window');
  await expect(toasts(page)).toHaveCount(0, { timeout: 8000 });
  await page.keyboard.press('Control+i');
  await expect(text(page)).toContainText('Import works in the program’s own window');
  expect(core.edits()).toEqual([]);
});

test('Ctrl+I: the picked file goes on the chosen track at the cursor', async ({ page, core }) => {
  await withShell(page, ['/files/solo idea.mp3']);
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 70), await laneY(page, LEAD));
  await page.keyboard.press('Control+i');
  expect((await core.waitFor('audio.import')).args).toEqual({
    paths: ['/files/solo idea.mp3'],
    trackId: 't24',
    at: 70,
  });
  await expect(page.locator('[data-lane="t24"] .clip[aria-label^="solo idea"]')).toBeVisible();
  // In a text field the key is not a shortcut.
  await page.locator('.hname').first().dblclick();
  await page.keyboard.press('Control+i');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  expect(imported(core)).toHaveLength(1);
});

test('Ctrl+I with nothing picked does nothing', async ({ page, core }) => {
  await withShell(page, []);
  await openApp(page, core);
  await page.keyboard.press('Control+i');
  await page.waitForTimeout(300);
  await expect(shade(page)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('during a take the core refuses, and its sentence is shown', async ({ page, core }) => {
  await withShell(page);
  await openApp(page, core);
  core.failNext('audio.import', 'Stop recording first');
  await files(page, 'drop', ['riff.wav'], await at(page, 72, LEAD));
  await expect(text(page)).toContainText('Stop recording first');
  await expect(shade(page)).toHaveCount(0);
});
