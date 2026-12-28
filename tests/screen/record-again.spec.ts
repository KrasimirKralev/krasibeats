// DRUMS FROM A LINK after the first reading: corrections that are undone or refused, a second record,
// the agent's record, another song, and hits changed by hand in between.
import type { Page } from '@playwright/test';
import { beatX, expect, laneY, meanwhile, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';
import { setRecord } from './mock-record.ts';
import {
  bar,
  button,
  calls,
  copiedElsewhere,
  correct,
  field,
  LINK,
  open,
  OTHER_LINK,
  panel,
  result,
  toast,
  write,
  written,
} from './record-helpers.ts';

const alert = (page: Page) => panel(page).getByRole('alert');
const said = (page: Page) => panel(page).getByRole('status');

/** Starts reading LINK and leaves it at work. */
async function reading(page: Page, core: MockCore, link = LINK): Promise<void> {
  const before = calls(core).length;
  core.holdCommand('drums.fromRecord', true);
  await field(page).fill(link);
  await page.keyboard.press('Enter');
  await core.waitFor('drums.fromRecord', before + 1);
  await expect(field(page)).toBeDisabled();
}

test.describe('put right, and taken back', () => {
  test('after Ctrl+Z the buttons are about the clip that is back, and the record stays one clip', async ({
    page,
    core,
  }) => {
    await write(page, core);
    const first = written(core)[0]!.id;
    await correct(page, core, 'Half · 64');
    await expect(result(page)).toContainText('96 hits in 8 bars at 64 bpm');
    await page.keyboard.press('Control+z');
    await expect(result(page)).toContainText('192 hits in 16 bars at 128 bpm');
    await correct(page, core, 'A beat later');
    expect(calls(core).at(-1)).toMatchObject({ shift: 1, instead: first });
    expect(calls(core).at(-1)).not.toHaveProperty('bpm');
    // Ctrl+Y brings a correction back, and what it was counted with.
    const later = written(core)[0]!.id;
    await page.keyboard.press('Control+z');
    await expect.poll(() => written(core)[0]!.id).toBe(first);
    await page.keyboard.press('Control+y');
    await expect.poll(() => written(core)[0]!.id).toBe(later);
    await correct(page, core, 'A beat later');
    expect(calls(core).at(-1)).toMatchObject({ shift: 2, instead: later });
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
    await expect.poll(() => written(core)[0]!.id).toBe(first);

    // The same record once more: as it was found, in the place of its clip, no second drums.
    const before = calls(core).length;
    await button(page, 'Write drums').click();
    await expect.poll(() => calls(core).length).toBe(before + 1);
    expect(calls(core).at(-1)).toEqual({ link: LINK, feel: 'record', instead: first });
    await expect(button(page, 'A beat later')).toBeEnabled();
    expect(written(core)).toHaveLength(1);
    await expect(page.locator('.hd')).toHaveCount(5);
  });

  test('what is refused changes nothing: not the buttons, not the next press', async ({
    page,
    core,
  }) => {
    setRecord(core, { uncountable: [256] });
    await write(page, core);
    const instead = written(core)[0]!.id;
    await meanwhile(core, 'transport.record', { from: 0 });
    await button(page, 'On the grid').click();
    await expect(alert(page)).toHaveText('Stop recording first');
    await button(page, 'A beat later').click();
    await expect.poll(() => calls(core).length).toBe(3);
    await meanwhile(core, 'transport.stop', {});
    await expect(button(page, 'On the grid')).toHaveAttribute('aria-pressed', 'false');
    await expect(button(page, 'As on the record')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Double · 256').click();
    await expect(alert(page)).toHaveText('Its drums cannot be counted at 256 bpm');

    await correct(page, core, 'A beat later');
    await expect(alert(page)).toHaveCount(0);
    expect(calls(core).at(-1)).toEqual({
      ...{ link: LINK, shift: 1, feel: 'record', tempo: 'song', instead },
    });
    await correct(page, core, 'On the grid');
    expect(calls(core).at(-1)).toMatchObject({ shift: 1, feel: 'grid' });
  });

  test('a tempo set by hand stays when the start or the timing is put right', async ({
    page,
    core,
  }) => {
    for (const track of core.song.tracks) track.clips = [];
    await write(page, core, { empty: true });
    // A song with nothing in it takes the tempo of the record.
    expect(core.song.tempo).toBe(128);
    await meanwhile(core, 'song.setTempo', { bpm: 90 });
    await correct(page, core, 'A beat later');
    await correct(page, core, 'On the grid');
    expect(core.song.tempo).toBe(90);
    // Half the tempo is about the tempo.
    await correct(page, core, 'Half · 64');
    expect(core.song.tempo).toBe(64);
  });
});

test.describe('a record in another time signature than the song', () => {
  const inSeven = (page: Page) => button(page, 'Set the song to 7/8');
  const meters = (core: MockCore) =>
    core.commands.filter((c) => c.name === 'song.setTimeSig').map((c) => c.args);

  test('one press sets the song to it and writes the record anew at its place', async ({
    page,
    core,
  }) => {
    setRecord(core, { timeSig: [7, 8], sure: 0.5 });
    await write(page, core);
    const first = written(core)[0]!;
    const home = (id: string) => core.song.tracks.find((t) => t.clips.some((c) => c.id === id))?.id;
    const track = home(first.id);
    const words = 'Its drums do not fit bars of 4/4, but those of 7/8.';
    await expect(result(page)).toContainText(words);
    await expect(said(page)).toContainText(words);
    // What is wrong is known: nothing about a doubt beside it.
    await expect(panel(page)).not.toContainText('Not sure');
    // The start and the timing are put right in the bars it has: the words stay.
    await correct(page, core, 'On the grid');
    await correct(page, core, 'A beat later');
    const instead = written(core)[0]!.id;

    await inSeven(page).focus();
    await page.keyboard.press('Enter');
    await expect(inSeven(page)).toHaveCount(0);
    expect(meters(core)).toEqual([{ num: 7, den: 8 }]);
    expect(core.song.timeSig).toEqual([7, 8]);
    // The button has other words as soon as the song is in 7/8: the record is asked for after that.
    await expect.poll(() => calls(core).length).toBe(4);
    // Counted afresh, and as before what was not about the bars.
    expect(calls(core).at(-1)).toEqual({ link: LINK, feel: 'grid', tempo: 'song', instead });
    await expect(button(page, 'A beat later')).toBeEnabled();
    await expect(panel(page)).not.toContainText('do not fit');
    await expect(result(page)).toContainText('in 18 bars at 128 bpm');
    expect(written(core)).toHaveLength(1);
    const now = written(core)[0]!;
    expect({ track: home(now.id), start: now.start }).toEqual({ track, start: first.start });
    expect(await panel(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);

    // Two undo steps: the clip in bars of 4/4 is back first, in a song that is in 7/8.
    await page.keyboard.press('Control+z');
    await expect(result(page)).toContainText(words);
    expect(core.song.timeSig).toEqual([7, 8]);
    await button(page, 'Write it in 7/8').click();
    await expect(panel(page)).not.toContainText('do not fit');
    expect(meters(core)).toHaveLength(1);
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
    await expect(inSeven(page)).toBeVisible();
    expect(core.song.timeSig).toEqual([4, 4]);
  });

  test('another song that is opened before the signature is in gets nothing of the record', async ({
    page,
    core,
  }) => {
    setRecord(core, { timeSig: [7, 8] });
    await write(page, core);
    core.holdReplies(true);
    await inSeven(page).click();
    await core.waitFor('song.setTimeSig');
    const opened = meanwhile(core, 'song.open', { path: '/songs/Second Song' });
    await expect(page.locator('.songname')).toContainText('SECOND SONG');
    core.holdReplies(false);
    await opened;
    await page.waitForTimeout(300);
    expect(calls(core)).toHaveLength(1);
    await expect(toast(page)).toHaveCount(0);
  });

  test('a song at the tempo of the record goes along with the new count, one set by hand stays', async ({
    page,
    core,
  }) => {
    for (const track of core.song.tracks) track.clips = [];
    setRecord(core, { timeSig: [7, 8], bpm: 60 });
    await write(page, core, { empty: true });
    expect(core.song.tempo).toBe(60);
    // The core counts such a record at 60 in bars of 4/4 and at 90 in its own.
    setRecord(core, { bpm: 90 });
    await inSeven(page).click();
    await expect(result(page)).toContainText('at 90 bpm');
    expect(core.song.tempo).toBe(90);
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
    await expect(inSeven(page)).toBeVisible();

    await meanwhile(core, 'song.setTempo', { bpm: 70 });
    await inSeven(page).click();
    await expect(result(page)).toContainText('at 90 bpm');
    expect(core.song.tempo).toBe(70);
  });

  test('refused, nothing of what is written changes, and the panel says why', async ({
    page,
    core,
  }) => {
    setRecord(core, { timeSig: [7, 8] });
    await write(page, core);
    const first = written(core);
    await meanwhile(core, 'transport.record', { from: 0 });
    await inSeven(page).click();
    await expect(alert(page)).toHaveText('Stop recording before changing the time signature');
    expect(core.song.timeSig).toEqual([4, 4]);
    expect(calls(core)).toHaveLength(1);
    await meanwhile(core, 'transport.stop', {});

    core.failNext('drums.fromRecord', 'There are too few drums in it to count its bars');
    await inSeven(page).click();
    await expect(alert(page)).toHaveText('There are too few drums in it to count its bars');
    expect(written(core)).toEqual(first);
    // The song is in 7/8 as the button said: what is left to do is the clip.
    await button(page, 'Write it in 7/8').click();
    await expect(panel(page)).not.toContainText('do not fit');
    await expect(alert(page)).toHaveCount(0);
    expect(meters(core)).toHaveLength(2);
    expect(calls(core).at(-1)).toMatchObject({ instead: first[0]!.id });
  });
});

test.describe('hits changed by hand', () => {
  const grid = (page: Page) => page.locator('.drums .dgrid');

  test('the panel says what a correction does to them, and the open grid goes on with the new clip', async ({
    page,
    core,
  }) => {
    setRecord(core, { seconds: 120 });
    await write(page, core);
    await expect(result(page)).toContainText('Put it right first, then change hits');
    await expect(result(page)).not.toContainText('changed by hand');
    const first = written(core)[0]!.id;
    // Its grid, open far from its start. Two minutes of it reach the clips of DRUMS: it has a track
    // of its own under that one.
    await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 4, 50));
    await expect(grid(page)).toBeVisible();
    await page.locator('.dscroll').evaluate((el) => (el.scrollLeft = 3000));
    await grid(page).locator('[data-drum="tomMid"][data-col="200"]').click();
    await core.waitFor('drums.addNote');
    await expect(result(page)).toContainText('This clip was changed by hand');

    await correct(page, core, 'A beat later');
    const second = written(core)[0]!.id;
    expect(second).not.toBe(first);
    await expect(result(page)).not.toContainText('changed by hand');
    // Opening its grid chose the clip: now the new one is, and Ctrl+C or Delete mean that.
    await expect(page.locator('.clip.sel')).toHaveAttribute('data-clip-id', second);
    await expect(grid(page)).toBeVisible();
    expect(await page.locator('.dscroll').evaluate((el) => el.scrollLeft)).toBe(3000);
    await grid(page).locator('[data-drum="tomMid"][data-col="201"]').click();
    expect((await core.waitFor('drums.addNote', 2)).args.clipId).toBe(second);

    // Taken back twice, it is open on the clip from before, with the hit made by hand.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(() => written(core)[0]!.id).toBe(first);
    await expect(grid(page)).toBeVisible();
    await expect(grid(page).locator('[data-drum="tomMid"][data-col="200"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(result(page)).toContainText('This clip was changed by hand');
  });

  test('the place in the open grid stays inside a shorter clip that comes instead', async ({
    page,
    core,
  }) => {
    setRecord(core, { seconds: 120 });
    await write(page, core);
    await page.mouse.dblclick(await beatX(page, 88), await laneY(page, 4, 50));
    await grid(page).focus();
    await page.keyboard.press('End');
    await expect(grid(page).locator('.dcell.focus')).toHaveAttribute('data-col', '1023');

    // Half the tempo: the same two minutes are half as many beats.
    await correct(page, core, 'Half · 64');
    await expect(grid(page)).toHaveAttribute('aria-colcount', '513');
    await expect(grid(page).locator('.dcell.focus')).toHaveAttribute('data-col', '511');
    await grid(page).focus();
    await page.keyboard.press('Enter');
    expect((await core.waitFor('drums.addNote')).args).toMatchObject({ beat: 127.75 });
    await page.keyboard.press('ArrowLeft');
    await expect(grid(page).locator('.dcell.focus')).toHaveAttribute('data-col', '510');
  });
});

test.describe('one record at a time', () => {
  test('another record that is refused or stopped leaves the one before to be put right', async ({
    page,
    core,
  }) => {
    await write(page, core);
    const instead = written(core)[0]!.id;
    core.failNext('drums.fromRecord', 'Could not read this link: the video is private');
    await field(page).fill(OTHER_LINK);
    await page.keyboard.press('Enter');
    await expect(alert(page)).toContainText('the video is private');
    await expect(result(page)).toContainText('192 hits in 16 bars at 128 bpm');

    await reading(page, core, OTHER_LINK);
    core.emit('reading', { step: 'hear', part: 0.2 });
    await button(page, 'Stop').click();
    await expect(bar(page)).toHaveCount(0);
    await expect(alert(page)).toHaveCount(0);
    await correct(page, core, 'Half · 64');
    expect(calls(core).at(-1)).toMatchObject({ link: LINK, bpm: 64, instead });
  });

  test('the words about a refused link go with the next link', async ({ page, core }) => {
    await openApp(page, core);
    await open(page);
    core.failNext('drums.fromRecord', 'Could not read this link: the video is private');
    await field(page).fill(LINK);
    await page.keyboard.press('Enter');
    await expect(alert(page)).toBeVisible();
    await copiedElsewhere(page, OTHER_LINK);
    await page.keyboard.press('Control+v');
    await expect(field(page)).toHaveValue(OTHER_LINK);
    await expect(alert(page)).toHaveCount(0);
  });

  test('a link that comes while a record is read is not taken for the one that is read', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await open(page);
    await reading(page, core);
    core.emit('reading', { step: 'hear', part: 0.4 });
    await expect(bar(page)).toBeVisible();
    await copiedElsewhere(page, OTHER_LINK);
    await page.keyboard.press('Control+v');
    await expect(toast(page)).toContainText('Another record is being read');
    await expect(field(page)).toHaveValue(LINK);
    core.holdCommand('drums.fromRecord', false);
    await expect(result(page)).toBeVisible();
    await expect(field(page)).toHaveValue(LINK);
    expect(calls(core)).toHaveLength(1);
  });

  test('while the agent has a record read, nothing can be pressed that would be refused', async ({
    page,
    core,
  }) => {
    await write(page, core);
    core.emit('reading', { step: 'hear', part: 0.3 });
    await expect(bar(page)).toBeVisible();
    for (const name of ['Half · 64', 'A beat later', 'On the grid', 'Write drums'])
      await expect(button(page, name)).toBeDisabled();
    await button(page, 'A beat later').click({ force: true });
    core.emit('reading', null);
    await expect(button(page, 'A beat later')).toBeEnabled();
    await expect(alert(page)).toHaveCount(0);
    expect(calls(core)).toHaveLength(1);
  });

  test('STOP in another song is as quiet as in its own', async ({ page, core }) => {
    await openApp(page, core);
    await open(page);
    await reading(page, core);
    core.emit('reading', { step: 'hear', part: 0.2 });
    await meanwhile(core, 'song.open', { path: '/songs/Second Song' });
    await expect(page.locator('.songname')).toContainText('SECOND SONG');
    await open(page);
    await button(page, 'Stop').click();
    await core.waitFor('drums.stopReading');
    await expect(bar(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(toast(page)).toHaveCount(0);
    await expect(alert(page)).toHaveCount(0);
  });

  test('it says each step once, and the last one is that it writes', async ({ page, core }) => {
    await openApp(page, core);
    await open(page);
    await reading(page, core);
    await expect(said(page)).toHaveText('Getting ready…');
    core.emit('reading', { step: 'hear', part: 0.9 });
    await expect(said(page)).toHaveText('Listening to the drums…');
    core.emit('reading', null);
    await expect(said(page)).toHaveText('Writing the drums…');
    core.holdCommand('drums.fromRecord', false);
    await expect(result(page)).toBeVisible();
  });
});

test.describe('on the track it was asked for', () => {
  const ask = async (page: Page, trackId: string) => {
    await page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'DRUMS FROM A LINK…' }).click();
    await expect(panel(page)).toBeVisible();
  };

  test('an empty drum track gets the drums that were asked for in its menu', async ({
    page,
    core,
  }) => {
    // DRUMS has room for them as well, and would be the first choice.
    await openApp(page, core);
    await meanwhile(core, 'track.add', { kind: 'drums' });
    const second = core.song.tracks.findLast((t) => t.kind === 'drums')!;
    await ask(page, second.id);
    await expect(panel(page)).toContainText(`The drums go on ${second.name}`);
    await field(page).fill(LINK);
    await page.keyboard.press('Enter');
    await expect(result(page)).toContainText(`on ${second.name}`);
    expect(calls(core)).toEqual([{ link: LINK, feel: 'record', targetTrackId: second.id }]);
    expect(core.song.tracks.find((t) => t.id === second.id)!.clips).toHaveLength(1);
    // It is written: from now on it is put right in its place.
    await expect(panel(page)).not.toContainText('The drums go on');
    await correct(page, core, 'A beat later');
    expect(calls(core).at(-1)).not.toHaveProperty('targetTrackId');
  });

  test('asked for again while the panel is open, it has the focus again', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await ask(page, 't5');
    await expect(field(page)).toBeFocused();
    await ask(page, 't5');
    await expect(field(page)).toBeFocused();
    await meanwhile(core, 'track.add', { kind: 'drums' });
    const second = core.song.tracks.findLast((t) => t.kind === 'drums')!;
    await field(page).fill(LINK);
    await ask(page, second.id);
    await expect(panel(page)).toContainText(`The drums go on ${second.name}`);
    // The link is there already: Enter writes it.
    await expect(button(page, 'Write drums')).toBeFocused();
  });

  test('a track with clips of its own keeps them, and the panel says where the drums go', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await ask(page, 't5');
    await expect(panel(page)).toContainText(
      'DRUMS already has clips: the drums go on the first drum track with room, or on a new one.',
    );
    await field(page).fill(LINK);
    await page.keyboard.press('Enter');
    await expect(result(page)).toBeVisible();
    expect(calls(core)).toEqual([{ link: LINK, feel: 'record' }]);
  });
});

test.describe('with the keyboard', () => {
  test('opened while a record is read it stands on STOP, and stays in the panel after it', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await open(page);
    await reading(page, core);
    core.emit('reading', { step: 'hear', part: 0.3 });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Listening to the drums: open the panel' }).click();
    await expect(button(page, 'Stop')).toBeFocused();
    await page.keyboard.press('Enter');
    await core.waitFor('drums.stopReading');
    await expect(bar(page)).toHaveCount(0);
    expect(await panel(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  });

  test('a correction keeps the focus on its button and its block in place, and is read out', async ({
    page,
    core,
  }) => {
    // The clip is in sight, so that the test sees when the song has the new one.
    await write(page, core, { place: { start: 0, pxPerBeat: 15.5, cursor: 0 } });
    const first = written(core)[0]!.id;
    const status = await said(page).elementHandle();
    await expect(said(page)).toContainText('192 hits in 16 bars at 128 bpm, on DRUMS');
    const later = button(page, 'A beat later');
    await later.focus();
    core.holdCommand('drums.fromRecord', true);
    await page.keyboard.press('Enter');
    await expect(said(page)).toHaveText('Counting again…');
    await expect(later).toBeDisabled();
    await expect(later).toBeFocused();
    // The song has the new clip before the panel has its answer: nothing goes away meanwhile.
    core.holdReplies(true);
    core.holdCommand('drums.fromRecord', false);
    await expect.poll(() => written(core)[0]!.id).not.toBe(first);
    await expect(page.locator(`.clip[data-clip-id="${written(core)[0]!.id}"]`)).toBeVisible();
    await page.waitForTimeout(100);
    await expect(result(page)).toBeVisible();
    await expect(later).toBeFocused();
    core.holdReplies(false);
    await expect(later).toBeEnabled();
    await expect(said(page)).toContainText('192 hits in 16 bars');
    // The same place that is read out, all the time.
    expect(await status!.evaluate((el) => el.isConnected)).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(() => calls(core).at(-1)?.shift).toBe(2);
    await expect(later).toBeFocused();
    await expect(later).toBeEnabled();
    // Taken back altogether, the block goes with the focus on it: that stays in the panel.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
    await expect(result(page)).toHaveCount(0);
    expect(await panel(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  });

  test('opened again it is ready for another link: the old one is chosen in its field', async ({
    page,
    core,
  }) => {
    await write(page, core);
    await page.keyboard.press('Escape');
    await open(page);
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('k');
    await expect(field(page)).toHaveValue('k');
    expect(core.edits().map((c) => c.name)).toEqual(['drums.fromRecord']);
  });
});

test.describe('what comes into the field', () => {
  test('words that a phone shares with a link stay out of it', async ({ page, core }) => {
    await openApp(page, core);
    await copiedElsewhere(page, `Some Band - A Song\n${LINK}`);
    await page.keyboard.press('Control+v');
    await expect(field(page)).toHaveValue(LINK);
    // Pasted into the field itself as well: it would lose the line break and run together.
    await field(page).fill('');
    await page.keyboard.press('Control+v');
    await expect(field(page)).toHaveValue(LINK);
  });

  test('a path as a file manager gives it is read, and anything else is refused in words', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await open(page);
    await field(page).fill('Music/a song.mp3');
    await expect(panel(page)).toContainText(
      'This is not a link to a YouTube video, nor the full path of a sound file',
    );
    await field(page).fill('file:///home/me/a%20song.mp3');
    await page.keyboard.press('Enter');
    expect((await core.waitFor('drums.fromRecord')).args.path).toBe('/home/me/a song.mp3');
  });

  test('FILE… asks for one file, and Enter then writes its drums', async ({ page, core }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { asked: unknown[]; kbShell: object };
      w.asked = [];
      w.kbShell = {
        pickAudio: async (one?: boolean) => {
          w.asked.push(one);
          return ['/files/a song.mp3'];
        },
      };
    });
    await openApp(page, core);
    await open(page);
    await button(page, 'File…').click();
    await expect(field(page)).toHaveValue('/files/a song.mp3');
    await expect(button(page, 'Write drums')).toBeFocused();
    await page.keyboard.press('Enter');
    expect((await core.waitFor('drums.fromRecord')).args.path).toBe('/files/a song.mp3');
    expect(await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([
      true,
    ]);
  });

  test('a link let go on the field of the agent stays the agent’s', async ({ page, core }) => {
    await openApp(page, core);
    await page.keyboard.press('Control+k');
    const agent = page.getByRole('textbox', { name: 'Tell the agent' });
    await expect(agent).toBeVisible();
    const drop = (link: string, on: string) =>
      page.evaluate(
        ([link, on]) => {
          const el = document.querySelector(on!)!;
          return (['dragover', 'drop'] as const).map((type) => {
            const dataTransfer = new DataTransfer();
            dataTransfer.setData('text/uri-list', link!);
            const e = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
            el.dispatchEvent(e);
            return e.defaultPrevented;
          });
        },
        [link, on],
      );
    // Not taken: the browser puts it into the field, as it does with any text.
    expect(await drop(LINK, '.agent input')).toEqual([false, false]);
    expect(await drop('https://example.org/a-page', '.agent input')).toEqual([false, false]);
    await expect(panel(page)).toHaveCount(0);
    await expect(toast(page)).toHaveCount(0);
    // The panel's own field is there for it.
    await page.keyboard.press('Escape');
    await open(page);
    expect(await drop(LINK, '#record-link')).toEqual([true, true]);
    await expect(field(page)).toHaveValue(LINK);
  });

  test('the command that installs yt-dlp can be copied from the refusal', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await open(page);
    core.failNext(
      'drums.fromRecord',
      'Reading a link needs yt-dlp, which is not on this computer. ' +
        'Install it with: pipx install "yt-dlp[default]"',
    );
    await field(page).fill(LINK);
    await page.keyboard.press('Enter');
    await button(page, 'Copy the command').click();
    await expect(toast(page)).toContainText('Copied');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'pipx install "yt-dlp[default]"',
    );
  });
});
