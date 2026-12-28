// Every piece of text the window shows must be readable in both styles (WCAG AA): 4.5:1, or 3:1
// for large text (24 px and up, or 18.66 px and up in bold). Found once: in Night the AGENT
// button and the REVERB strip's name were dark text on a dark box.
import { lowIn } from './contrast-audit.ts';
import { beatX, expect, holdTime, laneY, openApp, test } from './helpers.ts';

// Two songs share the open song's name, so the song list shows its folder labels.
const DIR = '/home/test/Music/KrasiBeats';
test.use({
  coreOptions: {
    meters: true,
    songs: [
      { name: 'Guitar-Test', path: `${DIR}/Guitar-Test`, modified: '2026-01-20T20:00:00.000Z' },
      { name: 'Guitar-Test', path: `${DIR}/Guitar-Test 2`, modified: '2026-01-20T19:00:00.000Z' },
      { name: 'Second Song', path: `${DIR}/Second Song`, modified: '2026-01-19T19:00:00.000Z' },
    ],
  },
});

for (const style of ['cream', 'night'] as const) {
  // REC's own lines say what F9 records and from where (the song-and-mixer state below
  // reads "→ VOCALS · LOOP 31–32"); here the other words it can show.
  test(`${style}: REC's plan before a take is readable, nothing to record too (AA)`, async ({
    page,
    core,
  }) => {
    core.song.session.loop.on = false;
    core.song.session.tracks.t1!.armed = true;
    await openApp(page, core, { style });
    await expect(page.locator('.t-rec')).toContainText('→ RHYTHM +1');
    await expect(page.locator('.t-rec')).toContainText(/from bar 25/i);
    const low: string[] = [];
    low.push(...(await lowIn(page, 'REC with two tracks from the cursor')));
    for (const name of ['RHYTHM', 'VOCALS'])
      await page.getByRole('button', { name: `Arm ${name} for recording`, exact: true }).click();
    await expect(page.locator('.t-rec')).toContainText(/nothing to record/i);
    low.push(...(await lowIn(page, 'REC with nothing to record')));
    expect(low).toEqual([]);
  });

  test(`${style}: every text is readable against what is behind it (AA)`, async ({
    page,
    core,
  }) => {
    // The KrasiBeats window's shell: the export's toast then has its SHOW IN FOLDER button.
    await page.addInitScript(() => {
      (window as unknown as { kbShell: unknown }).kbShell = { showItem: () => undefined };
    });
    await openApp(page, core, { style });
    const low: string[] = [];
    low.push(...(await lowIn(page, 'the song and the mixer')));

    // A track with every switch on: armed, monitored, muted, soloed.
    const head = page.locator('.hd').first();
    for (const name of [/^Arm /, /^Monitor /, /^Mute /, /^Solo /]) {
      await head.getByRole('button', { name }).click();
    }
    // The solo shows SOLO ON · CLEAR in the status bar.
    await expect(page.locator('.status .solopill')).toBeVisible();
    await page.waitForTimeout(150);
    low.push(...(await lowIn(page, 'a track with its switches on')));

    // A selected clip with its take switch (SELECTED ·, the switch's own colours, the grip).
    const takes = page.locator('[data-clip-id="c990"]');
    await takes.locator('.cbar').click({ position: { x: 8, y: 9 } });
    await expect(takes).toHaveClass(/sel/);
    low.push(...(await lowIn(page, 'a selected clip with takes')));

    // The right-click menu on a clip.
    await page.mouse.click(await beatX(page, 70), await laneY(page, 0), { button: 'right' });
    await expect(page.getByRole('menu', { name: 'Edit' })).toBeVisible();
    low.push(...(await lowIn(page, 'the right-click menu')));
    await page.keyboard.press('Escape');

    // The right-click menu on a track.
    await page.locator('[data-track-name]').nth(2).click({ button: 'right' });
    await expect(page.getByRole('menu', { name: /^Track / })).toBeVisible();
    low.push(...(await lowIn(page, 'the track menu')));
    await page.keyboard.press('Escape');

    // The song menu.
    await page.locator('.songname').click();
    await page.waitForTimeout(150);
    low.push(...(await lowIn(page, 'the song menu')));

    // An export: its busy line, the menu reopened while it runs, the toast when it ends.
    core.holdExport(true);
    await page.getByRole('menuitem', { name: 'Export MP3' }).click();
    await expect(page.getByText(/^EXPORTING MP3…/)).toBeVisible();
    low.push(...(await lowIn(page, 'the export running')));
    await page.keyboard.press('Escape');
    await page.locator('.songname').click();
    await expect(page.locator('.menu .item.busy')).toBeVisible();
    low.push(...(await lowIn(page, 'the song menu while an export runs')));
    await page.keyboard.press('Escape');
    core.holdExport(false);
    await expect(
      page.locator('.toast').getByRole('button', { name: 'Show in folder' }),
    ).toBeVisible();
    low.push(...(await lowIn(page, 'the toast of a finished export')));

    // OPEN SONG with two songs of one name: the open one marked, each with its folder.
    await page.locator('.songname').click();
    await page.getByRole('menuitem', { name: 'Open song' }).click();
    await expect(page.locator('.menu .item .where')).toHaveCount(2);
    low.push(...(await lowIn(page, 'the song list')));
    await page.keyboard.press('Escape');

    // The agent's window after one turn.
    await page.keyboard.press('Control+k');
    const input = page.getByRole('textbox', { name: 'Tell the agent' });
    await input.fill('tighten bars 25-27 on rhythm');
    await input.press('Enter');
    await expect(page.locator('.ain .send')).toHaveText('Send');
    await page.locator('.ain input').blur();
    low.push(...(await lowIn(page, 'the agent window')));

    expect(low).toEqual([]);
  });

  // The notice after an undo, and ↶ ↷ naming their steps.
  test(`${style}: an undo's notice and the history buttons are readable (AA)`, async ({
    page,
    core,
  }) => {
    await page.clock.install();
    await openApp(page, core, { style });
    for (const name of ['Add an audio track', 'Add a drum track'])
      await page.getByRole('button', { name }).click();
    await expect(page.locator('.hd')).toHaveCount(7);
    // Held: a notice that is gone when the words are measured would pass unread.
    await holdTime(page);
    await page.keyboard.press('Control+z');
    await expect(page.locator('.notice')).toContainText('Undone: add track');
    await expect(page.locator('.hd')).toHaveCount(6);
    // The window asks for the history 120 ms after the step.
    await page.clock.runFor(200);
    await expect(page.locator('.status .histbtn.undo')).toBeEnabled();
    await expect(page.locator('.status .histbtn.redo')).toBeEnabled();
    expect(await lowIn(page, 'an undo with its notice')).toEqual([]);
  });

  // The scroll strip under the song, FOLLOW lit while the song plays and let go after
  // a scroll by hand (stopped, FOLLOW is disabled, which AA leaves out).
  test(`${style}: the scroll strip is readable, FOLLOW lit and let go (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    const follow = page.getByRole('button', { name: 'FOLLOW' });
    await page.keyboard.press('Space');
    await expect(follow).toBeEnabled();
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    const low: string[] = [];
    low.push(...(await lowIn(page, 'FOLLOW lit')));
    const ruler = await page.locator('.ruler').boundingBox();
    await page.mouse.move(ruler!.x + 300, ruler!.y + 12);
    await page.mouse.wheel(0, -300);
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    low.push(...(await lowIn(page, 'FOLLOW let go')));
    expect(low).toEqual([]);
  });

  test(`${style}: a count-in and a running take are readable too (AA)`, async ({ page, core }) => {
    core.song.session.loop.on = false;
    await openApp(page, core, { style, place: { start: 64, pxPerBeat: 15.5, cursor: 88 } });
    const roll = (beat: number, countIn: boolean) =>
      core.emit('transport', { playing: true, recording: true, countIn, looping: false, beat });
    /** Every animation held at `ms`: the blinking COUNT-IN badge is measured in both colours. */
    const holdAt = (ms: number) =>
      page.evaluate((t) => {
        for (const a of document.getAnimations()) {
          a.pause();
          a.currentTime = t;
        }
      }, ms);
    // RHYTHM and VOCALS in the take: the count readout, two badges, two red strip names.
    core.emit('recording', { takeNumber: 4, tracks: ['t1', 't99'] });
    roll(83.52, true);
    roll(85.05, true);
    await expect(page.locator('.t-pos b')).toHaveText('2');
    await expect(page.locator('.recbadge')).toHaveText(['COUNT-IN', 'COUNT-IN']);
    await expect(page.locator('.strip.taking')).toHaveCount(2);
    const low: string[] = [];
    await holdAt(100);
    low.push(...(await lowIn(page, 'the count-in (first beat of the blink)')));
    await holdAt(600);
    low.push(...(await lowIn(page, 'the count-in (second beat of the blink)')));

    // The take records: red headers with REC, the take blocks with their label.
    roll(88.01, false);
    roll(95, false);
    await expect(page.locator('.recbadge')).toHaveText(['● REC', '● REC']);
    await expect(page.locator('.takeblock .tbar').first()).toBeVisible();
    await expect(page.locator('.takeblock .tbar').first()).toContainText('REC · TAKE 4');
    low.push(...(await lowIn(page, 'a take running')));
    expect(low).toEqual([]);
  });

  // The music rows of the track menu, why one is greyed, the window's question.
  test(`${style}: the music rows, their reasons and the question are readable (AA)`, async ({
    page,
    core,
  }) => {
    // VOCALS with a second clip: its CONSOLIDATE asks about the takes it would drop.
    const vocals = core.song.tracks.find((t) => t.id === 't99')!;
    vocals.clips.unshift({ ...structuredClone(vocals.clips[0]!), id: 'c980', start: 64 });
    await openApp(page, core, { style });
    const low: string[] = [];
    const menu = page.getByRole('menu', { name: /^Track / });
    // LEAD consolidated into one clip (its toast stays on screen for the audits below).
    await page.locator('[data-track-name="t24"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'CONSOLIDATE CLIPS' }).click();
    await expect(page.locator('[data-lane="t24"] .clip')).toHaveCount(1);
    // A new track with nothing recorded: the three greyed and one line that says why.
    await page.getByRole('button', { name: 'Add an audio track' }).click();
    await expect(page.locator('.hd')).toHaveCount(6);
    await page.locator('[data-track-name]').last().click({ button: 'right' });
    await expect(menu.locator('.why')).toHaveText('Nothing recorded on this track yet');
    low.push(...(await lowIn(page, 'the menu of a track with nothing recorded')));
    await page.keyboard.press('Escape');
    // LEAD now has one clip: CONSOLIDATE greyed and its reason.
    await page.locator('[data-track-name="t24"]').click({ button: 'right' });
    await expect(menu.locator('.why')).toHaveText('One clip only: nothing to join');
    low.push(...(await lowIn(page, 'the menu of a track with one clip')));
    await page.keyboard.press('Escape');
    // The question before a CONSOLIDATE that drops takes.
    await page.locator('[data-track-name="t99"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'CONSOLIDATE CLIPS' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    low.push(...(await lowIn(page, 'the question before CONSOLIDATE (CANCEL focused)')));
    await page.keyboard.press('Tab');
    low.push(...(await lowIn(page, 'the question before CONSOLIDATE (CONSOLIDATE focused)')));
    expect(low).toEqual([]);
  });

  test(`${style}: a track at work and the REPLACE question are readable (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    const low: string[] = [];
    // RHYTHM heard for bass, LEAD's clips joined: LISTENING… and JOINING… on their headers.
    core.holdCommand('bass.fromTrack', true);
    core.holdCommand('clip.join', true);
    await page.locator('[data-track-name="t1"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'MAKE BASS FROM THIS' }).click();
    await page.locator('[data-track-name="t24"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'CONSOLIDATE CLIPS' }).click();
    await expect(page.locator('.jobbadge')).toHaveText(['LISTENING…', 'JOINING…']);
    low.push(...(await lowIn(page, 'two tracks at work')));
    core.holdCommand('bass.fromTrack', false);
    core.holdCommand('clip.join', false);
    await expect(page.locator('.jobbadge')).toHaveCount(0);
    // The fixture's DRUMS hold clips over all of RHYTHM: MAKE DRUMS asks to replace them.
    await page.locator('[data-track-name="t1"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'MAKE DRUMS FROM THIS' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('already has clips in');
    low.push(...(await lowIn(page, 'the REPLACE question')));
    expect(low).toEqual([]);
  });

  // The notes of a bass: a chosen note, notes that are not written yet, the ways that wait.
  test(`${style}: the notes of a bass are readable in every state (AA)`, async ({ page, core }) => {
    await openApp(page, core, { style });
    await page.getByRole('button', { name: 'Bass for LEAD' }).click();
    await expect(page.locator('.bnote')).toHaveCount(16);
    const low: string[] = [];
    const panel = page.locator('.bass');
    low.push(...(await lowIn(page, 'the notes of a bass')));
    await page.locator('.bnote').first().click();
    await expect(page.locator('.bnote.on')).toHaveCount(1);
    low.push(...(await lowIn(page, 'a chosen note')));
    await page.keyboard.press('ArrowUp');
    await expect(panel.getByRole('button', { name: 'Write' })).toBeVisible();
    low.push(...(await lowIn(page, 'a moved note, not written yet')));
    await panel.getByRole('button', { name: 'Step back' }).click();
    core.holdCommand('bass.fromTrack', true);
    await panel.getByRole('button', { name: 'ROOTS' }).click();
    await expect(panel.locator('.hint')).toHaveText('Listening to LEAD…');
    low.push(...(await lowIn(page, 'the ways waiting')));
    core.holdCommand('bass.fromTrack', false);
    await expect(page.locator('.bnote')).toHaveCount(8);
    expect(low).toEqual([]);
  });

  test(`${style}: the sync panel is readable in every state (AA)`, async ({ page, core }) => {
    await openApp(page, core, { style });
    const low: string[] = [];
    const panel = page.getByRole('dialog', { name: /^Check sync/ });
    // Measuring: the status line and FIX ALL greyed.
    core.holdCommand('sync.check', true);
    await page.locator('[data-track-name="t1"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'CHECK SYNC…' }).click();
    await expect(panel.locator('.sy-status')).toHaveText('MEASURING AGAINST DOUBLE…');
    low.push(...(await lowIn(page, 'the sync panel measuring')));
    core.holdCommand('sync.check', false);
    await expect(panel.locator('.sy-row')).toHaveCount(7);
    low.push(...(await lowIn(page, 'the sync panel against another recording')));
    // Every verdict against the grid: late, early, in sync (with its ms), unsure and drifts.
    const against = panel.getByRole('combobox', { name: 'Measure against' });
    await against.selectOption({ label: 'DRUMS (ROUGH, NO FIX)' });
    await expect(panel.locator('.sy-tag').first()).toHaveText('IN SYNC');
    low.push(...(await lowIn(page, 'the sync panel against the drum notes')));
    await against.selectOption({ label: 'THE GRID (ROUGH, NO FIX)' });
    await expect(panel.locator('.sy-tag').first()).toHaveText('23 MS LATE');
    low.push(...(await lowIn(page, 'the sync panel, every verdict')));
    // Against a track: the FIX buttons (none against the grid).
    await against.selectOption({ label: 'DOUBLE' });
    await panel.getByRole('button', { name: 'Fix RHYTHM TAKE 1 at 17.1.1' }).focus();
    low.push(...(await lowIn(page, 'the sync panel, a FIX focused')));
    // After FIX ALL: the line that says what moved.
    await panel.getByRole('button', { name: 'FIX ALL' }).click();
    await expect(panel.locator('.sy-status')).toContainText('Moved 3 clips');
    low.push(...(await lowIn(page, 'the sync panel after FIX ALL')));
    // A refusal, with MEASURE AGAIN.
    core.failNext('sync.check', 'Stop recording first, then check sync');
    await against.selectOption({ label: 'LEAD' });
    await expect(panel.getByRole('alert')).toContainText('Could not measure');
    low.push(...(await lowIn(page, 'the sync panel refused')));
    expect(low).toEqual([]);
  });

  // Both CLIP lights lit, and the toast a take that went over leaves when it stops.
  test(`${style}: the CLIP lights and a clipped take's toast are readable (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    await page.keyboard.press('F9');
    await core.waitFor('transport.record');
    await expect(page.locator('.t-rec')).toContainText(/recording/i);
    core.emit('meters', {
      inputs: [0.1, -0.2],
      tracks: {},
      reverb: [-60, -60],
      master: [-60, -60],
    });
    await expect(page.locator('.t-meters .cliplight.lit')).toHaveCount(2);
    await page.keyboard.press('Space');
    await core.waitFor('transport.stop');
    await expect(page.locator('.toast')).toContainText('may be clipped');
    expect(await lowIn(page, 'both CLIP lights and the clipped take toast')).toEqual([]);
  });
}
