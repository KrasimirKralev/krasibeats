// The window's loop tools, repeat grip, REMOVE TRACK and the export range, on the
// real stack. Each test says which production change would turn it red.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { BAR, expect, openWindow, test, type Screen } from './fixture.ts';
import { sleep, until, type Stack } from './stack.ts';
import { clipOn, readJournal, recordRiseTake, SR } from './takes.ts';
import { frequency, mono, peakDb, readWav, riseOnsets } from './wav.ts';

const trackOf = async (stack: Stack, name: string) =>
  (await stack.song()).song.tracks.find((t) => t.name === name)!;

/** Every command the page sends, by name, as the core receives it (args included). */
function sentCommands(page: Page): { name: string; args: any }[] {
  const sent: { name: string; args: any }[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST' || !req.url().endsWith('/api/cmd')) return;
    const body = req.postDataJSON() as { name: string; args: any } | null;
    if (body) sent.push(body);
  });
  return sent;
}

const named = (sent: { name: string; args: any }[], name: string) =>
  sent.filter((c) => c.name === name).map((c) => c.args);

async function rulerY(screen: Screen): Promise<number> {
  const box = await screen.page.locator('.ruler').boundingBox();
  if (!box) throw new Error('no ruler');
  return box.y + box.height / 2;
}

/** Plays [from, …) for `seconds` with the capture on; the mono output. */
async function hear(stack: Stack, name: string, from: number, seconds: number) {
  return mono(await stack.capture(name, () => stack.playFor(from, seconds)));
}

/** MP3 length in seconds, by ffprobe. */
function mp3Seconds(stack: Stack, file: string): number {
  const probe = spawnSync(
    join(stack.binDir, 'ffprobe'),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' },
  );
  expect(probe.status).toBe(0);
  return Number(probe.stdout.trim());
}

// Red when loopArgs (screen/src/api/contract.ts) stops taking the selected clips' span, stops
// toggling an existing loop, or stops making 4 bars from the cursor's bar when there is none;
// or when the LOOP button (screen/src/components/TopBar.tsx) is not wired to it.
test('LOOP button and L: the selected clip, on and off, 4 bars from the cursor; it wraps', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await trackOf(stack, 'GUITAR');
  // A 4-beat clip at beat 8 opening with a 30 ms 1 kHz burst: the marker tone of each pass.
  const clipId = await stack.placeTone(guitar.id, 8, 4, { hz: 1000, burstMs: 30, name: 'mark' });
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  const button = page.getByRole('button', { name: 'Loop (L)' });
  await expect(button).toHaveAttribute('aria-pressed', 'false');

  // A clip selected: L loops exactly that clip.
  await page.mouse.click(await screen.beatX(10), await screen.laneY(0, BAR));
  await expect(page.locator(`[data-clip-id="${clipId}"]`)).toHaveClass(/sel/);
  await page.keyboard.press('KeyL');
  let disk = await stack.diskSong((s) => s.session.loop.on, 'the loop on');
  expect(disk.session.loop).toEqual({ on: true, start: 8, end: 12 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');

  // Heard: the marker tone comes round once per 2 s pass (4 beats at 120 BPM).
  const x = await hear(stack, 'loop-clip', 8, 6.6);
  const hits = riseOnsets(x, SR, { thresholdDb: -30 });
  expect(hits.length).toBeGreaterThanOrEqual(3);
  for (let i = 1; i < hits.length; i++) {
    expect(Math.abs((hits[i]! - hits[i - 1]!) / SR - 2), `pass ${i}`).toBeLessThan(0.003);
  }

  // Nothing selected: L turns the loop off, the button turns it on again.
  await page.keyboard.press('Escape');
  await expect(page.locator(`[data-clip-id="${clipId}"]`)).not.toHaveClass(/sel/);
  await page.keyboard.press('KeyL');
  disk = await stack.diskSong((s) => !s.session.loop.on, 'the loop off');
  expect(disk.session.loop).toEqual({ on: false, start: 8, end: 12 });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  disk = await stack.diskSong((s) => s.session.loop.on, 'the loop on again');
  expect(disk.session.loop).toEqual({ on: true, start: 8, end: 12 });
  expect(named(sent, 'loop.set')).toEqual([
    { on: true, start: 8, end: 12 },
    { on: false },
    { on: true },
  ]);

  // A song with no loop yet (an empty span): L loops the 4 bars from the cursor's bar.
  const { song } = await stack.song();
  const dir = join(stack.songsDir, 'No Loop Yet');
  mkdirSync(join(dir, 'audio'), { recursive: true });
  const bare = {
    ...song,
    id: `${song.id}-noloop`,
    name: 'No Loop Yet',
    tracks: song.tracks.map((t) => ({ ...t, clips: [] })),
    session: { ...song.session, loop: { on: false, start: 0, end: 0 } },
  };
  writeFileSync(join(dir, 'song.json'), `${JSON.stringify(bare, null, 2)}\n`);
  await stack.cmd('song.open', { path: dir });
  await screen.pin(bare.id);
  await expect(page.locator('.songname')).toContainText(/no loop yet/i);
  // Bar 6 is beats 20-24 in 4/4: the cursor on beat 22.
  await page.mouse.click(await screen.beatX(22), await rulerY(screen));
  await expect(page.locator('.t-pos b')).toHaveText(/^6\.3\./);
  await page.keyboard.press('KeyL');
  disk = await stack.diskSong((s) => s.session.loop.on, 'the 4-bar loop');
  expect(disk.session.loop).toEqual({ on: true, start: 20, end: 36 });
});

// Red when the ruler (screen/src/components/Ruler.tsx, Timeline.tsx) sends loop.set on a plain
// click, sends one per pointer move instead of one per gesture, or moves/resizes the wrong edge.
test('ruler drag makes the loop, a click moves the cursor; brace moves and resizes', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  const y = await rulerY(screen);
  const pos = page.locator('.t-pos b');

  // A drag from beat 20 to 28: one loop.set, on. (A drag over the new song's off 0-16 brace has
  // its own test below.)
  await screen.drag([await screen.beatX(20), y], [await screen.beatX(28), y], 12);
  let disk = await stack.diskSong((s) => s.session.loop.on, 'the dragged loop');
  expect(disk.session.loop).toEqual({ on: true, start: 20, end: 28 });
  expect(named(sent, 'loop.set')).toEqual([{ on: true, start: 20, end: 28 }]);
  await expect(page.locator('.loopr')).not.toHaveClass(/off/);

  // A press that moves 3 px is a click: the cursor goes to beat 32 (bar 9), the loop stays.
  await page.mouse.move(await screen.beatX(32), y);
  await page.mouse.down();
  await page.mouse.move((await screen.beatX(32)) + 3, y);
  await page.mouse.up();
  await expect(pos).toHaveText(/^9\.1\./);
  await sleep(300);
  expect(named(sent, 'loop.set')).toHaveLength(1);

  // The brace's body moves the loop by 4 beats; its right edge adds 4, its left edge takes 2.
  await screen.drag([await screen.beatX(24), y], [await screen.beatX(28), y], 10);
  disk = await stack.diskSong((s) => s.session.loop.start === 24, 'the moved loop');
  expect(disk.session.loop).toEqual({ on: true, start: 24, end: 32 });
  const right = await screen.beatX(32);
  await screen.drag([right - 3, y], [right - 3 + 4 * 20, y], 10);
  disk = await stack.diskSong((s) => s.session.loop.end === 36, 'the longer loop');
  expect(disk.session.loop).toEqual({ on: true, start: 24, end: 36 });
  const left = await screen.beatX(24);
  await screen.drag([left + 3, y], [left + 3 - 2 * 20, y], 10);
  disk = await stack.diskSong((s) => s.session.loop.start === 22, 'the earlier start');
  expect(disk.session.loop).toEqual({ on: true, start: 22, end: 36 });
  expect(named(sent, 'loop.set')).toEqual([
    { on: true, start: 20, end: 28 },
    { start: 24, end: 32 },
    { start: 24, end: 36 },
    { start: 22, end: 36 },
  ]);
});

// Red when the ruler (zoneAt in screen/src/components/Ruler.tsx) treats the dashed brace of an off
// loop as a move/resize target again. A case met in use: on a new song (loop off, bars 1-4)
// a drag from beat 8 to 16 moved the off brace to 8-24 and left the loop off.
test('ruler drag over the off brace of a new song draws that loop and turns it on', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  const y = await rulerY(screen);
  const button = page.getByRole('button', { name: 'Loop (L)' });
  expect((await stack.song()).song.session.loop).toEqual({ on: false, start: 0, end: 16 });
  await expect(page.locator('.loopr')).toHaveClass(/\boff\b/);

  // Inside bars 1-4, over the brace's body.
  await screen.drag([await screen.beatX(8), y], [await screen.beatX(16), y], 12);
  let disk = await stack.diskSong((s) => s.session.loop.on, 'the drawn loop');
  expect(disk.session.loop).toEqual({ on: true, start: 8, end: 16 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.loopr')).not.toHaveClass(/\boff\b/);

  // Off again (L, nothing selected): a drag from the brace's right edge draws, not resizes.
  await page.keyboard.press('KeyL');
  disk = await stack.diskSong((s) => !s.session.loop.on, 'the loop off');
  expect(disk.session.loop).toEqual({ on: false, start: 8, end: 16 });
  await screen.drag([(await screen.beatX(16)) - 1, y], [await screen.beatX(20), y], 12);
  disk = await stack.diskSong((s) => s.session.loop.on, 'the second drawn loop');
  expect(disk.session.loop).toEqual({ on: true, start: 16, end: 20 });
  expect(named(sent, 'loop.set')).toEqual([
    { on: true, start: 8, end: 16 },
    { on: false },
    { on: true, start: 16, end: 20 },
  ]);
});

// Red when loopArgs (screen/src/api/contract.ts) stops turning the loop off on a second L over
// the selection it already plays, or stops moving it to another selected clip; or when
// the engine does not wrap at the loop end, or still wraps once the loop is off.
test('L on a recorded clip loops it (heard); L again plays on past its end', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  const button = page.getByRole('button', { name: 'Loop (L)' });
  // About 5 beats (2.5 s: the engine refuses loops under 2 s), silent for its first 300 ms.
  const { clip, song } = await recordRiseTake(stack, { from: 0, until: 5 });
  const spb = 60 / song.tempo;
  const end = clip.start + clip.length;
  const seconds = clip.length * spb;
  const looped = { on: true, start: clip.start, end };
  await page.mouse.click(await screen.beatX(1), await screen.laneY(0, BAR));
  await expect(page.locator(`[data-clip-id="${clip.id}"]`)).toHaveClass(/sel/);

  await page.keyboard.press('KeyL');
  let disk = await stack.diskSong((s) => s.session.loop.on, 'the clip looped');
  expect(disk.session.loop).toEqual(looped);
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  // Heard: the rise from silence comes round once per pass.
  let x = await hear(stack, 'loop-take', clip.start, 2.5 * seconds);
  let rises = riseOnsets(x, SR);
  expect(rises).toHaveLength(3);
  for (let k = 1; k < 3; k++) {
    expect(Math.abs((rises[k]! - rises[k - 1]!) / SR - seconds), `pass ${k}`).toBeLessThan(0.003);
  }

  // The same clip still selected: L stops the loop and keeps its range.
  await page.keyboard.press('KeyL');
  disk = await stack.diskSong((s) => !s.session.loop.on, 'the loop off');
  expect(disk.session.loop).toEqual({ ...looped, on: false });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  // Heard: one rise, then the play line runs on past the clip end into silence.
  const playing = stack.mark();
  x = await hear(stack, 'past-the-end', clip.start, seconds + 1.5);
  rises = riseOnsets(x, SR);
  expect(rises).toHaveLength(1);
  // Its last second is well past the clip end; a wrap would put the sine back there.
  expect(peakDb(x, x.length - SR, x.length)).toBeLessThan(-60);
  const rolled = stack.events
    .slice(playing)
    .filter((e) => e.type === 'transport' && e.data.playing)
    .map((e) => e.data as { beat: number; looping: boolean });
  expect(Math.max(...rolled.map((t) => t.beat))).toBeGreaterThan(end + 1);
  expect(rolled.some((t) => t.looping)).toBe(false);

  // A third L loops it again; another clip selected, L moves the loop there.
  await page.keyboard.press('KeyL');
  disk = await stack.diskSong((s) => s.session.loop.on, 'the clip looped again');
  expect(disk.session.loop).toEqual(looped);
  const vocals = await trackOf(stack, 'VOCALS');
  const other = await stack.placeTone(vocals.id, 8, 4, { hz: 660, name: 'other' });
  await page.mouse.click(await screen.beatX(10), await screen.laneY(1, BAR));
  await expect(page.locator(`[data-clip-id="${other}"]`)).toHaveClass(/sel/);
  await page.keyboard.press('KeyL');
  disk = await stack.diskSong((s) => s.session.loop.start === 8, 'the loop on the other clip');
  expect(disk.session.loop).toEqual({ on: true, start: 8, end: 12 });
  expect(named(sent, 'loop.set')).toEqual([looped, { on: false }, looped, disk.session.loop]);
});

// Red when F9 records from the cursor instead of the loop start with the loop on
// (screen/src/actions.ts record), or the passes do not land as takes of one clip.
test('F9 with the loop on records from the loop start; one take per pass; TAKE n/m', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  // 8 beats at 120 BPM: a 4 s loop (the engine refuses loops under 2 s).
  await stack.cmd('loop.set', { on: true, start: 8, end: 16 });
  const guitar = await trackOf(stack, 'GUITAR');
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  const hz = [440, 660, 880];
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: hz[0], amp: 0.5 });
  // The cursor far from the loop: F9 still records from the loop start.
  await page.mouse.click(await screen.beatX(30), await screen.laneY(0));
  const since = stack.mark();
  await page.keyboard.press('F9');
  const counting = await stack.waitEvent('transport', (t) => t.countIn, { since });
  expect(counting.beat).toBeLessThan(8);
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  const { songDir } = await stack.song();
  const journal = readJournal(songDir);
  expect([journal.start, journal.loop]).toEqual([8, { start: 8, end: 16 }]);
  expect(named(sent, 'transport.record')).toEqual([{ from: 8 }]);
  const recording = () =>
    stack.events.slice(since).filter((e) => e.type === 'transport' && e.data.recording);
  const wrapCount = () => {
    const r = recording();
    return r.filter((e, i) => i > 0 && e.data.beat < r[i - 1]!.data.beat - 1).length;
  };
  for (let pass = 1; pass <= 2; pass++) {
    await until(() => wrapCount() >= pass, `loop wrap ${pass}`, 9000);
    await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: hz[pass], amp: 0.5 });
  }
  await sleep(1200);
  const stopAt = stack.mark();
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since: stopAt, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, guitar.id), 'the loop take');
  const clip = clipOn(disk, guitar.id)!;
  expect([clip.start, clip.length]).toEqual([8, 8]);
  expect(clip.takes).toHaveLength(3);
  // The last whole pass is the one that plays; the badge says so.
  expect(clip.activeTake).toBe(1);
  await expect(page.locator(`[data-clip-id="${clip.id}"]`)).toContainText('TAKE 2/3');
  const wav = mono(readWav(join(songDir, clip.takes[0]!.file)));
  clip.takes.forEach((take, k) => {
    expect(take.file).toBe(clip.takes[0]!.file);
    expect(take.offset).toBeCloseTo(clip.takes[0]!.offset + 4 * k, 3);
    const to = k < 2 ? take.offset + 3.9 : take.offset + 0.9;
    const pitch = frequency(wav, SR, (take.offset + 0.4) * SR, to * SR);
    expect(Math.abs(pitch - hz[k]!), `pass ${k + 1} pitch`).toBeLessThan(1);
  });
});

// Red when Recorder.start (core/src/recorder.ts) lets a take start away from the loop
// start while the loop is on: from beat 30, outside the loop, the engine counted in for ever and
// never started the take; from inside it the passes would land in the wrong places.
test('with the loop on, transport.record starts only at the loop start', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  await stack.cmd('loop.set', { on: true, start: 8, end: 16 });
  const guitar = await trackOf(stack, 'GUITAR');
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  const { songDir } = await stack.song();
  const refusal =
    'The loop is on: recording starts at the loop start (beat 8). ' +
    'Turn the loop off to record from another place';
  const refused = stack.mark();
  for (const from of [30, 10]) {
    const r = await stack.cmdRaw('transport.record', { from });
    expect([r.status, r.error], `from ${from}`).toEqual([400, refusal]);
  }
  await sleep(1000);
  const rolling = (t: { playing: boolean; recording: boolean; countIn: boolean }) =>
    t.playing || t.recording || t.countIn;
  const rolled = stack.events
    .slice(refused)
    .filter((e) => e.type === 'transport' && rolling(e.data));
  expect(rolled, 'nothing plays or records').toEqual([]);
  expect(stack.files(songDir)).not.toContain('.recording.json');

  // From the loop start, and with no `from` at all: both record from beat 8, in the loop.
  for (const args of [{ from: 8 }, {}]) {
    const since = stack.mark();
    await stack.cmd('transport.record', args);
    await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
      since,
      timeoutMs: 20_000,
    });
    const journal = readJournal(songDir);
    expect([journal.start, journal.loop], JSON.stringify(args)).toEqual([8, { start: 8, end: 16 }]);
    await stack.cmd('transport.stop');
    await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  }
});

// Red when the repeat grip (screen/src/components/ClipView.tsx, Timeline.tsx) sends a count other
// than the whole spans pulled out, sends anything after Esc, or the copies are separate undo
// steps (core clip.duplicate count, core/src/model/clip-ops.ts).
test('repeat grip: 3 spans out make 3 copies in one step; Esc cancels; one Ctrl+Z', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  const { clip, trackId, song } = await recordRiseTake(stack, { from: 0, until: 3 });
  const L = clip.length;
  const end = clip.start + L;
  await page.mouse.click(await screen.beatX(1), await screen.laneY(0, BAR));
  const view = page.locator(`[data-clip-id="${clip.id}"]`);
  await expect(view).toHaveClass(/sel/);
  const grip = view.locator('[data-repeat-grip]');
  await expect(grip).toBeVisible();
  const g = (await grip.boundingBox())!;
  const at: [number, number] = [g.x + g.width / 2, g.y + g.height / 2];
  const ghosts = page.locator('.clip.ghost');

  // Esc in the middle of a pull: nothing is sent, the clip stays selected.
  await page.mouse.move(...at);
  await page.mouse.down();
  await page.mouse.move(await screen.beatX(end + 2.5 * L), at[1], { steps: 8 });
  await expect(ghosts).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(ghosts).toHaveCount(0);
  await page.mouse.move((await screen.beatX(end + 2.5 * L)) + 1, at[1]);
  await page.mouse.up();
  await sleep(300);
  expect(named(sent, 'clip.duplicate')).toEqual([]);
  await expect(view).toHaveClass(/sel/);

  // Three and a half spans out: three copies, one command, one undo step.
  await page.mouse.move(...at);
  await page.mouse.down();
  await page.mouse.move(await screen.beatX(end + 3.5 * L), at[1], { steps: 10 });
  await expect(ghosts).toHaveCount(3);
  await page.mouse.up();
  const disk = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === trackId)?.clips.length ?? 0) === 4,
    'four clips on GUITAR',
  );
  expect(named(sent, 'clip.duplicate')).toEqual([{ clipIds: [clip.id], count: 3 }]);
  const clips = [...disk.tracks.find((t) => t.id === trackId)!.clips].sort(
    (a, b) => a.start - b.start,
  );
  clips.forEach((c, k) => expect(c.start).toBeCloseTo(k * L, 6));
  const history = await stack.cmd<{ undo: { label: string }[] }>('history');
  expect(history.undo.at(-1)?.label).toBe('Repeat clips ×3');

  // Heard at once (no settle since ACC-A): four rises from silence to the sine, one clip apart.
  const spb = 60 / song.tempo;
  const x = await hear(stack, 'grip', 0, 4 * L * spb + 0.5);
  const rises = riseOnsets(x, SR);
  expect(rises).toHaveLength(4);
  for (let k = 1; k < 4; k++) {
    expect(Math.abs((rises[k]! - rises[k - 1]!) / SR - L * spb), `copy ${k}`).toBeLessThan(0.003);
  }

  await screen.focusSong();
  await page.keyboard.press('Control+z');
  const undone = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === trackId)?.clips.length ?? 0) === 1,
    'the repeat undone',
  );
  expect(undone.tracks.find((t) => t.id === trackId)!.clips[0]!.id).toBe(clip.id);
});

// Red when REMOVE TRACK (screen/src/components/TrackHeader.tsx input menu) does not send
// track.remove, or when undo does not bring the clips back into the engine's mirror.
test('REMOVE TRACK takes the track and its clips; Ctrl+Z brings both back, heard again', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const vocals = await trackOf(stack, 'VOCALS');
  const clipId = await stack.placeTone(vocals.id, 0, 2, { hz: 440, name: 'voc' });
  const screen = await openWindow(stack);
  const page = screen.page;
  const sent = sentCommands(page);
  let x = await hear(stack, 'voc-before', 0, 0.9);
  expect(peakDb(x)).toBeGreaterThan(-12);

  const menu = page.getByRole('combobox', { name: 'VOCALS input' });
  await expect(menu.locator('option').last()).toHaveText('REMOVE TRACK');
  await menu.selectOption({ label: 'REMOVE TRACK' });
  const gone = await stack.diskSong((s) => !s.tracks.some((t) => t.id === vocals.id), 'no VOCALS');
  expect(gone.tracks.map((t) => t.name)).toEqual(['GUITAR', 'DRUMS']);
  expect(named(sent, 'track.remove')).toEqual([{ trackId: vocals.id }]);
  await expect(page.getByRole('combobox', { name: 'VOCALS input' })).toHaveCount(0);
  x = await hear(stack, 'voc-gone', 0, 0.9);
  expect(peakDb(x)).toBeLessThan(-80);

  await screen.focusSong();
  await page.keyboard.press('Control+z');
  const back = await stack.diskSong((s) => s.tracks.some((t) => t.id === vocals.id), 'VOCALS back');
  expect(back.tracks.map((t) => t.name)).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  expect(back.tracks.find((t) => t.id === vocals.id)!.clips.map((c) => c.id)).toEqual([clipId]);
  await expect(page.getByRole('combobox', { name: 'VOCALS input' })).toHaveValue('in2');
  // The engine plays it again, from its first sample, with no settle (ACC-A).
  x = await hear(stack, 'voc-back', 0, 0.9);
  expect(peakDb(x)).toBeGreaterThan(-12);
  const start = riseOnsets(x, SR)[0]!;
  expect(Math.abs(frequency(x, SR, start + 0.05 * SR, start + 0.5 * SR) - 440)).toBeLessThan(1);
});

// What EXPORT renders today: the time selection first, else the loop when it is on, else the
// whole song plus a 2 s tail. Red when exportRange (screen/src/api/contract.ts) or the menu's args
// change that order.
test('EXPORT renders the selection, else the loop, else the whole song', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await trackOf(stack, 'GUITAR');
  await stack.placeTone(guitar.id, 0, 16, { hz: 440, name: 'song' });
  await stack.cmd('loop.set', { on: true, start: 4, end: 8 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const { songDir } = await stack.song();
  const exportFrom = async (label: RegExp): Promise<string> => {
    await page.locator('.songname').click();
    const item = page.getByRole('menuitem', { name: label });
    await expect(item).toBeVisible();
    const before = stack.files(join(songDir, 'exports'));
    await item.click();
    const file = await until(
      () =>
        stack
          .files(join(songDir, 'exports'))
          // A hidden file is one that is still being written.
          .find((f) => f.endsWith('.mp3') && !f.startsWith('.') && !before.includes(f)),
      'the new MP3',
      60_000,
    );
    await expect(page.getByText(/^Saved: /)).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('Escape');
    // One export per second at most: the name carries the second.
    await sleep(1100);
    return join(songDir, 'exports', file);
  };

  // The loop is on (beats 4-8, bar 2): 2 s.
  let file = await exportFrom(/^Export MP3 · the loop \(bar 2\)$/);
  expect(Math.abs(mp3Seconds(stack, file) - 2)).toBeLessThan(0.1);

  // A time selection wins over the loop: beats 8-16 (bars 3-4), 4 s.
  await screen.drag(
    [await screen.beatX(8), await screen.laneY(0)],
    [await screen.beatX(16), await screen.laneY(0)],
  );
  await expect(page.locator('.selrect')).toHaveCount(1);
  file = await exportFrom(/^Export MP3 · the selection \(bars 3–4\)$/);
  expect(Math.abs(mp3Seconds(stack, file) - 4)).toBeLessThan(0.1);

  // Neither: the whole song, to the last clip end (8 s) plus a 2 s tail.
  await screen.focusSong();
  await page.keyboard.press('Escape');
  await expect(page.locator('.selrect')).toHaveCount(0);
  await stack.cmd('loop.set', { on: false });
  file = await exportFrom(/^Export MP3 · the whole song$/);
  expect(Math.abs(mp3Seconds(stack, file) - 10)).toBeLessThan(0.1);
});
