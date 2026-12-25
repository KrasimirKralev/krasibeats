// The arrow keys on a track header's dB readout and on the
// tempo box started every press again from the song's value, so presses that came before the
// core's answer were lost (three quick presses made +0.5 dB, +1 BPM), and each press was its own
// command and undo step. Now, as on a fader: the shown value moves per press, one command once
// the keys settle.
import type { Locator, Page } from '@playwright/test';
import { beatX, expect, holdTime, laneY, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

/** What another window or the agent does meanwhile. */
async function meanwhile(core: MockCore, name: string, args: object): Promise<void> {
  const res = await fetch(`${core.url}/api/cmd`, {
    method: 'POST',
    headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, args }),
  });
  expect(res.ok).toBe(true);
}

/** Opens a copy of the song's folder, as another window or the agent would: same ids inside. */
async function openCopy(page: Page, core: MockCore): Promise<void> {
  await meanwhile(core, 'song.open', { path: '/home/test/Music/KrasiBeats/Second Song' });
  await expect(page.locator('.songname')).toContainText('SECOND SONG');
}

test("three quick Up presses on a header's dB readout: +1.5 dB, one command", async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  const start = Number(await readout.getAttribute('aria-valuenow'));
  // A slow event stream: the song's own value cannot catch up between the presses.
  core.holdSongEvents(true);
  await readout.focus();
  const go = await holdTime(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  await expect(readout).toHaveAttribute('aria-valuenow', String(start + 1.5));
  await go();
  await core.waitFor('track.setVolume');
  core.holdSongEvents(false);
  await page.waitForTimeout(700);
  const sent = core.edits().filter((c) => c.name === 'track.setVolume');
  expect(sent.map((c) => c.args.db)).toEqual([start + 1.5]);
});

test('three quick Up presses on the tempo box: +3 BPM, one command', async ({ page, core }) => {
  await page.clock.install();
  await openApp(page, core);
  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await expect(tempo).toHaveAttribute('aria-valuenow', '120');
  core.holdSongEvents(true);
  await tempo.focus();
  const go = await holdTime(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  await expect(tempo).toHaveAttribute('aria-valuenow', '123');
  await go();
  await core.waitFor('song.setTempo');
  core.holdSongEvents(false);
  await page.waitForTimeout(700);
  const sent = core.edits().filter((c) => c.name === 'song.setTempo');
  expect(sent.map((c) => c.args.bpm)).toEqual([123]);
  await expect(tempo).toHaveAttribute('aria-valuenow', '123');
});

// Known gap, left open (found by a sweep): a key burst is sent 350 ms after the
// last press, built on what the control showed. A change to the same control that reaches the
// song inside those 350 ms (an undo, the agent) is then overwritten by the burst. Whether the
// burst should be dropped, rebased or win is not decided; this pins the shape until it is.
test.fail(
  'a song change inside a fader key burst is not overwritten by the burst',
  async ({ page, core }) => {
    await page.clock.install();
    await openApp(page, core);
    const t = core.song.tracks[0]!;
    const fader = page
      .getByRole('group', { name: `${t.name} channel` })
      .getByRole('slider', { name: `${t.name} volume` });
    const start = t.volume;
    await fader.focus();
    const go = await holdTime(page);
    await page.keyboard.press('ArrowDown');
    await expect(fader).toHaveAttribute('aria-valuenow', String(start - 0.5));
    // Someone else sets -20 dB before the burst is sent (as the agent or an undo would).
    const res = await fetch(`${core.url}/api/cmd`, {
      method: 'POST',
      headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'track.setVolume', args: { trackId: t.id, db: -20 } }),
    });
    expect(res.ok).toBe(true);
    await expect(fader).toHaveAttribute('aria-valuenow', '-20');
    await go();
    await page.waitForTimeout(700);
    expect(core.song.tracks[0]!.volume).toBe(-20);
  },
);

// A key burst on the header's dB readout is heard per
// press (as a drag is), and a pointer drag or Esc drops a burst that was not sent yet.
const previews = (core: { commands: { name: string; args: Record<string, unknown> }[] }) =>
  core.commands.filter((c) => c.name === 'mix.preview' && c.args.clear === undefined);

test("each Up press on a header's dB readout is heard at once, before the one command", async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const t = core.song.tracks[0]!;
  const readout = page.locator('.hdb').first();
  const start = Number(await readout.getAttribute('aria-valuenow'));
  await readout.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await expect
    .poll(() => previews(core).at(-1)?.args)
    .toEqual({ target: t.id, volume: start + 0.5 });
  await page.keyboard.press('ArrowUp');
  // Past the 30 ms between two previews, well inside the 350 ms before the command.
  await page.clock.runFor(100);
  await expect.poll(() => previews(core).at(-1)?.args).toEqual({ target: t.id, volume: start + 1 });
  expect(core.edits()).toEqual([]);
  await go();
  await core.waitFor('track.setVolume');
  await page.waitForTimeout(300);
  const names = core.commands.map((c) =>
    c.name === 'mix.preview' && c.args.clear ? 'clear' : c.name,
  );
  // Let go of the control only after the song has the value: no jump back in between.
  expect(names.lastIndexOf('clear')).toBeGreaterThan(names.indexOf('track.setVolume'));
  expect(core.edits().map((c) => c.args.db)).toEqual([start + 1]);
});

test('Esc drops a key burst on the dB readout and on the tempo before it is sent', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  const start = await readout.getAttribute('aria-valuenow');
  await readout.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await expect(readout).toHaveAttribute('aria-valuenow', start!);
  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await tempo.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await expect(tempo).toHaveAttribute('aria-valuenow', '120');
  await go();
  await page.waitForTimeout(700);
  expect(core.edits()).toEqual([]);
});

test('a pointer drag drops a key burst that was not sent: one command, the drag’s', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  const start = Number(await readout.getAttribute('aria-valuenow'));
  await readout.focus();
  let go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  const box = (await readout.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await go();
  await page.waitForTimeout(500);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 8, { steps: 4 });
  await page.mouse.up();
  await core.waitFor('track.setVolume');
  await page.waitForTimeout(700);
  // 8 px down is -2 dB from where the drag began; the +0.5 of the dropped burst is not sent.
  expect(core.edits().map((c) => c.args.db)).toEqual([start + 0.5 - 2]);

  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await tempo.focus();
  go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  const tb = (await tempo.boundingBox())!;
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.mouse.down();
  await go();
  await page.waitForTimeout(500);
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2 - 20, { steps: 4 });
  await page.mouse.up();
  await core.waitFor('song.setTempo');
  await page.waitForTimeout(700);
  // 20 px up is +5 BPM from the tempo shown when the drag began (121), not 121 + 1 + 5.
  expect(
    core
      .edits()
      .filter((c) => c.name === 'song.setTempo')
      .map((c) => c.args.bpm),
  ).toEqual([126]);
});

// An arrow on the tempo while the mouse drags it set the key
// timer, so a tempo was sent mid-drag (an extra undo step) and the release sent another.
test('an arrow on the tempo while the mouse drags it: one command, the drag’s', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await tempo.focus();
  const tb = (await tempo.boundingBox())!;
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2 - 20, { steps: 4 });
  await expect(tempo).toHaveAttribute('aria-valuenow', '125');
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(700);
  expect(core.edits()).toEqual([]);
  await page.mouse.up();
  await core.waitFor('song.setTempo');
  await page.waitForTimeout(500);
  // 20 px up is +5 BPM; the arrow pressed meanwhile goes nowhere.
  expect(core.edits().map((c) => c.args.bpm)).toEqual([125]);
});

// A click without movement on the tempo during a key burst
// opened the typing box at the song's tempo, and the presses just made were gone without a word.
test('a click on the tempo during a key burst: the typing box starts from the presses', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await tempo.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  const tb = (await tempo.boundingBox())!;
  await page.mouse.click(tb.x + tb.width / 2, tb.y + tb.height / 2);
  const field = page.getByRole('textbox', { name: 'Tempo' });
  await expect(field).toHaveValue('122');
  await go();
  // Nothing went out on its own: the box holds the burst until Enter.
  await page.waitForTimeout(500);
  expect(core.edits()).toEqual([]);
  await field.press('Enter');
  await core.waitFor('song.setTempo');
  await page.waitForTimeout(300);
  expect(core.edits().map((c) => c.args.bpm)).toEqual([122]);
});

// The header's dB readout lived on across a song change when
// the other song has the same track ids (a copied song folder), so a key burst still waiting
// was sent to the song just opened.
test('a key burst on a dB readout is never sent to a song opened meanwhile', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  await readout.focus();
  // Opened within the burst's 350 ms.
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await openCopy(page, core);
  await go();
  await page.waitForTimeout(700);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
});

// The same for a mixer strip's fader: its strip is keyed by track id as the header was.
test('a key burst on a mixer fader is never sent to a song opened meanwhile', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const t = core.song.tracks[0]!;
  const fader = page
    .getByRole('group', { name: `${t.name} channel` })
    .getByRole('slider', { name: `${t.name} volume` });
  await fader.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await openCopy(page, core);
  await go();
  await page.waitForTimeout(700);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
});

// A press on the dB readout during a key burst started the
// drag's preview line before the burst's line had let go, so the burst's `clear` could reach
// the core after the drag's first preview and the level fell back until the next move.
test('a press on the dB readout in a key burst: the burst lets go before the drag', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  const start = Number(await readout.getAttribute('aria-valuenow'));
  await readout.focus();
  // The burst's preview is still on its way when the press comes, and its command not yet due.
  core.holdReplies(true);
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await core.waitFor('mix.preview');
  const box = (await readout.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await go();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 8, { steps: 4 });
  await page.waitForTimeout(200);
  core.holdReplies(false);
  const line = () =>
    core.commands
      .filter((c) => c.name === 'mix.preview')
      .map((c) => (c.args.clear ? 'clear' : c.args.volume));
  // 8 px up is +2 dB from the value shown when the press came (the burst's +0.5).
  await expect.poll(() => line()).toContain(start + 2.5);
  await page.mouse.up();
  await core.waitFor('track.setVolume');
  await page.waitForTimeout(300);
  const seq = line();
  const firstClear = seq.indexOf('clear');
  expect(firstClear, seq.join(' ')).toBeGreaterThan(0);
  // Before the burst's line let go, only the burst's own value was previewed.
  expect(seq.slice(0, firstClear), seq.join(' ')).toEqual(
    seq.slice(0, firstClear).map(() => start + 0.5),
  );
  expect(core.edits().map((c) => c.args.db)).toEqual([start + 2.5]);
});

// A copied song folder keeps the song's id too, so the keys that held the id kept
// the control, its timer and its burst alive on the copy. The same for the tempo box.
test('a key burst on the tempo is never sent to a copy of the song opened meanwhile', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await tempo.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await openCopy(page, core);
  await go();
  await page.waitForTimeout(700);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
  await expect(tempo).toHaveAttribute('aria-valuenow', '120');
});

// REVERB and MASTER are the same two buses in every song, so their strips were never
// made anew and a burst on them landed on any song opened within 350 ms.
for (const [strip, control] of [
  ['REVERB', 'REVERB volume'],
  ['REVERB', 'SIZE'],
  ['MASTER', 'MASTER volume'],
  ['MASTER', 'CEILING'],
] as const) {
  test(`a key burst on ${control} in the mixer never lands on a song opened meanwhile`, async ({
    page,
    core,
  }) => {
    await page.clock.install();
    await openApp(page, core);
    const slider = page
      .getByRole('group', { name: `${strip} channel` })
      .getByRole('slider', { name: control, exact: true });
    await slider.focus();
    const go = await holdTime(page);
    await page.keyboard.press('ArrowDown');
    await openCopy(page, core);
    await go();
    await page.waitForTimeout(700);
    expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
  });
}

// The effect editor hangs on an effect id, which a copied folder keeps as well.
test('a key burst in the effect editor ends with its song', async ({ page, core }) => {
  await page.clock.install();
  await openApp(page, core);
  await page
    .getByRole('group', { name: 'MASTER channel' })
    .getByRole('button', { name: /LIMITER/ })
    .first()
    .click();
  const editor = page.getByRole('dialog', { name: 'LIMITER on MASTER' });
  await editor.getByRole('slider').first().focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowDown');
  await openCopy(page, core);
  await expect(editor).toHaveCount(0);
  await go();
  await page.waitForTimeout(700);
  expect(core.edits().map((c) => c.name)).toEqual(['song.open']);
});

// A drag whose release never came (the pointer was taken away) left the tempo box
// waiting for it, and every later arrow was swallowed without a word.
for (const lost of ['pointercancel', 'lostpointercapture'] as const) {
  test(`the arrows on the tempo work again after a drag that ended in ${lost}`, async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
    await tempo.focus();
    const tb = (await tempo.boundingBox())!;
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
    await page.mouse.down();
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2 - 20, { steps: 4 });
    await expect(tempo).toHaveAttribute('aria-valuenow', '125');
    await tempo.evaluate((el, kind) => {
      const pointerId = 1;
      if (kind === 'lostpointercapture') el.releasePointerCapture(pointerId);
      else el.dispatchEvent(new PointerEvent(kind, { pointerId, bubbles: true }));
    }, lost);
    // Chrome tells of a lost capture with the pointer's next event.
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2 - 21);
    // A release taken away commits nothing: the song's tempo is back.
    await expect(tempo).toHaveAttribute('aria-valuenow', '120');
    await page.keyboard.press('ArrowUp');
    await expect(tempo).toHaveAttribute('aria-valuenow', '121');
    await core.waitFor('song.setTempo');
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect(core.edits().map((c) => c.args.bpm)).toEqual([121]);
  });
}

// Enter opened the typing box but left the burst's timer running, so Esc in the box
// did not back out: the burst's tempo was sent all the same.
test('Enter during a key burst on the tempo, then Esc: nothing is sent', async ({ page, core }) => {
  await page.clock.install();
  await openApp(page, core);
  const tempo = page.getByRole('spinbutton', { name: /^Tempo in BPM/ });
  await tempo.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  const field = page.getByRole('textbox', { name: 'Tempo' });
  await expect(field).toHaveValue('122');
  await field.press('Escape');
  await expect(tempo).toHaveAttribute('aria-valuenow', '120');
  await go();
  await page.waitForTimeout(700);
  expect(core.edits()).toEqual([]);
});

// A press right after a release found no line to wait for, so the release's `clear`
// could reach the core after the new drag's first preview and the level fell back.
test('a press right after a release: the first drag lets go before the second is heard', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const readout = page.locator('.hdb').first();
  const start = Number(await readout.getAttribute('aria-valuenow'));
  const box = (await readout.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const line = () =>
    core.commands
      .filter((c) => c.name === 'mix.preview' || c.name === 'track.setVolume')
      .map((c) => (c.name === 'track.setVolume' ? 'sent' : c.args.clear ? 'clear' : c.args.volume));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 8, { steps: 4 });
  await expect.poll(() => line()).toContain(start + 2);
  // The release's own command is still on its way when the next press comes.
  core.holdReplies(true);
  await page.mouse.up();
  await core.waitFor('track.setVolume');
  await page.mouse.down();
  await page.mouse.move(x, y - 16, { steps: 4 });
  await page.waitForTimeout(200);
  core.holdReplies(false);
  await expect.poll(() => line()).toContain(start + 4);
  // Nothing of the second drag reaches the core between the first one's command and its letting go.
  const seq = line();
  expect(seq[seq.indexOf('sent') + 1], seq.join(' ')).toBe('clear');
  await page.mouse.up();
  await core.waitFor('track.setVolume', 2);
  expect(core.edits().map((c) => c.args.db)).toEqual([start + 2, start + 4]);
});

// Found on a slow machine: a key burst's own command landed while the mouse already dragged the
// control on, the new value of the song wiped the dragged one, and the release sent nothing. The
// same when the agent or an undo changes what the hand is holding. A held control keeps the
// hand's value; the release is the newest word.
for (const held of [
  {
    control: 'a fader',
    of: (page: Page, track: string) => page.getByRole('slider', { name: `${track} volume` }).last(),
    outside: (trackId: string) => ({ name: 'track.setVolume', args: { trackId, db: -20 } }),
    sends: 'track.setVolume',
  },
  {
    control: 'a knob',
    of: (page: Page, track: string) =>
      page.getByRole('group', { name: `${track} channel` }).getByRole('slider', { name: 'PAN' }),
    outside: (trackId: string) => ({ name: 'track.setPan', args: { trackId, pan: -0.8 } }),
    sends: 'track.setPan',
  },
  {
    control: 'the dB readout',
    of: (page: Page) => page.locator('.hdb').first(),
    outside: (trackId: string) => ({ name: 'track.setVolume', args: { trackId, db: -20 } }),
    sends: 'track.setVolume',
  },
  {
    control: 'the tempo',
    of: (page: Page) => page.getByRole('spinbutton', { name: /^Tempo in BPM/ }),
    outside: () => ({ name: 'song.setTempo', args: { bpm: 90 } }),
    sends: 'song.setTempo',
  },
]) {
  test(`a change from elsewhere does not take ${held.control} out of the hand`, async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const t = core.song.tracks[0]!;
    const el = held.of(page, t.name);
    const box = (await el.boundingBox())!;
    const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
    await page.mouse.move(...at);
    await page.mouse.down();
    await page.mouse.move(at[0], at[1] - 20, { steps: 4 });
    const mine = await el.getAttribute('aria-valuenow');
    const res = await fetch(`${core.url}/api/cmd`, {
      method: 'POST',
      headers: { authorization: `Bearer ${core.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(held.outside(t.id)),
    });
    expect(res.ok).toBe(true);
    await page.waitForTimeout(300);
    await expect(el).toHaveAttribute('aria-valuenow', mine!);
    // The hand lets go without another move: its value is still what counts.
    await page.mouse.up();
    await core.waitFor(held.sends, 2);
    await expect(el).toHaveAttribute('aria-valuenow', mine!);
    expect(core.edits().map((c) => c.name)).toEqual([held.sends, held.sends]);
  });
}

// What the player does before the keys rest comes after the presses. Ctrl+Z went out before them:
// it took back the edit before, and then the level came as a new step. M hid the mixer, and the
// level that was shown was never sent.
const names = (core: MockCore) => core.edits().map((c) => c.name);
const clipEl = (page: Page, id: string) => page.locator(`.lanes .clip[data-clip-id="${id}"]`);
const ARROWS: [string, (page: Page) => Locator][] = [
  ['a fader', (page) => page.locator('[data-strip="t1"] .fader')],
  ['a knob', (page) => page.locator('[data-strip="t1"]').getByRole('slider', { name: 'PAN' })],
  ["the level in a track's header", (page) => page.locator('.hdb').first()],
  ['the tempo', (page) => page.getByRole('spinbutton', { name: /^Tempo in BPM/ })],
];

for (const [name, of] of ARROWS)
  test(`Ctrl+Z right after an arrow on ${name} takes back that press, not the edit before`, async ({
    page,
    core,
  }) => {
    await page.clock.install();
    await openApp(page, core);
    await meanwhile(core, 'clip.rename', { clipId: 'c535', name: 'KEEP ME' });
    await expect(clipEl(page, 'c535')).toHaveAttribute('aria-label', /KEEP ME/);
    const el = of(page);
    const before = await el.getAttribute('aria-valuenow');
    await el.focus();
    const go = await holdTime(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(el).not.toHaveAttribute('aria-valuenow', before!);
    await page.keyboard.press('Control+z');
    await expect(el).toHaveAttribute('aria-valuenow', before!);
    await go();
    await page.waitForTimeout(600);
    expect(names(core)).toEqual(['clip.rename']);
    // There is nothing unsent now: the next one is about the edit before.
    await page.keyboard.press('Control+z');
    await core.waitFor('undo');
    expect(names(core)).toEqual(['clip.rename', 'undo']);
  });

test('Esc right after the arrows on a fader or a knob takes them back, and only them', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await page.mouse.click(await beatX(page, 98), await laneY(page, 2, 18));
  await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
  const go = await holdTime(page);
  for (const [, of] of ARROWS.slice(0, 2)) {
    const before = await of(page).getAttribute('aria-valuenow');
    await of(page).focus();
    await page.keyboard.press('ArrowDown');
    await expect(of(page)).not.toHaveAttribute('aria-valuenow', before!);
    await page.keyboard.press('Escape');
    await expect(of(page)).toHaveAttribute('aria-valuenow', before!);
  }
  await go();
  await page.waitForTimeout(600);
  expect(core.edits()).toEqual([]);
  await expect(clipEl(page, 'c180')).toHaveClass(/sel/);
});

test('a click on ↶ right after an arrow on a fader: the level goes first, then comes back', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await meanwhile(core, 'clip.rename', { clipId: 'c535', name: 'KEEP ME' });
  await expect(page.locator('.histbtn.undo')).toBeEnabled();
  const fader = page.locator('[data-strip="t1"] .fader');
  const before = await fader.getAttribute('aria-valuenow');
  await fader.focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await page.locator('.histbtn.undo').click();
  await core.waitFor('undo');
  await go();
  await page.waitForTimeout(600);
  expect(names(core)).toEqual(['clip.rename', 'track.setVolume', 'undo']);
  await expect(fader).toHaveAttribute('aria-valuenow', before!);
  await expect(clipEl(page, 'c535')).toHaveAttribute('aria-label', /KEEP ME/);
});

test('M right after the arrows on a fader: the mixer goes, the level is kept', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  const { id, volume } = core.song.tracks[0]!;
  await page.locator('[data-strip="t1"] .fader').focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('m');
  await expect(page.locator('.mixer')).toHaveCount(0);
  await go();
  await page.waitForTimeout(600);
  expect(core.edits()).toEqual([
    { name: 'track.setVolume', args: { trackId: id, db: volume + 1 } },
  ]);
});

test('a click elsewhere right after an arrow on a knob of an effect keeps its value', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await page.locator('[data-strip="t1"] .ins button').first().click();
  await page.locator('.fxed').getByRole('slider').first().focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await page.mouse.click(await beatX(page, 70), await laneY(page, 2, 50));
  await expect(page.locator('.fxed')).toHaveCount(0);
  await go();
  await page.waitForTimeout(600);
  expect(names(core)).toEqual(['effect.set']);
});

test('a track that goes takes the presses on its fader with it: nothing is sent or said', async ({
  page,
  core,
}) => {
  await page.clock.install();
  await openApp(page, core);
  await page.locator('[data-strip="t1"] .fader').focus();
  const go = await holdTime(page);
  await page.keyboard.press('ArrowUp');
  await meanwhile(core, 'track.remove', { trackId: 't1' });
  await expect(page.locator('[data-strip="t1"]')).toHaveCount(0);
  await go();
  await page.waitForTimeout(600);
  expect(names(core)).toEqual(['track.remove']);
  await expect(page.locator('.toast')).toHaveCount(0);
});
