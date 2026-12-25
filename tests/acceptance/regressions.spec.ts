// Faults that were fixed, and one that was only suspected, each held on the real stack (window,
// core, engine binary). Every test says which production change would turn it red.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openWindow, test } from './fixture.ts';
import { sleep, until, type SseEvent, type Stack } from './stack.ts';
import { armGuitarAndRecord, BLOCK, clipOn, continuousSine, readJournal, SR } from './takes.ts';
import { frequency, mono, readWav, riseOnsets } from './wav.ts';

const guitarOf = async (stack: Stack) =>
  (await stack.song()).song.tracks.find((t) => t.name === 'GUITAR')!;

/** Loop wraps among the recording transport reports since `since` (the play line jumps back). */
function wraps(events: SseEvent[], since: number): number {
  const rolling = events
    .slice(since)
    .filter((e) => e.type === 'transport' && e.data.recording && !e.data.countIn);
  return rolling.filter((e, i) => i > 0 && e.data.beat < rolling[i - 1]!.data.beat - 1).length;
}

// Fails if Core.undoStep/redoStep (core/src/core.ts) lose their isRecording guard: the undo would
// run under the take (here it drops the rename), and a step that removes the recording track
// leaves the engine with no take to return.
test('undo and redo are refused while a take runs; the take still lands', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  await stack.cmd('song.rename', { name: 'Undo Guard' });
  await stack.cmd('marker.add', { beat: 12, name: 'GONE' });
  // Something to undo (the rename) and something to redo (the marker).
  await stack.cmd('undo');
  const rec = await armGuitarAndRecord(stack, screen, 4);
  const before = JSON.stringify((await stack.song()).song);

  await page.keyboard.press('Control+z');
  await expect(
    page.locator('.toast').filter({ hasText: 'Stop recording first, then undo' }),
  ).toBeVisible();
  const undo = await stack.cmdRaw('undo');
  expect([undo.status, undo.error]).toEqual([400, 'Stop recording first, then undo']);
  const redo = await stack.cmdRaw('redo');
  expect([redo.status, redo.error]).toEqual([400, 'Stop recording first, then redo']);
  expect(JSON.stringify((await stack.song()).song)).toBe(before);
  expect(stack.engineState()?.connected).toBe(true);

  // Still recording; stop: the take lands on GUITAR where F9 started it.
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 7, { since: rec.since });
  const stopAt = stack.mark();
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since: stopAt, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, rec.guitar.id), 'the take on GUITAR');
  const clip = clipOn(disk, rec.guitar.id)!;
  expect(clip.start).toBe(4);
  expect(clip.length).toBeGreaterThan(2.5);
  // Count-in 1 bar at 120 BPM: the file starts 4.5 beats (2.25 s) early (see the contract test).
  expect(Math.abs(clip.takes[0]!.offset - 2.25)).toBeLessThanOrEqual(BLOCK);
  expect(disk.name).toBe('Undo Guard');
  expect(disk.markers).toEqual([]);
  const history = await stack.cmd<{ undo: { label: string }[] }>('history');
  expect(history.undo.at(-1)?.label).toBe('Record take 1');
});

// Fails if repairWavHeader (core/src/audio/wav.ts) trusts a stale `data` size again: the engine
// rewrites the header now and then while recording, so the recovered take stops at the last
// rewrite (with that check switched off: a 6.0 s file, so a 3.75 s clip after the pre-roll).
test('an engine killed 8 s into a take: the take comes back whole', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const rec = await armGuitarAndRecord(stack, screen, 4);
  // 17 beats at 120 BPM = 8.5 s of take after the count-in.
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 21, {
    since: rec.since,
    timeoutMs: 20_000,
  });
  const lost = stack.mark();
  await stack.killEngine();
  await stack.waitEvent('engine', (e) => e.connected === false, { since: lost });
  // Whether the header was stale at the kill (what repairWavHeader mends) is the engine's business:
  // noted, not asserted.
  const raw = readWav(rec.file);
  const frameBytes = raw.channels * (raw.bits / 8);
  const claimed = raw.headerDataBytes / frameBytes / SR;
  const onDisk = raw.bytesOnDisk / frameBytes / SR;
  test.info().annotations.push({
    type: 'header at the kill',
    description: `${claimed.toFixed(2)} s claimed, ${onDisk.toFixed(2)} s on disk`,
  });

  const back = stack.mark();
  await stack.startEngine();
  await stack.waitEvent('recorded', () => true, { since: back, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, rec.guitar.id), 'the recovered take');
  const clip = clipOn(disk, rec.guitar.id)!;
  const take = clip.takes[0]!;
  const seconds = (clip.length * 60) / disk.tempo;
  expect(seconds).toBeGreaterThanOrEqual(7.5);
  const wav = readWav(rec.file);
  expect(wav.headerDataBytes).toBe(wav.frames * wav.channels * (wav.bits / 8));
  const end = take.offset + seconds;
  expect(Math.abs(end - wav.frames / SR)).toBeLessThan(0.05);
  continuousSine(mono(wav), take.offset + 0.02, end - 0.05);
});

// Pinned, because it was once doubted: the core splits a crashed loop take into passes the way a
// stopped one is split. Fails if recoverFromDisk (core/src/recorder.ts) drops the journal's loop:
// the recovery would land one long take instead of one take per pass.
test('an engine killed mid-pass: every finished loop pass is a take', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  // 4 beats at 60 BPM: a 4 s loop (the engine refuses loops under 2 s).
  await stack.cmd('song.setTempo', { bpm: 60 });
  await stack.cmd('loop.set', { on: true, start: 8, end: 12 });
  const guitar = await guitarOf(stack);
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  const hz = [440, 660, 880, 550];
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: hz[0], amp: 0.5 });
  const since = stack.mark();
  // No `from`: with the loop on, recording starts at the loop start.
  await stack.cmd('transport.record');
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  const { songDir } = await stack.song();
  const journal = readJournal(songDir);
  expect(journal.start).toBe(8);
  expect(journal.loop).toEqual({ start: 8, end: 12 });
  // A new pitch per pass, switched as the play line wraps, so each take is recognisable.
  for (let pass = 1; pass <= 3; pass++) {
    await until(() => wraps(stack.events, since) >= pass, `loop wrap ${pass}`, 8000);
    await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: hz[pass], amp: 0.5 });
  }
  await sleep(2000);
  const lost = stack.mark();
  await stack.killEngine();
  await stack.waitEvent('engine', (e) => e.connected === false, { since: lost });

  const back = stack.mark();
  await stack.startEngine();
  await stack.waitEvent('recorded', () => true, { since: back, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, guitar.id), 'the recovered passes');
  const clip = clipOn(disk, guitar.id)!;
  expect([clip.start, clip.length]).toEqual([8, 4]);
  expect(clip.takes.length).toBeGreaterThanOrEqual(3);
  const wav = mono(readWav(join(songDir, clip.takes[0]!.file)));
  const first = journal.start - journal.fileStart;
  for (let k = 0; k < 3; k++) {
    const take = clip.takes[k]!;
    expect(take.file).toBe(clip.takes[0]!.file);
    expect(take.offset).toBeCloseTo(first + 4 * k, 3);
    // The switch lands a little after the wrap: judge the pitch from 0.4 s in.
    const pitch = frequency(wav, SR, (take.offset + 0.4) * SR, (take.offset + 3.9) * SR);
    expect(Math.abs(pitch - hz[k]!), `pass ${k + 1} pitch`).toBeLessThan(1);
    continuousSine(wav, take.offset + 0.02, take.offset + 3.98);
  }
  expect(clip.activeTake).toBe(2);
});

// Fails if the window's watchCore (app/main.cjs) ignores a token change on the same port, if the
// core reused its old token (core/src/main.ts newToken), or if kb's connectCore
// (core/src/client/core-client.ts) stopped checking that core.json's pid holds the port.
test('a core restarted on its port: both windows follow the new token', async ({ stack }) => {
  await stack.cmd('song.rename', { name: 'Restart Song' });
  const screen = await openWindow(stack);
  const page = screen.page;
  await stack.diskSong((s) => s.name === 'Restart Song', 'the rename');
  await screen.focusSong();
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent).toBeVisible();
  const popped = stack.app!.waitForEvent('window');
  await agent.getByRole('button', { name: 'Pop out into its own window' }).click();
  const win = await popped;
  await win.waitForLoadState('domcontentloaded');
  await expect(win.getByRole('dialog', { name: 'Agent' })).toBeVisible();
  // A reload drops this mark: it tells a page that reloaded from one that did not.
  const marked = (p: Page) =>
    p.evaluate(() => (window as { kbMark?: boolean }).kbMark === true).catch(() => true);
  for (const p of [page, win])
    await p.evaluate(() => ((window as { kbMark?: boolean }).kbMark = true));
  const port = stack.port;
  const oldToken = stack.token;

  await stack.killCore();
  expect(existsSync(join(stack.configDir, 'core.json'))).toBe(true);
  // kb must not send the token to whatever now listens on that port.
  const kb = stack.kb('status');
  expect(kb.status).toBe(1);
  expect(kb.stderr).toContain('does not hold port');

  await stack.startCore({ port });
  const upAt = Date.now();
  expect(stack.port).toBe(port);
  expect(stack.token).not.toBe(oldToken);
  expect(readFileSync(join(stack.configDir, 'token'), 'utf8').trim()).toBe(stack.token);
  for (const p of [page, win]) {
    await expect.poll(() => marked(p), { timeout: 8000 }).toBe(false);
  }
  const followedMs = Date.now() - upAt;
  test.info().annotations.push({ type: 'windows reloaded after', description: `${followedMs} ms` });
  expect(followedMs).toBeLessThan(6000);
  for (const p of [page, win]) {
    await expect
      .poll(() => p.evaluate(() => (window as any).kbShell.getToken()).catch(() => ''))
      .toBe(stack.token);
  }
  await page.waitForSelector('.arr');
  await expect(page.locator('.songname')).toContainText(/restart song/i);
  await stack.waitEngine(true);
  await expect(page.locator('.status')).toContainText('AUDIO · VIRTUAL');

  // The reloaded agent window talks to the new core, and its turn still edits the song.
  const panel = win.getByRole('dialog', { name: 'Agent' });
  await expect(panel).toBeVisible();
  await panel
    .getByRole('textbox', { name: 'Tell the agent' })
    .fill('mark the verse and the chorus');
  await panel.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
  await expect(panel.locator('.ai').last()).toContainText('Added VERSE at bar 3', {
    timeout: 30_000,
  });
  const edited = await stack.diskSong((s) => s.markers.length === 2, 'the agent markers');
  expect(edited.markers.map((m) => [m.beat, m.name])).toEqual([
    [8, 'VERSE'],
    [16, 'CHORUS'],
  ]);

  // POP OUT from the reloaded main window opens a new, working agent window.
  await win.close();
  await page.bringToFront();
  if (!(await agent.isVisible())) {
    await screen.focusSong();
    await page.keyboard.press('Control+k');
  }
  await expect(agent).toBeVisible();
  const again = stack.app!.waitForEvent('window');
  await agent.getByRole('button', { name: 'Pop out into its own window' }).click();
  const win2 = await again;
  await win2.waitForLoadState('domcontentloaded');
  expect(new URL(win2.url()).hash).toBe('#view=agent');
  const panel2 = win2.getByRole('dialog', { name: 'Agent' });
  await expect(panel2).toBeVisible();
  await panel2.getByRole('textbox', { name: 'Tell the agent' }).fill('chat: still there?');
  await panel2.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
  await expect(panel2.locator('.ai').last()).toContainText('Nothing to change', {
    timeout: 30_000,
  });
});

// Fails if the loop.set guard (core/src/commands/song-defs.ts), the `exporting` checks in
// Core.play and Recorder.start (core/src/core.ts, core/src/recorder.ts) or the in12 refusal in
// checkInput (core/src/model/track-ops.ts) go away.
test('loop.set mid-take, play/record mid-export, in12: refused', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const guitar = await guitarOf(stack);

  // The engine records in12 as IN 1 alone, so v1 refuses it.
  const add = await stack.cmdRaw('track.add', { kind: 'audio', name: 'STEREO', input: 'in12' });
  expect(add.status).toBe(400);
  expect(add.error).toContain('The stereo input IN 1+2 is not available yet');
  const setIn = await stack.cmdRaw('track.setInput', { trackId: guitar.id, input: 'in12' });
  expect(setIn.status).toBe(400);
  const plain = await stack.song();
  expect(plain.song.tracks.map((t) => t.name)).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  expect(plain.song.session.tracks[guitar.id]!.input).toBe('in1');

  // The engine splits a loop take by the loop it has at stop.
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  const since = stack.mark();
  await stack.cmd('transport.record', { from: 0 });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  const loopBefore = (await stack.song()).song.session.loop;
  const loop = await stack.cmdRaw('loop.set', { on: true, start: 0, end: 8 });
  expect([loop.status, loop.error]).toEqual([400, 'Stop recording before changing the loop']);
  expect((await stack.song()).song.session.loop).toEqual(loopBefore);
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 2, { since });
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  await stack.diskSong((s) => !!clipOn(s, guitar.id), 'the take');
  await stack.cmd('loop.set', { on: false, start: 0, end: 8 });

  // The engine renders on its own transport; 4 minutes of song keep it busy a while.
  let rendering = true;
  const startedAt = Date.now();
  const exportsDir = join((await stack.song()).songDir, 'exports');
  const exported = stack.cmdRaw('export.mp3', { start: 0, end: 480 }).finally(() => {
    rendering = false;
  });
  // The engine's render file proves the core took the export (it counts it before rendering);
  // a fixed sleep could let play through if the export request were still on its way.
  await until(
    () => !rendering || stack.files(exportsDir).some((f) => f.startsWith('.render-')),
    'the export rendering',
    30_000,
  );
  const playing = stack.mark();
  const play = await stack.cmdRaw('transport.play', { from: 0 });
  const record = await stack.cmdRaw('transport.record', { from: 16 });
  expect(rendering, 'the export was still rendering').toBe(true);
  expect([play.status, play.error]).toEqual([400, 'Wait for the export to finish']);
  expect([record.status, record.error]).toEqual([400, 'Wait for the export to finish']);
  const done = await exported;
  expect(done.ok, done.error).toBe(true);
  test.info().annotations.push({
    type: 'export of 240 s took',
    description: `${Date.now() - startedAt} ms`,
  });
  const { songDir } = await stack.song();
  expect(stack.files(songDir)).not.toContain('.recording.json');
  expect(
    stack.events.slice(playing).some((e) => e.type === 'transport' && e.data.playing),
    'nothing played during the export',
  ).toBe(false);

  // Once it is done both work again.
  await stack.playFor(0, 0.5);
  const again = stack.mark();
  await stack.cmd('transport.record', { from: 16 });
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 17, {
    since: again,
    timeoutMs: 20_000,
  });
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since: again, timeoutMs: 30_000 });
  await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.clips.length ?? 0) === 2,
    'the second take',
  );
});

// Fails if clip.duplicate (core/src/commands/clip-defs.ts, duplicateClips in
// core/src/model/clip-ops.ts) ignores `count`, stacks the copies on each other, or records one
// undo step per copy.
test('clip repeat: clip.duplicate count 3 repeats a take end to end, one undo', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  const guitar = await guitarOf(stack);
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  // Silence first, then the sine: every copy starts with a clear rise to time it by.
  await stack.virtual('virtual.input', { channel: 1, kind: 'silence' });
  const since = stack.mark();
  await stack.cmd('transport.record', { from: 0 });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  await sleep(300);
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= 3, { since });
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  const recorded = await stack.diskSong((s) => !!clipOn(s, guitar.id), 'the take');
  const clip = clipOn(recorded, guitar.id)!;
  const L = clip.length;

  const { created } = await stack.cmd<{ created: string[] }>('clip.duplicate', {
    clipIds: [clip.id],
    count: 3,
  });
  expect(created).toHaveLength(3);
  const disk = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.clips.length ?? 0) === 4,
    'four clips on GUITAR',
  );
  const clips = [...disk.tracks.find((t) => t.id === guitar.id)!.clips].sort(
    (a, b) => a.start - b.start,
  );
  clips.forEach((c, k) => {
    expect(c.start).toBeCloseTo(k * L, 6);
    expect(c.length).toBeCloseTo(L, 6);
    if (c.kind !== 'audio') throw new Error('not audio');
    expect(c.takes.map((t) => [t.file, t.offset])).toEqual(
      clip.takes.map((t) => [t.file, t.offset]),
    );
  });
  expect(clips.slice(1).map((c) => c.id)).toEqual(created);
  const history = await stack.cmd<{ undo: { label: string }[] }>('history');
  expect(history.undo.at(-1)?.label).toBe('Repeat clips ×3');

  // Heard at once (no settle since ACC-A): four rises from silence to the sine, one clip apart.
  const spb = 60 / disk.tempo;
  const cap = await stack.capture('repeat', () => stack.playFor(0, 4 * L * spb + 0.5));
  const x = mono(cap);
  const rises = riseOnsets(x, SR);
  expect(rises).toHaveLength(4);
  for (let k = 1; k < 4; k++) {
    expect(Math.abs((rises[k]! - rises[k - 1]!) / SR - L * spb), `copy ${k}`).toBeLessThan(0.003);
    const pitch = frequency(x, SR, rises[k]! + 0.05 * SR, rises[k]! + 0.5 * SR);
    expect(Math.abs(pitch - 440)).toBeLessThan(1);
  }

  // One Ctrl+Z in the window takes all three copies back.
  await screen.focusSong();
  await page.keyboard.press('Control+z');
  const undone = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.clips.length ?? 0) === 1,
    'the repeat undone',
  );
  expect(undone.tracks.find((t) => t.id === guitar.id)!.clips[0]!.id).toBe(clip.id);
});
