// DRUMS FROM A LINK…: a link typed, pasted or dropped in, the drums of its record written on a drum
// track, and a reading that was counted wrong put right with one press.
import { expect, meanwhile, openApp, test } from './helpers.ts';
import { setSound } from './mock-devices.ts';
import { setRecord } from './mock-record.ts';
import {
  bar,
  button,
  calls,
  copiedElsewhere,
  field,
  LINK,
  open,
  panel,
  result,
  TITLE,
  toast,
  write,
  written,
} from './record-helpers.ts';

test('a link typed in: how far it is, then what was written; one Ctrl+Z takes it back', async ({
  page,
  core,
}) => {
  // A minute of it reaches the clips of DRUMS, which start at bar 17: it gets a track of its own.
  setRecord(core, { seconds: 60 });
  await openApp(page, core);
  await open(page);
  await expect(field(page)).toBeFocused();
  await expect(button(page, 'Write drums')).toBeDisabled();
  await field(page).fill('some drums');
  await expect(panel(page)).toContainText('This is not a link to a YouTube video');
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Enter');
  expect(calls(core)).toEqual([]);

  core.holdCommand('drums.fromRecord', true);
  await field(page).fill(LINK);
  await expect(panel(page)).not.toContainText('This is not a link');
  await page.keyboard.press('Enter');
  expect((await core.waitFor('drums.fromRecord')).args).toEqual({ link: LINK, feel: 'record' });
  await expect(panel(page).getByRole('status')).toHaveText('Getting ready…');
  core.emit('reading', { step: 'fetch', part: 0.4 });
  await expect(bar(page)).toHaveAttribute('aria-valuenow', '40');
  await expect(panel(page).getByRole('status')).toHaveText('Fetching the sound…');
  core.emit('reading', { step: 'hear', part: 0.85 });
  await expect(panel(page).getByRole('status')).toHaveText('Listening to the drums…');
  await expect(bar(page)).toHaveAttribute('aria-valuenow', '85');
  // One record at a time.
  await expect(field(page)).toBeDisabled();
  await expect(button(page, 'Write drums')).toBeDisabled();
  core.holdCommand('drums.fromRecord', false);

  await expect(result(page)).toContainText(TITLE);
  // 32 bars at 128, a hat on every eighth and a drum on every beat.
  await expect(result(page)).toContainText('384 hits in 32 bars at 128 bpm, on DRUMS 2');
  await expect(bar(page)).toHaveCount(0);
  await expect(result(page)).not.toContainText('Not sure');
  // The panel says it: no toast beside it.
  await expect(toast(page)).toHaveCount(0);
  // Right under DRUMS, where the core puts it.
  await expect(page.locator('[data-track-name]:text("DRUMS")')).toHaveText(['DRUMS', 'DRUMS 2']);
  expect(written(core)).toHaveLength(1);

  await button(page, 'Close').click();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.hd')).toHaveCount(5);
  // It is not in the song any more: nothing left to correct.
  await open(page);
  await expect(field(page)).toHaveValue(LINK);
  await expect(result(page)).toHaveCount(0);
});

test('a link copied in the browser and pasted on the song: Enter writes the drums', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await copiedElsewhere(page, `  ${LINK}&t=42s\n`);
  await page.keyboard.press('Control+v');
  await expect(field(page)).toHaveValue(`${LINK}&t=42s`);
  await expect(button(page, 'Write drums')).toBeFocused();
  await page.keyboard.press('Enter');
  expect((await core.waitFor('drums.fromRecord')).args.link).toBe(`${LINK}&t=42s`);
  await expect(result(page)).toBeVisible();

  // Any other text does nothing.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await copiedElsewhere(page, 'a line of a letter');
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(300);
  await expect(panel(page)).toHaveCount(0);
  expect(core.edits().map((c) => c.name)).toEqual(['drums.fromRecord']);
});

test('a link dragged in from the browser opens it too; another link is refused in words', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const drop = (link: string) =>
    page.evaluate((link) => {
      const taken = (['dragover', 'drop'] as const).map((type) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData('text/uri-list', link);
        const e = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
        document.querySelector('.lanes')!.dispatchEvent(e);
        return e.defaultPrevented;
      });
      return taken;
    }, link);
  // Taken in both cases: the browser would open a link that nobody takes in place of the program.
  expect(await drop('https://example.org/a-page')).toEqual([true, true]);
  await expect(toast(page)).toContainText('This is not a link to a YouTube video');
  await expect(panel(page)).toHaveCount(0);
  expect(await drop(LINK)).toEqual([true, true]);
  await expect(field(page)).toHaveValue(LINK);
  await expect(button(page, 'Write drums')).toBeFocused();
  expect(core.edits()).toEqual([]);
});

test('half and twice the tempo, a beat later, on the grid: counted again in its place', async ({
  page,
  core,
}) => {
  await write(page, core);
  // 16 bars end where the clips of DRUMS start: there is room for them on that track.
  await expect(result(page)).toContainText('192 hits in 16 bars at 128 bpm, on DRUMS');
  const clip = () => written(core)[0]!;
  const first = clip().id;
  await button(page, 'Half · 64').click();
  await expect(result(page)).toContainText('96 hits in 8 bars at 64 bpm, on DRUMS');
  expect(calls(core).at(-1)).toEqual({ link: LINK, bpm: 64, feel: 'record', instead: first });
  expect(written(core)).toHaveLength(1);
  const second = clip().id;
  await button(page, 'A beat later').click();
  await expect.poll(() => clip().id).not.toBe(second);
  expect(calls(core).at(-1)).toMatchObject({ bpm: 64, shift: 1, instead: second });
  await expect(button(page, 'A beat later')).toBeEnabled();
  await button(page, 'A beat later').click();
  await expect.poll(() => calls(core).at(-1)?.shift).toBe(2);
  await expect(button(page, 'On the grid')).toBeEnabled();

  await expect(button(page, 'As on the record')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'On the grid').click();
  await expect(button(page, 'On the grid')).toHaveAttribute('aria-pressed', 'true');
  expect(calls(core).at(-1)).toMatchObject({ bpm: 64, shift: 2, feel: 'grid' });
  await expect.poll(() => clip().notes[0]!.beat).toBe(0);
  // Another tempo finds the start of the bar anew.
  await button(page, 'Double · 128').click();
  await expect(result(page)).toContainText('192 hits in 16 bars at 128 bpm');
  expect(calls(core).at(-1)).toMatchObject({ bpm: 128, feel: 'grid' });
  expect(calls(core).at(-1)).not.toHaveProperty('shift');
  // One clip all the time, on the same track.
  expect(written(core)).toHaveLength(1);
  await expect(page.locator('.hd')).toHaveCount(5);
});

test('a tempo no song can have is not offered', async ({ page, core }) => {
  setRecord(core, { bpm: 170, seconds: 20 });
  await write(page, core);
  await expect(button(page, 'Half · 85')).toBeEnabled();
  await expect(button(page, 'Double')).toBeDisabled();
});

test('it says when it is not sure, until a hand has put it right', async ({ page, core }) => {
  setRecord(core, { sure: 0.52 });
  await write(page, core);
  await expect(result(page)).toContainText('Not sure about the tempo or where the bar starts');
  await button(page, 'A beat earlier').click();
  await expect.poll(() => calls(core).at(-1)?.shift).toBe(-1);
  await expect(result(page)).not.toContainText('Not sure');
});

test('STOP ends it: nothing is written, and nothing is said in red', async ({ page, core }) => {
  await openApp(page, core);
  await open(page);
  core.holdCommand('drums.fromRecord', true);
  await field(page).fill(LINK);
  await page.keyboard.press('Enter');
  await core.waitFor('drums.fromRecord');
  core.emit('reading', { step: 'hear', part: 0.2 });
  await button(page, 'Stop').click();
  await core.waitFor('drums.stopReading');
  await expect(bar(page)).toHaveCount(0);
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
  await expect(toast(page)).toHaveCount(0);
  await expect(button(page, 'Write drums')).toBeEnabled();
  expect(written(core)).toEqual([]);
  // The link is still there: once more.
  await button(page, 'Write drums').click();
  await expect(result(page)).toBeVisible();
});

test('what the core refuses stands in the panel, and the link stays to try again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await open(page);
  core.failNext('drums.fromRecord', 'Could not read this link: the video is private');
  await field(page).fill(LINK);
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('alert')).toHaveText(
    'Could not read this link: the video is private',
  );
  await expect(field(page)).toHaveValue(LINK);
  await button(page, 'Write drums').click();
  await expect(result(page)).toBeVisible();
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
});

test('closed it goes on: the status bar says so and brings it back, a toast tells the end', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await open(page);
  core.holdCommand('drums.fromRecord', true);
  await field(page).fill(LINK);
  await page.keyboard.press('Enter');
  await core.waitFor('drums.fromRecord');
  core.emit('reading', { step: 'fetch', part: 0.5 });
  const pill = page.getByRole('button', { name: 'Fetching the sound: open the panel' });
  await expect(bar(page)).toBeVisible();
  await expect(pill).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(pill).toContainText('50 %');
  await pill.click();
  await expect(bar(page)).toHaveAttribute('aria-valuenow', '50');
  await page.keyboard.press('Escape');
  core.holdCommand('drums.fromRecord', false);
  await expect(toast(page)).toContainText('Drums written: 192 hits in 16 bars at 128 bpm');
  await expect(toast(page)).toContainText(/ctrl\+z undoes it/i);
  await expect(page.locator('.readpill')).toHaveCount(0);
  // The panel still knows it, to put it right.
  await open(page);
  await expect(button(page, 'Half · 64')).toBeEnabled();
});

for (const width of [1280, 1440, 1570, 1600])
  test(`at ${width} px it leaves the undo buttons their place, beside a solo and a long device name`, async ({
    page,
    core,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const [, second] = core.song.tracks;
    second!.name = 'RHYTHM GUITAR LEFT DOUBLED';
    core.song.session.tracks[second!.id]!.solo = true;
    setSound(core, { device: 'Extraordinarily Long Interface Name 18i20 USB' });
    await openApp(page, core);
    core.emit('reading', { step: 'hear', part: 0.99 });
    await expect(page.locator('.readpill')).toHaveText('Listening 99 %');
    const status = (await page.locator('.status').boundingBox())!;
    const redo = (await page.locator('.status .histbtn.redo').boundingBox())!;
    expect(redo.x + redo.width).toBeLessThanOrEqual(status.x + status.width);
  });

test('a record the agent has read shows how far it is, with a STOP', async ({ page, core }) => {
  await openApp(page, core);
  core.emit('reading', { step: 'hear', part: 0.3 });
  await page.getByRole('button', { name: 'Listening to the drums: open the panel' }).click();
  await expect(bar(page)).toHaveAttribute('aria-valuenow', '30');
  await expect(field(page)).toBeDisabled();
  await button(page, 'Stop').click();
  await core.waitFor('drums.stopReading');
  core.emit('reading', null);
  await expect(field(page)).toBeEnabled();
});

test('another song forgets the record of the one before', async ({ page, core }) => {
  await write(page, core);
  await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
  await open(page);
  await expect(result(page)).toHaveCount(0);
});

test('all of it with the keyboard, and Esc gives the focus back', async ({ page, core }) => {
  await write(page, core);
  // From WRITE DRUMS down through what can be put right.
  await button(page, 'Write drums').focus();
  for (const name of [/^Half/, /^Double/, 'A beat earlier', 'A beat later', 'As on the record']) {
    await page.keyboard.press('Tab');
    await expect(button(page, name)).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect.poll(() => calls(core).at(-1)?.shift).toBe(1);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.songname')).toBeFocused();
});
