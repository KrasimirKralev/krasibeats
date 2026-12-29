// The bass to a guitar: the BASS button of its track, and the notes of what was written, in place of
// the mixer. The mock reads LEAD (bars 25-32) as 16 notes, two beats apart, going E1 G1 A1 E2.
import type { Page } from '@playwright/test';
import type { AudioClip } from '../../core/src/model/types.ts';
import { expect, meanwhile, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const LEAD = 't24';
const START = 96;
const LENGTH = 32;

const panel = (page: Page) => page.locator('.bass');
const notes = (page: Page) => page.locator('.bnote');
const list = (page: Page) => page.getByRole('listbox', { name: /^Bass notes/ });
const button = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });
const midis = (page: Page) =>
  notes(page).evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.midi)));
const sent = (core: MockCore, name: string) => core.commands.filter((c) => c.name === name);
const said = (page: Page, text: string) => page.locator('.toast').filter({ hasText: text });
/** The clips of the track that was made last: the written bass. */
const written = (core: MockCore) => core.song.tracks.at(-1)!.clips as AudioClip[];

/** The bass to LEAD, made with its button. */
async function make(page: Page, core: MockCore): Promise<void> {
  await openApp(page, core);
  await page.getByRole('button', { name: 'Bass for LEAD' }).click();
  await core.waitFor('bass.fromTrack');
  await expect(notes(page)).toHaveCount(16);
}

const middle = async (page: Page, i: number) => {
  const b = (await notes(page).nth(i).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, height: b.height + 1 };
};

test('BASS makes the bass to that guitar and opens its notes; pressed again it only opens them', async ({
  page,
  core,
}) => {
  await make(page, core);
  expect(sent(core, 'bass.fromTrack').map((c) => c.args)).toEqual([{ sourceTrackId: LEAD }]);
  await expect(page.locator('[data-track-name]').last()).toHaveText('BASS');
  await expect(panel(page)).toHaveAccessibleName('Notes of BASS');
  await expect(page.locator('.mixer')).toHaveCount(0);
  await expect.poll(async () => (await midis(page)).slice(0, 4)).toEqual([28, 31, 33, 40]);
  // How it was made is what is pressed.
  for (const name of ['BASS PLAYER', 'WITH ME', 'FINGERS + PICK'])
    await expect(button(page, name)).toHaveAttribute('aria-pressed', 'true');

  await button(page, 'Close').click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.mixer')).toBeVisible();
  await page.getByRole('button', { name: 'Bass for LEAD' }).click();
  await expect(notes(page)).toHaveCount(16);
  // The bass track has a button of its own for the same notes.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Notes of BASS' }).click();
  await expect(notes(page)).toHaveCount(16);
  expect(sent(core, 'bass.fromTrack')).toHaveLength(1);
});

test('only a track with something recorded has the button', async ({ page, core }) => {
  await openApp(page, core);
  await expect(page.getByRole('button', { name: /^Bass for / })).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Bass for DRUMS' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await expect(page.locator('.hd')).toHaveCount(6);
  await expect(page.getByRole('button', { name: /^Bass for / })).toHaveCount(4);
});

// A track is dragged by any free part of its header: the buttons must leave room for a finger.
test('BASS and NOTES leave a free strip on the track head in the smallest window', async ({
  page,
  core,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await make(page, core);
  const free = await page.locator('.hd').evaluateAll((heads) =>
    heads.map((head) => {
      const level = head.querySelector('.hdb')!;
      level.textContent = '-10.5 dB';
      const left = level.getBoundingClientRect().left;
      const last = [...head.querySelectorAll('.hrow')[1]!.querySelectorAll('button')].at(-1)!;
      return Math.round(left - last.getBoundingClientRect().right);
    }),
  );
  expect(free).toHaveLength(6);
  expect(Math.min(...free)).toBeGreaterThanOrEqual(24);
  expect(Math.max(...free)).toBeLessThan(200);
});

test('the notes are in their place when they come, and do not jump there', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const place = (when: 'first' | 'later') =>
    page.evaluate(
      (at) =>
        new Promise<number>((done) => {
          const top = () => document.querySelectorAll('.bnote')[1]?.getBoundingClientRect().top;
          if (at === 'later') {
            requestAnimationFrame(() => requestAnimationFrame(() => done(top()!)));
            return;
          }
          // Read as soon as they are in the page, before anything of it is drawn.
          new MutationObserver((_, watch) => {
            const y = top();
            if (y === undefined) return;
            watch.disconnect();
            done(y);
          }).observe(document.body, { childList: true, subtree: true });
        }),
      when,
    );
  const first = place('first');
  await page.getByRole('button', { name: 'Bass for LEAD' }).click();
  expect(await first).toBe(await place('later'));
});

test('a note dragged to another pitch and time is written with WRITE, all in one take', async ({
  page,
  core,
}) => {
  await make(page, core);
  const from = await middle(page, 1);
  const beat = (await middle(page, 2)).x - from.x;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Two semitones up, half a beat later.
  await page.mouse.move(from.x + beat / 8, from.y - from.height, { steps: 3 });
  await page.mouse.move(from.x + beat / 4, from.y - 2 * from.height, { steps: 3 });
  await expect.poll(async () => (await midis(page))[1]).toBe(33);
  await page.mouse.up();
  await expect(notes(page).nth(1)).toHaveAccessibleName('A1 at 25.3.3');
  await expect(notes(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  // Not in the song yet, and the panel says so.
  expect(sent(core, 'bass.write')).toEqual([]);
  await expect(panel(page).locator('.hint')).toContainText('A1 at 25.3.3');

  await button(page, 'Write').click();
  const { args } = await core.waitFor('bass.write');
  expect(args.sound).toBe('both');
  expect(args.notes).toHaveLength(16);
  expect(args.notes[1]).toEqual({ beat: 2.5, length: 1.5, midi: 33 });
  expect(args.notes[0]).toEqual({ beat: 0, length: 1.5, midi: 28 });
  await expect(button(page, 'Write')).toHaveCount(0);
  await expect(notes(page).nth(1)).toHaveAccessibleName('A1 at 25.3.3');
  expect(written(core)[0]!.takes).toHaveLength(2);
  expect(sent(core, 'bass.write')).toHaveLength(1);
  // The new take is the one that was written: no word about notes that are elsewhere.
  await expect(said(page, 'The notes you moved')).toHaveCount(0);
  // WRITE is gone, and the keys go on in the notes.
  await expect(list(page)).toBeFocused();
});

test('after ENTER the panel stays as it is: the next ALT+→ moves the note, never the clip', async ({
  page,
  core,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await make(page, core);
  const along = () => page.locator('.dscroll').evaluate((el) => el.scrollLeft);
  await list(page).focus();
  for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowRight');
  const last = notes(page).last();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  const seen = await along();
  expect(seen).toBeGreaterThan(100);
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Enter');
  await core.waitFor('bass.write');
  await expect(button(page, 'Write')).toHaveCount(0);
  await expect(panel(page)).toHaveAttribute('aria-busy', 'false');
  await expect(list(page)).toBeFocused();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  expect(await along()).toBe(seen);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(last).toHaveAccessibleName('E2 at 32.3.3');
  await expect(page.locator('.notice')).toHaveCount(0);
  expect(written(core)[0]!.start).toBe(START);
});

test('two clips cut from one take show their own notes, and each is written for itself', async ({
  page,
  core,
}) => {
  await make(page, core);
  await meanwhile(core, 'clip.split', { clipIds: [written(core)[0]!.id], at: START + 4 });
  await expect(notes(page)).toHaveCount(2);
  const second = written(core)[1]!;
  await page.locator(`.clip[data-clip-id="${second.id}"]`).dblclick();
  await expect(notes(page)).toHaveCount(14);
  await expect(notes(page).first()).toHaveAccessibleName('A1 at 26.1.1');
  await expect(button(page, 'Write')).toHaveCount(0);
  await button(page, 'PICK').click();
  const { args } = await core.waitFor('bass.write');
  expect(args.clipId).toBe(second.id);
  expect(args.notes[0]).toEqual({ beat: 0, length: 1.5, midi: 33 });
});

test("cut, or at another tempo, with its notes open: they are the clip's own at once", async ({
  page,
  core,
}) => {
  await make(page, core);
  const [a, b] = [await middle(page, 7), await middle(page, 8)];
  await page.mouse.click((a.x + b.x) / 2, a.y);
  await page.keyboard.press('Control+e');
  await core.waitFor('clip.split');
  await expect(notes(page)).toHaveCount(8);
  await expect(button(page, 'Write')).toHaveCount(0);
  // Twice as fast: the same sound is twice as many beats long, and half of it is in the clip.
  await meanwhile(core, 'song.setTempo', { bpm: core.song.tempo * 2 });
  await expect(notes(page)).toHaveCount(4);
  await expect(notes(page).nth(1)).toHaveAccessibleName('G1 at 26.1.1');
  await expect(button(page, 'Write')).toHaveCount(0);
});

test('moved notes that the clip does not play any more: it says where they are', async ({
  page,
  core,
}) => {
  await make(page, core);
  await notes(page).first().click();
  await page.keyboard.press('ArrowUp');
  const { id } = written(core)[0]!;
  await meanwhile(core, 'bass.write', { clipId: id, notes: [{ beat: 0, length: 4, midi: 30 }] });
  await expect(notes(page)).toHaveCount(1);
  await expect(said(page, 'The notes you moved are in take 1')).toBeVisible();
  await meanwhile(core, 'clip.setTake', { clipId: id, take: 0 });
  await expect(notes(page)).toHaveCount(16);
  await expect.poll(async () => (await midis(page))[0]).toBe(29);
  await expect(button(page, 'Write')).toBeVisible();
  await meanwhile(core, 'clip.split', { clipIds: [id], at: START + 16 });
  await expect(notes(page)).toHaveCount(8);
  await expect(said(page, 'Undo goes back there')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(notes(page)).toHaveCount(16);
  await expect.poll(async () => (await midis(page))[0]).toBe(29);
});

test('a note moved while the last write still runs is not lost with it', async ({ page, core }) => {
  await make(page, core);
  await notes(page).first().click();
  await page.keyboard.press('ArrowUp');
  core.holdCommand('bass.write', true);
  await button(page, 'Write').click();
  const { args } = await core.waitFor('bass.write');
  expect(args.takeId).toBe(written(core)[0]!.takes[0]!.id);
  await button(page, 'Close').click();
  await page.getByRole('button', { name: 'Notes of BASS' }).click();
  await expect(notes(page)).toHaveCount(16);
  await notes(page).nth(1).click();
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await midis(page)).slice(0, 2)).toEqual([29, 32]);
  core.holdCommand('bass.write', false);
  await expect.poll(async () => (await midis(page)).slice(0, 2)).toEqual([29, 31]);
  await expect(said(page, 'The notes you moved are in take 1')).toBeVisible();
  await meanwhile(core, 'clip.setTake', { clipId: written(core)[0]!.id, take: 0 });
  await expect.poll(async () => (await midis(page)).slice(0, 2)).toEqual([29, 32]);
});

test('a note moved onto another one is the one that stays, and it says one was left out', async ({
  page,
  core,
}) => {
  await make(page, core);
  await notes(page).first().click();
  for (let i = 0; i < 8; i++) await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Enter');
  await core.waitFor('bass.write');
  await expect(notes(page)).toHaveCount(15);
  await expect.poll(async () => (await midis(page)).slice(0, 2)).toEqual([28, 33]);
  await expect(said(page, '1 note left out: a bass plays one note at a time')).toBeVisible();
});

test('CTRL+C and CTRL+V with a note chosen are not about the whole clip', async ({
  page,
  core,
}) => {
  await make(page, core);
  await notes(page).first().click();
  await page.keyboard.press('Control+c');
  await expect(page.locator('.notice')).toHaveText('Notes cannot be copied yet');
  await page.keyboard.press('Control+v');
  await page.keyboard.press('ArrowUp');
  await expect(notes(page).first()).toHaveAccessibleName('F1 at 25.1.1');
  expect(sent(core, 'clip.paste')).toEqual([]);
});

test('a step back can be taken forward again', async ({ page, core }) => {
  await make(page, core);
  await notes(page).first().click();
  const first = async () => (await midis(page))[0];
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await first()).toBe(28);
  await expect(button(page, 'Write')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  expect(await first()).toBe(29);
  await page.keyboard.press('Control+y');
  expect(await first()).toBe(30);
  await expect(button(page, 'Write')).toBeVisible();
  expect(sent(core, 'redo')).toEqual([]);
});

test('with the keyboard alone: the button leads into the notes, and ESC back to it', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const bass = page.getByRole('button', { name: 'Bass for LEAD' });
  await bass.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(bass).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(notes(page)).toHaveCount(16);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(notes(page).first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(bass).toBeFocused();
});

test('a trimmed bass opens again, and what was recorded since gets a bass of its own', async ({
  page,
  core,
}) => {
  await make(page, core);
  await page.keyboard.press('Escape');
  const [first] = written(core);
  await meanwhile(core, 'clip.trim', { clipId: first!.id, edge: 'start', to: START + 4 });
  const bass = page.getByRole('button', { name: 'Bass for LEAD' });
  await bass.click();
  await expect(notes(page)).toHaveCount(14);
  expect(sent(core, 'bass.fromTrack')).toHaveLength(1);

  const lead = core.song.tracks.find((t) => t.id === LEAD)!;
  await meanwhile(core, 'clip.duplicate', { clipIds: lead.clips.map((c) => c.id) });
  await bass.click();
  const { args } = await core.waitFor('bass.fromTrack', 2);
  const end = START + LENGTH;
  expect(args).toEqual({ sourceTrackId: LEAD, start: end, end: end + LENGTH });
  await expect(notes(page)).toHaveCount(16);
  await expect(notes(page).first()).toHaveAccessibleName('E1 at 33.1.1');
  expect(written(core).map((c) => c.start)).toEqual([START + 4, end]);
});

test('NOTES stays when a take was recorded beside the bass; the bass has no bass of its own', async ({
  page,
  core,
}) => {
  core.song.tracks[0]!.name = 'Bass';
  await openApp(page, core);
  await expect(page.getByRole('button', { name: 'Bass for LEAD' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bass for Bass' })).toHaveCount(0);
  core.song.tracks[0]!.name = 'RHYTHM';
  await page.getByRole('button', { name: 'Bass for LEAD' }).click();
  await expect(notes(page)).toHaveCount(16);
  const { clips } = core.song.tracks.find((t) => t.id === LEAD)!;
  written(core).push({ ...(clips[0] as AudioClip), id: 'played', start: 132 });
  await meanwhile(core, 'song.setTempo', { bpm: core.song.tempo });
  await expect(page.locator('.clip[data-clip-id="played"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Notes of BASS' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bass for BASS' })).toHaveCount(0);
});

test('the keys choose, move and take out notes, and step back, without touching the song', async ({
  page,
  core,
}) => {
  await make(page, core);
  const before = core.edits().length;
  await list(page).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const second = notes(page).nth(1);
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(list(page)).toHaveAttribute('aria-activedescendant', 'bass-note-1');
  await page.keyboard.press('ArrowUp');
  // No octave under G#1 on this bass: it stays, instead of landing on another note.
  await page.keyboard.press('Shift+ArrowDown');
  await expect(second).toHaveAccessibleName('G#1 at 25.3.1');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(second).toHaveAccessibleName('G#2 at 25.3.2');
  await page.keyboard.press('Delete');
  await expect(notes(page)).toHaveCount(15);
  // Four steps, four times back; the song's own undo is not one of them.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
  await expect(notes(page)).toHaveCount(16);
  await expect.poll(async () => (await midis(page))[1]).toBe(31);
  expect(core.edits()).toHaveLength(before);
  await expect(button(page, 'Write')).toHaveCount(0);

  // All of them an octave up, and ENTER writes them.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Enter');
  const { args } = await core.waitFor('bass.write');
  expect(args.notes.slice(0, 4).map((n: { midi: number }) => n.midi)).toEqual([40, 43, 45, 52]);
});

test('notes that are not written yet are still there when the panel opens again', async ({
  page,
  core,
}) => {
  await make(page, core);
  await notes(page).first().click();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Bass for LEAD' }).click();
  await expect.poll(async () => (await midis(page))[0]).toBe(29);
  await button(page, 'Step back').click();
  await expect.poll(async () => (await midis(page))[0]).toBe(28);
});

test('another way reads the guitar again into a new take of the same clip', async ({
  page,
  core,
}) => {
  await make(page, core);
  await button(page, 'ROOTS').click();
  await core.waitFor('bass.fromTrack', 2);
  const target = core.song.tracks.at(-1)!;
  expect(sent(core, 'bass.fromTrack')[1]!.args).toEqual({
    sourceTrackId: LEAD,
    targetTrackId: target.id,
    ...{ start: START, end: START + LENGTH },
    ...{ style: 'roots', sound: 'both', feel: 'player' },
  });
  await expect(notes(page)).toHaveCount(8);
  await expect(button(page, 'ROOTS')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'ON THE GRID').click();
  await core.waitFor('bass.fromTrack', 3);
  expect(sent(core, 'bass.fromTrack')[2]!.args).toMatchObject({ style: 'roots', feel: 'grid' });
  await expect(button(page, 'ON THE GRID')).toHaveAttribute('aria-pressed', 'true');
  expect(written(core)).toHaveLength(1);
  // The same once more: nothing new, no take, and no word about undoing it.
  await button(page, 'ROOTS').click();
  await core.waitFor('bass.fromTrack', 4);
  await expect(page.locator('.toast').last()).toHaveText(
    'Nothing new in LEAD: the bass stays as it is',
  );
  expect(written(core)[0]!.takes).toHaveLength(3);
});

test('another sound keeps the notes as they are now, the moved ones too', async ({
  page,
  core,
}) => {
  await make(page, core);
  await notes(page).first().click();
  await page.keyboard.press('ArrowUp');
  // Reading the guitar again would lose the moved note: the ways wait, and say why.
  await expect(button(page, 'SAME RIFF')).toBeDisabled();
  await expect(button(page, 'SAME RIFF')).toHaveAttribute(
    'title',
    'WRITE or undo the notes you moved first',
  );
  await button(page, 'PICK').click();
  const { args } = await core.waitFor('bass.write');
  expect(args.sound).toBe('pick');
  expect(args.notes[0].midi).toBe(29);
  await expect(button(page, 'PICK')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'SAME RIFF')).toBeEnabled();
});

test('while it listens the ways wait; a refusal is said and changes nothing', async ({
  page,
  core,
}) => {
  await make(page, core);
  core.holdCommand('bass.fromTrack', true);
  await button(page, 'SAME RIFF').click();
  await expect(panel(page).locator('.hint')).toHaveText('Listening to LEAD…');
  await expect(button(page, 'ROOTS')).toBeDisabled();
  await expect(button(page, 'PICK')).toBeDisabled();
  // The notes wait too, and no key of theirs goes on to the song.
  await notes(page).first().click();
  await list(page).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await expect(notes(page)).toHaveCount(16);
  await expect(notes(page).first()).toHaveAccessibleName('E1 at 25.1.1');
  await expect(page.locator('.notice')).toHaveCount(0);
  core.holdCommand('bass.fromTrack', false);
  await expect(button(page, 'SAME RIFF')).toHaveAttribute('aria-pressed', 'true');
  expect(sent(core, 'bass.write')).toEqual([]);

  core.failNext('bass.write', 'The bass sounds are missing. Install KrasiBeats again');
  await button(page, 'PICK').click();
  await expect(
    page.locator('.toast').filter({ hasText: 'The bass sounds are missing' }),
  ).toBeVisible();
  await expect(button(page, 'FINGERS + PICK')).toHaveAttribute('aria-pressed', 'true');
  await expect(notes(page)).toHaveCount(16);
});

test('the guitar is gone: the notes and the sound still change, the ways say why not', async ({
  page,
  core,
}) => {
  await make(page, core);
  await meanwhile(core, 'track.remove', { trackId: LEAD });
  await expect(button(page, 'ROOTS')).toBeDisabled();
  await expect(button(page, 'ROOTS')).toHaveAttribute('title', /is gone/);
  await button(page, 'DIRTY').click();
  expect((await core.waitFor('bass.write')).args.sound).toBe('dirt');
});

test('a bass that was not read from a guitar says so, and lights no way and no timing', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await meanwhile(core, 'bass.write', {
    start: START,
    notes: [
      { beat: 0, length: 2, midi: 28 },
      { beat: 2, length: 2, midi: 33 },
    ],
  });
  await page.getByRole('button', { name: 'Notes of BASS' }).click();
  await expect(notes(page)).toHaveCount(2);
  for (const name of ['BASS PLAYER', 'SAME RIFF', 'ROOTS', 'WITH ME', 'ON THE GRID']) {
    await expect(button(page, name)).toBeDisabled();
    await expect(button(page, name)).toHaveAttribute('aria-pressed', 'false');
    await expect(button(page, name)).toHaveAttribute('title', /was not read from a guitar/);
  }
  await button(page, 'DIRTY').click();
  expect((await core.waitFor('bass.write', 2)).args.sound).toBe('dirt');
});

test('notes that cannot be read: it says so, and the mixer stays', async ({ page, core }) => {
  await make(page, core);
  await page.keyboard.press('Escape');
  core.failNext('bass.notes', 'The notes of this bass are damaged. Make the bass again');
  await page.getByRole('button', { name: 'Notes of BASS' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'The notes of this bass are damaged' }),
  ).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.mixer')).toBeVisible();
});

test('the clip deleted meanwhile: the mixer is back', async ({ page, core }) => {
  await make(page, core);
  await meanwhile(core, 'clip.delete', { clipIds: [core.song.tracks.at(-1)!.clips[0]!.id] });
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.mixer')).toBeVisible();
});

test('a press between the notes puts the play line there', async ({ page, core }) => {
  await make(page, core);
  const a = await middle(page, 2);
  const b = await middle(page, 3);
  await page.mouse.click((a.x + b.x) / 2, a.y);
  await page.keyboard.press('Space');
  const { args } = await core.waitFor('transport.play');
  expect(args.from).toBeGreaterThan(START + 4);
  expect(args.from).toBeLessThan(START + 6);
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]) {
  test.describe(`at ${size.width}×${size.height}`, () => {
    test.use({ viewport: size });

    test('every button of the panel is whole and none covers another', async ({ page, core }) => {
      await make(page, core);
      await notes(page).first().click();
      await page.keyboard.press('ArrowUp');
      await expect(button(page, 'Write')).toBeVisible();
      const boxes = await panel(page)
        .locator('.ptitle > *')
        .evaluateAll((els) =>
          els.map((e) => {
            const { left, right, top, bottom } = e.getBoundingClientRect();
            return { left, right, top, bottom, cut: e.scrollWidth > e.clientWidth + 1 };
          }),
        );
      for (const [i, b] of boxes.entries()) {
        expect(b.left).toBeGreaterThanOrEqual(i ? boxes[i - 1]!.right - 1 : 0);
        expect(b.right).toBeLessThanOrEqual(size.width);
      }
      // The buttons keep all of their words; the title and the hint give way.
      expect(boxes.slice(2).some((b) => b.cut)).toBe(false);
      // Every note shows without scrolling up or down, in a row tall enough to be hit.
      const view = (await page.locator('.dscroll').boundingBox())!;
      const low = await notes(page).evaluateAll((els) =>
        els.map((e) => ({
          top: e.getBoundingClientRect().top,
          end: e.getBoundingClientRect().bottom,
        })),
      );
      expect(Math.min(...low.map((n) => n.top))).toBeGreaterThanOrEqual(view.y);
      expect(Math.max(...low.map((n) => n.end))).toBeLessThanOrEqual(view.y + view.height);
      const { height } = (await notes(page).first().boundingBox())!;
      expect(height).toBeGreaterThanOrEqual(10);
      const seen = await page.locator('.dscroll').evaluate((el) => el.clientHeight);
      expect(seen / (height + 1)).toBeGreaterThanOrEqual(8);
    });
  });
}
