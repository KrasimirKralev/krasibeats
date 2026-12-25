// CHECK SYNC… in an audio track's menu: a small panel that measures each
// recording of the track against THE GRID or another track (`sync.check`), says how early or late
// it plays in words, and moves only what FIX is pressed on (`sync.fix`, one undo step). The mock
// core reads the contract (docs/api.md) and the core's words; its readings are
// scripted per clip (mock-core.ts `defaultSync`).
import type { Page } from '@playwright/test';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { makeSong } from './fixture.ts';
import { charShows, expect, openApp, test } from './helpers.ts';

const menu = (page: Page) => page.getByRole('menu', { name: /^Track / });
const item = (page: Page, name: string) =>
  menu(page).getByRole('menuitem', { name: new RegExp(`^${name}`) });
const rightClickTrack = (page: Page, trackId: string) =>
  page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });
const panel = (page: Page) => page.getByRole('dialog', { name: /^Check sync/ });
const rows = (page: Page) => panel(page).locator('.sy-row');
const fixes = (page: Page) => panel(page).getByRole('button', { name: /^Fix / });
const fixAll = (page: Page) => panel(page).getByRole('button', { name: 'FIX ALL' });
const status = (page: Page) => panel(page).locator('.sy-status');

const against = (page: Page) => panel(page).getByRole('combobox', { name: 'Measure against' });
const reads = (core: { commands: { name: string }[] }) =>
  core.commands.filter((c) => c.name === 'sync.check').length;

/** CHECK SYNC… on a track; with `ref`, AGAINST set to it and its reading in. */
async function openSync(page: Page, trackId = 't1', ref?: string): Promise<void> {
  await rightClickTrack(page, trackId);
  await item(page, 'CHECK SYNC…').click();
  await expect(panel(page)).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
  if (ref) {
    await against(page).selectOption({ label: ref });
    await expect(status(page)).toHaveText('');
    await expect(rows(page).first()).toBeVisible();
  }
}

const GRID = 'THE GRID (ROUGH, NO FIX)';
const DRUMS = 'DRUMS (ROUGH, NO FIX)';

/**
 * RHYTHM's seven recordings against DOUBLE (the first other recording, measured by default), in
 * song order: name, place (to the nearest sixteenth, so a clip moved a few ms keeps its place),
 * verdict, and what stands beside it.
 */
const TRACK_ROWS = [
  ['RHYTHM TAKE 1', '17.1.1', '31 MS LATE', 'FIX'],
  ['RHYTHM TAKE 2', '25.1.1', 'UNSURE', ''],
  ['RHYTHM TAKE 2', '25.1.4', '34 MS EARLY', 'FIX'],
  ['RHYTHM TAKE 2', '28.2.3', '18 MS LATE', 'FIX'],
  ['RHYTHM TAKE 2', '30.1.1', 'DRIFTS', ''],
  ['RHYTHM TAKE 2', '30.4.1', 'IN SYNC', '1 MS LATE'],
  ['RHYTHM TAKE 2', '36.2.1', 'IN SYNC', '2 MS EARLY'],
];
/**
 * The same against the grid and the drum notes: the reading, but no FIX (against those
 * chords read up to 30 / 15 ms late, so the core moves nothing on them).
 */
const GRID_ROWS = [
  ['RHYTHM TAKE 1', '17.1.1', '23 MS LATE', ''],
  ['RHYTHM TAKE 2', '25.1.1', 'UNSURE', ''],
  ['RHYTHM TAKE 2', '25.1.4', '41 MS EARLY', ''],
  ['RHYTHM TAKE 2', '28.2.3', 'IN SYNC', '3 MS LATE'],
  ['RHYTHM TAKE 2', '30.1.1', 'DRIFTS', ''],
  ['RHYTHM TAKE 2', '30.4.1', 'IN SYNC', '3 MS EARLY'],
  ['RHYTHM TAKE 2', '36.2.1', 'IN SYNC', 'ON THE BEAT'],
];
const DRUM_ROWS = [['RHYTHM TAKE 1', '17.1.1', 'IN SYNC', '4 MS LATE'], ...GRID_ROWS.slice(1)];
/** The rough ones' lines: why there is no FIX and what to do, then what it cannot see. */
const GRID_LINE =
  'Against the beats the reading is rough: chords can read up to 30 ms late. Pick another recording in AGAINST to fix. A part off by a whole step of the beat (a sixteenth, an eighth) reads as in sync.';
const DRUM_LINE =
  'Against the drum notes on DRUMS the reading is rough: chords can read up to 15 ms late. Pick another recording in AGAINST to fix. A part more than 200 ms off cannot be seen.';

async function rowCells(page: Page): Promise<string[][]> {
  return rows(page).evaluateAll((els) =>
    els.map((el) =>
      ['.sy-name', '.sy-at', '.sy-tag', '.sy-act'].map(
        (s) => (el.querySelector(s) as HTMLElement | null)?.innerText.trim() ?? '',
      ),
    ),
  );
}

test('CHECK SYNC… measures against another recording first, names it, moves nothing', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  await expect(menu(page)).toHaveCount(0);
  await expect(panel(page)).toHaveAccessibleName('Check sync: RHYTHM');
  // An exact reading (FIX works): the first other audio track with a recording, top to bottom.
  expect((await core.waitFor('sync.check')).args).toEqual({ trackIds: ['t1'], reference: 't3' });
  await expect(against(page)).toHaveValue('t3');
  await expect(against(page).locator('option')).toHaveText([
    'DOUBLE',
    'LEAD',
    'VOCALS',
    DRUMS,
    GRID,
  ]);
  await expect(panel(page).locator('.sy-ref')).toHaveText(
    'Against the recording on DOUBLE. A part more than 200 ms off cannot be seen.',
  );
  await expect(rows(page)).toHaveCount(7);
  expect(await rowCells(page)).toEqual(TRACK_ROWS);
  await expect(panel(page)).toContainText('Nothing moves until you press FIX.');
  // UNSURE and DRIFTS say in one plain line why there is no FIX.
  await expect(rows(page).nth(1).locator('.sy-note')).toHaveText(
    'The measure is not sure enough to move it, so it stays where it is.',
  );
  await expect(rows(page).nth(4).locator('.sy-note')).toHaveText(
    'It slips 41 ms from its start to its end: one move cannot line it up, so it stays.',
  );
  await expect(fixes(page)).toHaveCount(3);

  // The drum notes and the grid: the reading, no FIX, and the line says why.
  await against(page).selectOption({ label: DRUMS });
  expect((await core.waitFor('sync.check', 2)).args).toEqual({ trackIds: ['t1'], reference: 't5' });
  await expect(panel(page).locator('.sy-ref')).toHaveText(DRUM_LINE);
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('IN SYNC');
  expect(await rowCells(page)).toEqual(DRUM_ROWS);
  await against(page).selectOption({ label: GRID });
  expect((await core.waitFor('sync.check', 3)).args).toEqual({
    trackIds: ['t1'],
    reference: 'grid',
  });
  await expect(panel(page).locator('.sy-ref')).toHaveText(GRID_LINE);
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('23 MS LATE');
  expect(await rowCells(page)).toEqual(GRID_ROWS);
  await expect(fixes(page)).toHaveCount(0);
  await expect(fixAll(page)).toHaveCount(0);
  // The rest of the window goes on while it is open (the panel is not modal).
  await page
    .getByRole('group', { name: 'LEAD channel' })
    .getByRole('button', { name: 'Mute LEAD' })
    .click();
  await core.waitFor('track.mute');
  await expect(panel(page)).toBeVisible();
  expect(core.edits().map((c) => c.name)).toEqual(['track.mute']);
});

test.describe('in a song whose drum track has no notes', () => {
  test.use({
    coreOptions: {
      song: (() => {
        const song = makeSong();
        for (const c of song.tracks.find((t) => t.id === 't5')!.clips)
          if (c.kind === 'drums') c.notes = [];
        return song;
      })(),
    },
  });

  test('the drum track is not offered: the core would refuse it', async ({ page, core }) => {
    await openApp(page, core);
    await openSync(page);
    await expect(against(page).locator('option')).toHaveText(['DOUBLE', 'LEAD', 'VOCALS', GRID]);
  });
});

test.describe('in a song with no other recording', () => {
  test.use({
    coreOptions: {
      song: (() => {
        const song = makeSong();
        for (const t of song.tracks) if (t.kind === 'audio' && t.id !== 't1') t.clips = [];
        return song;
      })(),
    },
  });

  test('the drum notes are measured against, and the panel says FIX needs a second recording', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await openSync(page);
    expect((await core.waitFor('sync.check')).args).toEqual({ trackIds: ['t1'], reference: 't5' });
    await expect(against(page).locator('option')).toHaveText([DRUMS, GRID]);
    await expect(panel(page).locator('.sy-ref')).toHaveText(
      'Against the drum notes on DRUMS the reading is rough: chords can read up to 15 ms late. FIX needs a second recording to line up with. A part more than 200 ms off cannot be seen.',
    );
    expect(await rowCells(page)).toEqual(DRUM_ROWS);
    await expect(fixes(page)).toHaveCount(0);
    await expect(fixAll(page)).toHaveCount(0);
  });
});

test('FIX on one row moves that recording only, says how far, with the undo key, and reads again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  const before = reads(core);
  await panel(page).getByRole('button', { name: 'Fix RHYTHM TAKE 1 at 17.1.1' }).click();
  expect((await core.waitFor('sync.fix')).args).toEqual({ clipIds: ['c535'], reference: 't3' });
  await expect(status(page)).toHaveText(
    'Moved RHYTHM TAKE 1 at 17.1.1 31 ms earlier · CTRL+Z undoes it',
  );
  await core.waitFor('sync.check', before + 1);
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('IN SYNC');
  await expect(rows(page).first().locator('.sy-act')).toHaveText('ON THE BEAT');
  await expect(fixes(page)).toHaveCount(2);
  expect(core.edits().map((c) => c.name)).toEqual(['sync.fix']);
  const clip = core.song.tracks[0]!.clips.find((c) => c.id === 'c535')!;
  // 31 ms earlier at 120 bpm.
  expect(clip.start).toBeCloseTo(64 - 0.062, 4);
});

test('FIX ALL moves every late or early one as one step; Ctrl+Z puts them back and it reads again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  await expect(fixes(page)).toHaveCount(3);
  await fixAll(page).click();
  expect((await core.waitFor('sync.fix')).args).toEqual({
    clipIds: ['c535', 'c516', 'c512'],
    reference: 't3',
  });
  // Each clip as its row named it before the move.
  await expect(status(page)).toHaveText(
    'Moved 3 clips: RHYTHM TAKE 1 at 17.1.1 31 ms earlier, RHYTHM TAKE 2 at 25.1.4 34 ms later, RHYTHM TAKE 2 at 28.2.3 18 ms earlier · CTRL+Z undoes it',
  );
  await expect(fixes(page)).toHaveCount(0);
  await expect(fixAll(page)).toBeDisabled();
  const res = await fetch(`${core.url}/api/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${core.token}` },
    body: JSON.stringify({ name: 'history', args: {} }),
  });
  const history = ((await res.json()) as { result: { undo: { label: string }[] } }).result.undo;
  expect(history.map((e) => e.label)).toEqual(['Sync clips']);

  const before = reads(core);
  await page.keyboard.press('Control+z');
  await core.waitFor('undo');
  await core.waitFor('sync.check', before + 1);
  await expect(fixes(page)).toHaveCount(3);
  // The line about the moves goes with them.
  await expect(status(page)).toHaveText('');
  expect(core.song.tracks[0]!.clips.find((c) => c.id === 'c535')!.start).toBe(64);
  expect(core.commands.filter((c) => c.name === 'undo')).toHaveLength(1);
});

test('AGAINST another track measures again against it, and FIX goes by that track', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  await expect(rows(page)).toHaveCount(7);
  const before = reads(core);
  await against(page).selectOption({ label: 'LEAD' });
  expect((await core.waitFor('sync.check', before + 1)).args).toEqual({
    trackIds: ['t1'],
    reference: 't24',
  });
  await expect(panel(page).locator('.sy-ref')).toHaveText(
    'Against the recording on LEAD. A part more than 200 ms off cannot be seen.',
  );
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('15 MS LATE');
  await expect(rows(page).nth(2).locator('.sy-tag')).toHaveText('20 MS EARLY');
  await expect(fixes(page)).toHaveCount(2);
  expect(core.edits()).toEqual([]);
  await fixAll(page).click();
  expect((await core.waitFor('sync.fix')).args).toEqual({
    clipIds: ['c535', 'c516'],
    reference: 't24',
  });
});

test('against the drum notes or THE GRID: the reading, no FIX and no FIX ALL, one line why', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page, 't1', DRUMS);
  await expect(rows(page).nth(2).locator('.sy-tag')).toHaveText('41 MS EARLY');
  await expect(fixes(page)).toHaveCount(0);
  await expect(fixAll(page)).toHaveCount(0);
  // Said once, not on every row.
  await expect(panel(page).getByText(/the reading is rough/)).toHaveCount(1);
  await expect(panel(page).locator('.sy-ref')).toHaveText(DRUM_LINE);
  await against(page).selectOption({ label: GRID });
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('23 MS LATE');
  await expect(fixes(page)).toHaveCount(0);
  await expect(fixAll(page)).toHaveCount(0);
  await expect(panel(page).getByText(/the reading is rough/)).toHaveCount(1);
  // Another recording brings the FIX back.
  await against(page).selectOption({ label: 'DOUBLE' });
  await expect(fixes(page)).toHaveCount(3);
  await expect(fixAll(page)).toBeEnabled();
  await expect(panel(page).getByText(/the reading is rough/)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('Esc and ✕ close it, and the focus goes back to the track', async ({ page, core }) => {
  await openApp(page, core);
  await openSync(page);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('[data-track-name="t1"]')).toBeFocused();
  await openSync(page);
  await panel(page).getByRole('button', { name: 'Close (Esc)' }).click();
  await expect(panel(page)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('Esc in the agent opened after the panel closes the agent, not the panel', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent.getByRole('textbox', { name: 'Tell the agent' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(agent).toBeHidden();
  await expect(panel(page)).toBeVisible();
  // The next Esc is the panel's.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

test('the keyboard reaches every control, and an arrow on AGAINST measures again', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  await expect(fixes(page)).toHaveCount(3);
  const close = panel(page).getByRole('button', { name: 'Close (Esc)' });
  // The safe control has the focus: an Enter by habit closes it and moves nothing.
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(against(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(fixAll(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    panel(page).getByRole('button', { name: 'Fix RHYTHM TAKE 1 at 17.1.1' }),
  ).toBeFocused();
  await page.waitForTimeout(500);
  expect(core.edits()).toEqual([]);
  await page.keyboard.press('Enter');
  expect((await core.waitFor('sync.fix')).args).toEqual({ clipIds: ['c535'], reference: 't3' });
  // The FIX it pressed is gone (the row reads IN SYNC now): the focus stays in the panel, on the
  // safe control, never dropped to the page where Delete would take the selected clips.
  await expect(
    panel(page).getByRole('button', { name: 'Fix RHYTHM TAKE 1 at 17.1.1' }),
  ).toHaveCount(0);
  await expect(close).toBeFocused();

  await against(page).focus();
  const before = reads(core);
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(() => core.commands.filter((c) => c.name === 'sync.check').at(-1)?.args)
    .toEqual({ trackIds: ['t1'], reference: 't24' });
  expect(reads(core)).toBeGreaterThan(before);
  // The arrow chose the reference: it did not move the selected track.
  await expect(panel(page)).toBeVisible();
});

test('Delete, Backspace and the arrows on a panel button never reach the song', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  // A selected clip that Delete would take away anywhere else in the window.
  await page.locator('[data-clip-id="c990"] .cbar').click({ position: { x: 8, y: 9 } });
  const position = page.getByLabel('Position');
  const at = await position.innerText();
  await openSync(page);
  const fix = panel(page).getByRole('button', { name: 'Fix RHYTHM TAKE 2 at 25.1.4' });
  await fix.focus();
  for (const key of ['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
    await page.keyboard.press(key);
  await page.locator('button.close').focus();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(500);
  expect(core.edits()).toEqual([]);
  await expect(page.locator('[data-clip-id="c990"]')).toHaveCount(1);
  // The arrows did not move the cursor.
  expect(await position.innerText()).toBe(at);
  await expect(panel(page)).toBeVisible();
});

test('while it measures it says so and offers no FIX; a refusal says the core’s sentence', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  core.holdCommand('sync.check', true);
  await rightClickTrack(page, 't1');
  await item(page, 'CHECK SYNC…').click();
  await expect(status(page)).toHaveText('MEASURING AGAINST DOUBLE…');
  await expect(fixes(page)).toHaveCount(0);
  await expect(fixAll(page)).toBeDisabled();
  core.holdCommand('sync.check', false);
  await expect(rows(page)).toHaveCount(7);
  await expect(status(page)).toHaveText('');

  core.failNext('sync.check', 'Stop recording first, then check sync');
  await against(page).selectOption({ label: 'LEAD' });
  await expect(panel(page).getByRole('alert')).toHaveText(
    'Could not measure: Stop recording first, then check sync',
  );
  await expect(rows(page)).toHaveCount(0);
  await expect(fixAll(page)).toBeDisabled();
  await panel(page).getByRole('button', { name: 'MEASURE AGAIN' }).click();
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('15 MS LATE');
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
});

test('after FIX: what moved and what the core left where it was, each with its reason', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await openSync(page);
  await expect(fixes(page)).toHaveCount(3);
  // Between the reading and the FIX the core finds one in sync (it measures again before it
  // moves): FIX ALL moves the others and says why it left this one.
  core.syncReadings.t3!.c535 = { offsetMs: 4 };
  await fixAll(page).click();
  expect((await core.waitFor('sync.fix')).args.clipIds).toEqual(['c535', 'c516', 'c512']);
  await expect(status(page)).toHaveText(
    'Moved 2 clips: RHYTHM TAKE 2 at 25.1.4 34 ms later, RHYTHM TAKE 2 at 28.2.3 18 ms earlier · CTRL+Z undoes it. Left as it was: RHYTHM TAKE 1 at 17.1.1, in sync (4.0 ms late): nothing to move',
  );
  await expect(rows(page).first().locator('.sy-tag')).toHaveText('IN SYNC');
  expect(core.song.tracks[0]!.clips.find((c) => c.id === 'c535')!.start).toBe(64);
  // Nothing at all moved: it says so.
  core.syncReadings.t3!.c535 = { offsetMs: 30 };
  await expect(fixes(page)).toHaveCount(0);
  await against(page).selectOption({ label: DRUMS });
  await against(page).selectOption({ label: 'DOUBLE' });
  await expect(fixes(page)).toHaveCount(1);
  core.syncReadings.t3!.c535 = { offsetMs: 4 };
  await panel(page).getByRole('button', { name: 'Fix RHYTHM TAKE 1 at 17.1.1' }).click();
  await expect(status(page)).toHaveText(
    'Nothing moved. Left as it was: RHYTHM TAKE 1 at 17.1.1, in sync (4.0 ms late): nothing to move',
  );
});

test('a refused FIX says the core’s sentence and keeps the rows', async ({ page, core }) => {
  await openApp(page, core);
  await openSync(page);
  await expect(fixes(page)).toHaveCount(3);
  core.failNext('sync.fix', 'Stop recording first, then fix sync');
  await fixAll(page).click();
  await expect(panel(page).getByRole('alert')).toHaveText(
    'Could not fix: Stop recording first, then fix sync',
  );
  await expect(rows(page)).toHaveCount(7);
  await expect(fixes(page)).toHaveCount(3);
});

test('the track menu greys CHECK SYNC… on a track with nothing recorded', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await expect(page.locator('.hd')).toHaveCount(6);
  await page.locator('[data-track-name]').last().click({ button: 'right' });
  await expect(item(page, 'CHECK SYNC…')).toBeDisabled();
});

/** Eight tracks, VOCALS with two clips: the panel opened low and right in a full window. */
function eight(): Song {
  const song = makeSong();
  const vocals = song.tracks.find((t) => t.id === 't99')!;
  vocals.clips.unshift({
    ...structuredClone(vocals.clips[0] as AudioClip),
    id: 'c980',
    name: 'VERSE',
    start: 64,
    length: 16,
    takes: [{ id: 'c980k0', file: 'audio/verse-980.wav', offset: 0 }],
    activeTake: 0,
  });
  return song;
}

for (const size of [
  { width: 1280, height: 720 },
  { width: 1570, height: 824 },
]) {
  test.describe(`at ${size.width}×${size.height} with 8 tracks`, () => {
    test.use({ viewport: size, coreOptions: { song: eight() } });

    test('the panel stays inside the window and every row and FIX shows whole', async ({
      page,
      core,
    }) => {
      await openApp(page, core);
      for (let n = await page.locator('.hd').count(); n < 8; n++) {
        await page.getByRole('button', { name: 'Add an audio track' }).click();
        await expect(page.locator('.hd')).toHaveCount(n + 1);
      }
      const inside = async () => {
        const box = (await panel(page).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        expect(box.y + box.height).toBeLessThanOrEqual(size.height);
        return box;
      };
      // RHYTHM, from the mixer's name near the foot of the window.
      await page
        .getByRole('group', { name: 'RHYTHM channel' })
        .locator('.sname')
        .click({ button: 'right' });
      await item(page, 'CHECK SYNC…').click();
      await expect(rows(page)).toHaveCount(7);
      // Against the grid: every verdict, and the longest line about the reference.
      await against(page).selectOption({ label: GRID });
      await expect(panel(page).locator('.sy-ref')).toHaveText(GRID_LINE);
      await expect(rows(page).first().locator('.sy-tag')).toHaveText('23 MS LATE');
      const box = await inside();
      for (let i = 0; i < 7; i++) {
        const row = rows(page).nth(i);
        await row.scrollIntoViewIfNeeded();
        const r = (await row.boundingBox())!;
        expect(r.y).toBeGreaterThanOrEqual(box.y);
        expect(r.y + r.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
        expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
      }
      for (const text of [
        'RHYTHM',
        '23 MS LATE',
        '41 MS EARLY',
        'ON THE BEAT',
        'UNSURE',
        'so it stays.',
        'reads as in sync.',
      ]) {
        expect(await charShows(page, '.syncp', text), text).toBe(true);
      }
      // Against a track: the FIX buttons and FIX ALL show whole too.
      await against(page).selectOption({ label: 'DOUBLE' });
      await expect(fixes(page)).toHaveCount(3);
      for (const text of ['FIX ALL', '34 MS EARLY']) {
        expect(await charShows(page, '.syncp', text), text).toBe(true);
      }
      await expect(fixes(page).first()).toBeVisible();
      await inside();

      // VOCALS, near the right edge and the foot of the song area.
      await page.keyboard.press('Escape');
      await page.locator('[data-track-name="t99"]').first().scrollIntoViewIfNeeded();
      const v = (await page.locator('.hd [data-track-name="t99"]').boundingBox())!;
      await page.mouse.click(v.x + 20, v.y + 10, { button: 'right' });
      await item(page, 'CHECK SYNC…').click();
      await expect(rows(page)).toHaveCount(2);
      await inside();
    });
  });
}
