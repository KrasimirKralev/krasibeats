// The music rows of a track's right-click menu: MAKE DRUMS FROM THIS, MAKE
// BASS FROM THIS and CONSOLIDATE CLIPS on an audio track, against the mock core's reading of
// docs/api.md.
import type { Page } from '@playwright/test';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { makeSong } from './fixture.ts';
import { charShows, expect, openApp, test } from './helpers.ts';

const menu = (page: Page) => page.getByRole('menu', { name: /^Track / });
const item = (page: Page, name: string) =>
  menu(page).getByRole('menuitem', { name: new RegExp(`^${name}`) });
const rightClickTrack = (page: Page, trackId: string) =>
  page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });
const ask = (page: Page) => page.getByRole('alertdialog');

/** The fixture with the DRUMS track's clips gone, so a drum part has an empty span to land in. */
function emptyDrums(): Song {
  const song = makeSong();
  song.tracks.find((t) => t.id === 't5')!.clips = [];
  return song;
}

/** VOCALS with two clips, the second one with three takes (the one that plays: take 3). */
function vocalsWithTakes(): Song {
  const song = makeSong();
  const vocals = song.tracks.find((t) => t.id === 't99')!;
  const first = vocals.clips[0] as AudioClip;
  vocals.clips.unshift({
    ...structuredClone(first),
    id: 'c980',
    name: 'VERSE',
    start: 64,
    length: 16,
    takes: [{ id: 'c980k0', file: 'audio/verse-980.wav', offset: 0 }],
    activeTake: 0,
  });
  return song;
}

test('an audio track has MAKE DRUMS, MAKE BASS, CONSOLIDATE and CHECK SYNC… under DELETE TRACK', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't1');
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^RENAME/,
    /^MOVE UP/,
    /^MOVE DOWN/,
    /^GROUP TRACKS…$/,
    /^DUPLICATE TRACK$/,
    /^DOUBLE TRACK$/,
    /^DELETE TRACK$/,
    /^MAKE DRUMS FROM THIS$/,
    /^MAKE BASS FROM THIS$/,
    /^CONSOLIDATE CLIPS$/,
    /^CHECK SYNC…$/,
  ]);
  // Opening the menu asks the core nothing and changes nothing.
  expect(core.edits()).toEqual([]);
});

test('a drum track gets none of them, but the drums of a record', async ({ page, core }) => {
  await openApp(page, core);
  await rightClickTrack(page, 't5');
  await expect(menu(page)).toHaveAccessibleName('Track DRUMS');
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /^RENAME/,
    /^MOVE UP/,
    /^MOVE DOWN/,
    /^GROUP TRACKS…$/,
    /^DUPLICATE TRACK$/,
    /^DOUBLE TRACK$/,
    /^DELETE TRACK$/,
    /^DRUMS FROM A LINK…$/,
  ]);
  await item(page, 'DRUMS FROM A LINK…').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Drums from a link' })).toBeVisible();
});

test.describe('with the drum track empty', () => {
  test.use({ coreOptions: { song: emptyDrums() } });

  test('MAKE DRUMS FROM THIS asks the core for drums after the track and says what it wrote', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await rightClickTrack(page, 't1');
    await item(page, 'MAKE DRUMS FROM THIS').click();
    await expect(menu(page)).toHaveCount(0);
    expect((await core.waitFor('drums.fromTrack')).args).toEqual({ sourceTrackId: 't1' });
    const toast = page.locator('.toast');
    // The core says "(follow): 160 hits.": one stop, no default style words.
    await expect(toast).toContainText(
      'Drums for bars 17-36 after RHYTHM: 160 hits · CTRL+Z undoes it',
    );
    await expect(toast).not.toContainText('. ·');
    await expect(toast).not.toContainText('follow');
    await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(1);
    // One undo takes the whole part back.
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(0);
  });
});

test('MAKE BASS FROM THIS writes the bass on a new BASS track and shows it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await expect(page.locator('.hd')).toHaveCount(5);
  await rightClickTrack(page, 't24');
  await item(page, 'MAKE BASS FROM THIS').click();
  expect((await core.waitFor('bass.fromTrack')).args).toEqual({ sourceTrackId: 't24' });
  await expect(page.locator('.hd')).toHaveCount(6);
  await expect(page.locator('[data-track-name]').last()).toHaveText('BASS');
  await expect(page.locator('.toast')).toContainText(
    'Bass for bars 25-32 after LEAD: 16 notes E1 to E2 · CTRL+Z undoes it',
  );
  await expect(page.locator('.toast')).not.toContainText('both');
});

test('CONSOLIDATE CLIPS joins every clip of the track in one step, in time order', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  await item(page, 'CONSOLIDATE CLIPS').click();
  // No take would go: no question.
  await expect(ask(page)).toHaveCount(0);
  expect((await core.waitFor('clip.join')).args).toEqual({ clipIds: ['c180', 'c505'] });
  await expect(page.locator('[data-lane="t24"] .clip')).toHaveCount(1);
  await expect(page.locator('.toast')).toContainText(
    '2 clips on LEAD consolidated into one · CTRL+Z undoes it',
  );
});

test('CONSOLIDATE is greyed on a track with one clip, and a line says why', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't99');
  await expect(item(page, 'CONSOLIDATE CLIPS')).toBeDisabled();
  await expect(menu(page).locator('.why')).toHaveText('One clip only: nothing to join');
  await expect(item(page, 'MAKE DRUMS FROM THIS')).toBeEnabled();
  await expect(item(page, 'MAKE BASS FROM THIS')).toBeEnabled();
});

test('a track with nothing recorded greys the three and says so once', async ({ page, core }) => {
  await openApp(page, core);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await expect(page.locator('.hd')).toHaveCount(6);
  const id = await page.locator('[data-track-name]').last().getAttribute('data-track-name');
  await rightClickTrack(page, id!);
  for (const name of ['MAKE DRUMS FROM THIS', 'MAKE BASS FROM THIS', 'CONSOLIDATE CLIPS'])
    await expect(item(page, name)).toBeDisabled();
  await expect(menu(page).locator('.why')).toHaveText(['Nothing recorded on this track yet']);
});

test.describe('a track whose clips have several takes', () => {
  test.use({ coreOptions: { song: vocalsWithTakes() } });

  test('CONSOLIDATE first says how many takes are left out of the joined clip, and asks', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    await rightClickTrack(page, 't99');
    await item(page, 'CONSOLIDATE CLIPS').click();
    await expect(menu(page)).toHaveCount(0);
    await expect(ask(page)).toHaveAccessibleName('CONSOLIDATE CLIPS ON VOCALS?');
    await expect(ask(page).locator('.asktext')).toHaveText(
      'VOCALS TAKE 3 has 3 takes: only the one that plays goes into the joined clip, 2 other ' +
        'takes are left out. CTRL+Z undoes it.',
    );
    // The safe answer has the focus: an Enter by habit drops nothing.
    await expect(ask(page).getByRole('button', { name: 'CANCEL' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(ask(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(core.edits()).toEqual([]);
    // Back on the track name it came from.
    await expect(page.locator('[data-track-name="t99"]')).toBeFocused();

    // Esc says no too.
    await rightClickTrack(page, 't99');
    await item(page, 'CONSOLIDATE CLIPS').click();
    await expect(ask(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ask(page)).toHaveCount(0);
    expect(core.edits()).toEqual([]);

    // Yes joins both clips.
    await rightClickTrack(page, 't99');
    await item(page, 'CONSOLIDATE CLIPS').click();
    await ask(page).getByRole('button', { name: 'CONSOLIDATE' }).click();
    expect((await core.waitFor('clip.join')).args).toEqual({ clipIds: ['c980', 'c990'] });
    await expect(ask(page)).toHaveCount(0);
    // After the join, the core's own count (droppedTakes).
    await expect(page.locator('.toast')).toHaveText(
      '2 clips on VOCALS consolidated into one · 2 takes left out · CTRL+Z undoes it',
    );
  });

  test('keys on the question are its own: Tab walks its two buttons, Delete deletes nothing', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    // A selected clip that Delete would take away anywhere else in the window.
    await page.locator('[data-clip-id="c990"] .cbar').click({ position: { x: 8, y: 9 } });
    await rightClickTrack(page, 't99');
    await item(page, 'CONSOLIDATE CLIPS').click();
    const no = ask(page).getByRole('button', { name: 'CANCEL' });
    const yes = ask(page).getByRole('button', { name: 'CONSOLIDATE' });
    await expect(no).toBeFocused();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Tab');
    await expect(yes).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(no).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(yes).toBeFocused();
    await page.waitForTimeout(500);
    expect(core.edits()).toEqual([]);
    await page.keyboard.press('Enter');
    expect((await core.waitFor('clip.join')).args.clipIds).toEqual(['c980', 'c990']);
  });
});

/** LEAD's second clip four seconds later: a 4 s gap between its two clips (120 bpm). */
function gapOn21(): Song {
  const song = makeSong();
  song.tracks.find((t) => t.id === 't24')!.clips[1]!.start = 120;
  return song;
}

test.describe('with a gap between two clips', () => {
  test.use({ coreOptions: { song: gapOn21() } });

  test('CONSOLIDATE says the gap becomes silence, and asks', async ({ page, core }) => {
    await openApp(page, core);
    await rightClickTrack(page, 't24');
    await item(page, 'CONSOLIDATE CLIPS').click();
    await expect(ask(page)).toHaveAccessibleName('CONSOLIDATE CLIPS ON LEAD?');
    await expect(ask(page).locator('.asktext')).toHaveText(
      'The gaps between its clips (4 s in all) become silence in the joined clip. CTRL+Z undoes it.',
    );
    await page.waitForTimeout(500);
    expect(core.edits()).toEqual([]);
    await ask(page).getByRole('button', { name: 'CONSOLIDATE' }).click();
    expect((await core.waitFor('clip.join')).args).toEqual({ clipIds: ['c180', 'c505'] });
    await expect(page.locator('.toast')).toHaveText(
      '2 clips on LEAD consolidated into one · CTRL+Z undoes it',
    );
  });
});

test('a recording missing on disk: CONSOLIDATE shows the core’s sentence as it words it', async ({
  page,
  core,
}) => {
  const sentence =
    'The recording audio/track-24-51-c505.wav of clip LEAD TAKE 2 is missing or cannot be read. ' +
    'Nothing was joined: bring the file back, or delete that clip first';
  await openApp(page, core);
  core.failNext('clip.join', sentence);
  await rightClickTrack(page, 't24');
  await item(page, 'CONSOLIDATE CLIPS').click();
  await core.waitFor('clip.join');
  await expect(page.locator('.toast')).toHaveText(sentence);
  await expect(page.locator('.jobbadge')).toHaveCount(0);
  await expect(page.locator('[data-lane="t24"] .clip')).toHaveCount(2);
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1570, height: 824 },
]) {
  test.describe(`at ${size.width}×${size.height} with 8 tracks`, () => {
    test.use({ viewport: size, coreOptions: { song: vocalsWithTakes() } });

    test('the menu and its question stay inside the window', async ({ page, core }) => {
      await openApp(page, core);
      for (let n = await page.locator('.hd').count(); n < 8; n++) {
        await page.getByRole('button', { name: 'Add an audio track' }).click();
        await expect(page.locator('.hd')).toHaveCount(n + 1);
      }
      const inside = async (box: { x: number; y: number; width: number; height: number }) => {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      };
      // The lowest header the song area shows, right-clicked near the window's bottom edge.
      const tracks = page.locator('.tracks');
      await tracks.evaluate((el) => (el.scrollTop = el.scrollHeight));
      const last = page.locator('[data-track-name]').last();
      const box = (await last.boundingBox())!;
      await page.mouse.click(box.x + 10, box.y + 10, { button: 'right' });
      await expect(menu(page)).toBeVisible();
      await inside((await menu(page).boundingBox())!);

      // VOCALS, near the right edge and the foot: its question is whole too.
      await page.keyboard.press('Escape');
      await tracks.evaluate((el) => (el.scrollTop = 0));
      await page.locator('[data-track-name="t99"]').scrollIntoViewIfNeeded();
      const v = (await page.locator('[data-track-name="t99"]').boundingBox())!;
      await page.mouse.click(v.x + 20, v.y + 10, { button: 'right' });
      await item(page, 'CONSOLIDATE CLIPS').click();
      await expect(ask(page)).toBeVisible();
      await inside((await ask(page).boundingBox())!);
    });
  });
}

// Item 2: hearing a three-minute recording and rendering a bass take take seconds.
test.describe('while a part is being made', () => {
  test.use({ coreOptions: { song: emptyDrums() } });

  test('the track says LISTENING…, the same row cannot start it twice, the window goes on', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.holdCommand('drums.fromTrack', true);
    await rightClickTrack(page, 't1');
    await item(page, 'MAKE DRUMS FROM THIS').click();
    await core.waitFor('drums.fromTrack');
    await expect(menu(page)).toHaveCount(0);
    const badge = page.getByRole('status', { name: 'RHYTHM: listening to it to make drums' });
    await expect(badge).toHaveText('LISTENING…');
    // The same row says it is at work and takes no click; the others still do.
    await rightClickTrack(page, 't1');
    await expect(item(page, 'MAKING DRUMS…')).toBeDisabled();
    await expect(item(page, 'MAKE BASS FROM THIS')).toBeEnabled();
    await expect(item(page, 'CONSOLIDATE CLIPS')).toBeEnabled();
    await page.keyboard.press('Escape');
    // The rest of the window stays usable: a mute on another track goes through at once.
    const mute = page.getByRole('region', { name: 'Song' }).getByRole('button', {
      name: 'Mute DOUBLE',
    });
    await mute.click();
    await core.waitFor('track.mute');
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    expect(core.commands.filter((c) => c.name === 'drums.fromTrack')).toHaveLength(1);
    // Done: the toast says what was written, and the track stops saying LISTENING….
    core.holdCommand('drums.fromTrack', false);
    await expect(page.locator('.toast')).toContainText('Drums for bars 17-36 after RHYTHM');
    await expect(badge).toHaveCount(0);
    await rightClickTrack(page, 't1');
    await expect(item(page, 'MAKE DRUMS FROM THIS')).toBeEnabled();
  });

  test('two parts at once on one track: both said, each ends on its own', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.holdCommand('drums.fromTrack', true);
    core.holdCommand('bass.fromTrack', true);
    await rightClickTrack(page, 't24');
    await item(page, 'MAKE DRUMS FROM THIS').click();
    await rightClickTrack(page, 't24');
    await item(page, 'MAKE BASS FROM THIS').click();
    await core.waitFor('bass.fromTrack');
    const badge = page.locator('[data-lane="t24"] .jobbadge');
    await expect(badge).toHaveText('LISTENING…');
    await expect(badge).toHaveAccessibleName('LEAD: listening to it to make drums and bass');
    core.holdCommand('bass.fromTrack', false);
    await expect(page.locator('.toast')).toContainText('Bass for bars 25-32 after LEAD');
    await expect(badge).toHaveAccessibleName('LEAD: listening to it to make drums');
    core.holdCommand('drums.fromTrack', false);
    await expect(
      page.locator('.toast').filter({ hasText: 'Drums for bars 25-32 after LEAD' }),
    ).toBeVisible();
    await expect(badge).toHaveCount(0);
  });

  test('CONSOLIDATE at work: the track says JOINING… and the row cannot start it twice', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.holdCommand('clip.join', true);
    await rightClickTrack(page, 't24');
    await item(page, 'CONSOLIDATE CLIPS').click();
    await core.waitFor('clip.join');
    await expect(page.getByRole('status', { name: 'LEAD: consolidating its clips' })).toHaveText(
      'JOINING…',
    );
    await rightClickTrack(page, 't24');
    await expect(item(page, 'CONSOLIDATING…')).toBeDisabled();
    await page.keyboard.press('Escape');
    core.holdCommand('clip.join', false);
    await expect(page.locator('.toast')).toContainText('2 clips on LEAD consolidated');
    await expect(page.locator('.jobbadge')).toHaveCount(0);
  });

  test('a refusal: the core sentence as a problem toast, and the track stops listening', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.failNext('bass.fromTrack', 'The take file of RHYTHM is missing: nothing to hear');
    await rightClickTrack(page, 't1');
    await item(page, 'MAKE BASS FROM THIS').click();
    await core.waitFor('bass.fromTrack');
    await expect(page.locator('.toast')).toHaveText(
      'The take file of RHYTHM is missing: nothing to hear',
    );
    await expect(page.locator('.jobbadge')).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.locator('.hd')).toHaveCount(5);
  });
});

test('drums over bars that hold clips: it names the track, and REPLACE sends replace', async ({
  page,
  core,
}) => {
  // The fixture's DRUMS track has clips over bars 17-36, all of RHYTHM's span.
  await openApp(page, core);
  await rightClickTrack(page, 't1');
  await item(page, 'MAKE DRUMS FROM THIS').click();
  await core.waitFor('drums.fromTrack');
  await expect(ask(page)).toHaveAccessibleName('MAKE DRUMS FROM RHYTHM');
  // Whose clips go: DRUMS's, not RHYTHM's.
  await expect(ask(page)).toContainText('DRUMS already has clips in bars 17–36.');
  await expect(ask(page)).toContainText('ON A NEW TRACK leaves them as they are.');
  await expect(ask(page)).toContainText('REPLACE cuts them out; CTRL+Z brings them back.');
  await expect(ask(page).getByRole('button')).toHaveText(['ON A NEW TRACK', 'REPLACE', 'CANCEL']);
  await expect(ask(page).getByRole('button', { name: 'CANCEL' })).toBeFocused();
  // The three answers and the sentence show whole on the card.
  for (const text of ['ON A NEW TRACK', 'REPLACE', 'CANCEL', 'CTRL+Z brings them back.'])
    expect(await charShows(page, '.askp', text), text).toBe(true);
  // The core's sentence is not shown as a problem: the question is the answer to it.
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.locator('.jobbadge')).toHaveCount(0);
  await ask(page).getByRole('button', { name: 'CANCEL' }).click();
  await page.waitForTimeout(500);
  expect(core.commands.filter((c) => c.name === 'drums.fromTrack')).toHaveLength(1);
  await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(3);

  await rightClickTrack(page, 't1');
  await item(page, 'MAKE DRUMS FROM THIS').click();
  await ask(page).getByRole('button', { name: 'REPLACE' }).click();
  expect((await core.waitFor('drums.fromTrack', 3)).args).toEqual({
    sourceTrackId: 't1',
    replace: true,
  });
  await expect(page.locator('.toast')).toContainText('Drums for bars 17-36 after RHYTHM');
  await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(1);
  // One Ctrl+Z gives the old drums back.
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(3);
});

test('ON A NEW TRACK: the drums go on DRUMS 2, DRUMS keeps its clips, one Ctrl+Z takes it back', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't1');
  await item(page, 'MAKE DRUMS FROM THIS').click();
  await ask(page).getByRole('button', { name: 'ON A NEW TRACK' }).click();
  expect((await core.waitFor('drums.fromTrack', 2)).args).toEqual({
    sourceTrackId: 't1',
    newTrack: true,
  });
  await expect(page.locator('.toast')).toContainText('Drums for bars 17-36 after RHYTHM');
  await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(3);
  const added = page.locator('[data-track-name]', { hasText: /^DRUMS 2$/ });
  await expect(added).toHaveCount(1);
  // One undo step: the new track and its part go together.
  await page.keyboard.press('Control+z');
  await expect(added).toHaveCount(0);
  await expect(page.locator('[data-lane="t5"] .clip')).toHaveCount(3);
});

test('bass over a span that holds clips asks too, and names the track and its bars', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await rightClickTrack(page, 't24');
  await item(page, 'MAKE BASS FROM THIS').click();
  await expect(page.locator('.toast')).toContainText('Bass for bars 25-32');
  // RHYTHM covers bars 17-36: the BASS clip of bars 25-32 is in the way.
  await rightClickTrack(page, 't1');
  await item(page, 'MAKE BASS FROM THIS').click();
  await expect(ask(page)).toContainText('BASS already has clips in bars 25–32.');
  await expect(ask(page).getByRole('button')).toHaveText(['ON A NEW TRACK', 'REPLACE', 'CANCEL']);
  await page.keyboard.press('Escape');
  await expect(ask(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(core.commands.filter((c) => c.name === 'bass.fromTrack')).toHaveLength(2);
});

test.describe('at 1280×720', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('LISTENING… shows whole at its lane, beside the header, which keeps every control', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.holdCommand('bass.fromTrack', true);
    await rightClickTrack(page, 't1');
    await item(page, 'MAKE BASS FROM THIS').click();
    const tag = page.locator('[data-lane="t1"] .jobbadge');
    await expect(tag).toHaveText('LISTENING…');
    // Whole inside the lanes (it takes no pointer, so it cannot be hit-tested: the picture shows
    // it above the clips, item2-listening-*.png).
    expect(await charShows(page, '[data-lane="t1"] .jobbadge', '…')).toBe(true);
    // At the lane's left edge, right beside RHYTHM's header, in the header's row.
    const t = (await tag.boundingBox())!;
    const lane = (await page.locator('[data-lane="t1"]').boundingBox())!;
    expect(t.x - lane.x).toBeLessThanOrEqual(12);
    expect(t.y).toBeGreaterThanOrEqual(lane.y);
    expect(t.y + t.height).toBeLessThanOrEqual(lane.y + lane.height);
    // The header is as it was: its volume and its S button whole and uncovered.
    expect(await charShows(page, '.hd.selected .hdb', 'B', { hit: true })).toBe(true);
    expect(await charShows(page, '.hd.selected .hrow + .hrow', 'S', { hit: true })).toBe(true);
  });
});
