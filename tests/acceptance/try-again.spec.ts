// F10 in the real program: a take that began badly goes, and the same place is recorded again.
import { join } from 'node:path';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { expect, openWindow, test, type Screen } from './fixture.ts';
import { sleep, type Stack } from './stack.ts';
import { clipOn, SR } from './takes.ts';
import { frequency, mono, readWav, rmsDb } from './wav.ts';

const sine = (stack: Stack, hz: number) =>
  stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz, amp: 0.5 });

/** GUITAR armed on screen, no click in what is measured; the clips on it as [start, end]. */
async function guitarArmed(stack: Stack, screen: Screen) {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const { id } = song.tracks.find((t) => t.name === 'GUITAR')!;
  await screen.page.getByRole('button', { name: 'Arm GUITAR for recording' }).click();
  await stack.diskSong((s) => s.session.tracks[id]?.armed === true, 'GUITAR armed');
  const spans = (s: Song) =>
    s.tracks.find((t) => t.id === id)!.clips.map((c) => [c.start, c.start + c.length]);
  return { id, spans };
}

/** The pitch in a take's file, past its count-in. */
async function pitchOf(stack: Stack, clip: AudioClip, take = clip.activeTake): Promise<number> {
  const { songDir } = await stack.song();
  const { file, offset } = clip.takes[take]!;
  const x = mono(readWav(join(songDir, file)));
  return frequency(x, SR, (offset + 0.3) * SR, (offset + 0.9) * SR);
}

const rolls = (beat: number) => (t: { recording: boolean; countIn: boolean; beat: number }) =>
  t.recording && !t.countIn && t.beat >= beat;

test('F10 while a take runs over the middle of a section: only the next try is in the song', async ({
  stack,
}) => {
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.placeTone(guitar.id, 0, 12, { hz: 440 });
  const screen = await openWindow(stack);
  const { page } = screen;
  const { id, spans } = await guitarArmed(stack, screen);

  await sine(stack, 660);
  await page.mouse.click(await screen.beatX(4), await screen.laneY(0));
  const since = stack.mark();
  await page.keyboard.press('F9');
  await stack.waitEvent('transport', rolls(5.5), { since });
  const again = stack.mark();
  await page.keyboard.press('F10');
  expect(await stack.waitEvent('recording', () => true, { since: again })).toMatchObject({
    takeNumber: 2,
  });
  // From the start again, with its count-in.
  await expect(page.locator('.t-rec')).toContainText('Count-in');
  await expect(page.locator('.notice')).toContainText('Take 1 thrown away');
  await sine(stack, 880);
  await stack.waitEvent('transport', rolls(8), { since: again });
  await page.keyboard.press('F9');
  const landed = await stack.diskSong((s) => spans(s).length === 3, 'the second try in the middle');

  const [before, middle, after] = [0, 1, 2].map((i) => clipOn(landed, id, i)!);
  expect(spans(landed).slice(0, 2)).toEqual([
    [0, 4],
    [4, expect.closeTo(8, 0)],
  ]);
  expect(before!.start + before!.length).toBe(middle!.start);
  expect(after!.start).toBe(middle!.start + middle!.length);
  expect(after!.start + after!.length).toBeCloseTo(12, 9);
  // What was there is the other choice; the first try is none.
  expect(middle!.takes).toHaveLength(2);
  expect(middle!.activeTake).toBe(1);
  expect(Math.abs((await pitchOf(stack, middle!)) - 880)).toBeLessThan(1);

  // What plays: the old section, the new try over its own beats, the old section again.
  const x = mono(await stack.capture('try-again', () => stack.playFor(0, 6)));
  const start = x.findIndex((v) => Math.abs(v) > 0.05);
  const at = (beat: number, hz: number) => {
    const from = start + ((beat * 60) / landed.tempo) * SR;
    expect(Math.abs(frequency(x, SR, from, from + 0.4 * SR) - hz), `beat ${beat}`).toBeLessThan(2);
    expect(Math.abs(rmsDb(x, from, from + 0.4 * SR) - -9.03), `beat ${beat}`).toBeLessThan(0.5);
  };
  at(1, 440);
  at(3, 440);
  at(5, 880);
  at(7, 880);
  at(9, 440);
  at(11, 440);

  // One Ctrl+Z takes the second try out, one more brings the first one back.
  await screen.focusSong();
  await page.keyboard.press('Control+z');
  const bare = await stack.diskSong((s) => spans(s).length === 1, 'the section as it was');
  expect(spans(bare)).toEqual([[0, 12]]);
  expect(clipOn(bare, id)!.takes).toHaveLength(1);
  await page.keyboard.press('Control+z');
  const first = await stack.diskSong((s) => spans(s).length === 3, 'the first try');
  expect(Math.abs((await pitchOf(stack, clipOn(first, id, 1)!)) - 660)).toBeLessThan(1);
  expect(stack.consoleLines).toEqual([]);
});

test('F10 after a take, and in the count-in: it is the same place, and the cursor is there', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const { page } = screen;
  const { id, spans } = await guitarArmed(stack, screen);
  const take = async (key: 'F9' | 'F10', until: number) => {
    const since = stack.mark();
    await page.keyboard.press(key);
    await stack.waitEvent('transport', rolls(until), { since });
    await page.keyboard.press('F9');
    await stack.waitEvent('recorded', () => true, { since });
    await expect(page.locator('.t-rec')).not.toHaveClass(/rolling/);
  };
  await sine(stack, 660);
  await page.mouse.click(await screen.beatX(4), await screen.laneY(0));
  await take('F9', 6);
  await stack.diskSong((s) => spans(s).length === 1, 'the first try');

  // The hand went elsewhere meanwhile.
  await page.mouse.click(await screen.beatX(20), await screen.laneY(0));
  await sine(stack, 880);
  const since = stack.mark();
  await page.keyboard.press('F10');
  await stack.waitEvent('transport', (t) => t.countIn, { since });
  // A false start in the count-in: it begins again, and nothing is said about a take of nothing.
  await take('F10', 7);
  const disk = await stack.diskSong(
    (s) => (clipOn(s, id)?.length ?? 0) > 2.5 && spans(s).length === 1,
    'the last try alone',
  );
  const clip = clipOn(disk, id)!;
  expect(clip.start).toBe(4);
  expect(clip.takes).toHaveLength(1);
  expect(Math.abs((await pitchOf(stack, clip)) - 880)).toBeLessThan(1);
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.locator('.t-pos b')).toHaveText('2.1.1');
  expect(stack.consoleLines).toEqual([]);
});

test('bars waited through in the loop: the old recording plays on until the first note', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const { id } = song.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.placeTone(id, 0, 24, { hz: 440 });
  await stack.cmd('loop.set', { on: true, start: 4, end: 24 });
  await stack.cmd('track.arm', { trackId: id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'silence' });
  const since = stack.mark();
  await stack.cmd('transport.record');
  // Two bars go by before the part comes.
  await stack.waitEvent('transport', rolls(12.2), { since, timeoutMs: 20_000 });
  await sine(stack, 880);
  await stack.waitEvent('transport', rolls(16), { since });
  await stack.cmd('transport.stop');
  const clips = (s: Song) => s.tracks.find((t) => t.id === id)!.clips as AudioClip[];
  const landed = await stack.diskSong((s) => clips(s).length === 3, 'the take in the section');

  const [before, take, after] = clips(landed);
  expect(before!.start).toBe(0);
  expect(before!.start + before!.length).toBe(take!.start);
  // On the sixteenth before the note, which came a moment after beat 12.2.
  expect(take!.start * 4).toBe(Math.round(take!.start * 4));
  expect(take!.start).toBeGreaterThanOrEqual(12);
  expect(take!.start).toBeLessThan(13);
  expect(take!.takes).toHaveLength(2);
  expect(after!.start + after!.length).toBeCloseTo(24, 9);

  // What plays: the old one, less than a sixteenth of nothing, the new one, the old one again.
  await stack.cmd('loop.set', { on: false });
  const x = mono(await stack.capture('waited', () => stack.playFor(0, 11)));
  const start = x.findIndex((v) => Math.abs(v) > 0.05);
  const second = (beat: number) => start + ((beat * 60) / landed.tempo) * SR;
  const hz = (beat: number) => frequency(x, SR, second(beat), second(beat) + 0.4 * SR);
  for (const beat of [1, 5, 8, take!.start - 1]) expect(Math.abs(hz(beat) - 440)).toBeLessThan(2);
  for (const beat of [13.5, 14.5]) expect(Math.abs(hz(beat) - 880)).toBeLessThan(2);
  expect(Math.abs(hz(18) - 440)).toBeLessThan(2);
  let silent = 0;
  let longest = 0;
  for (let i = second(0); i < second(20); i += SR / 100) {
    silent = rmsDb(x, i, i + SR / 100) < -40 ? silent + 1 : 0;
    longest = Math.max(longest, silent);
  }
  expect(longest).toBeLessThanOrEqual(15);
  // One step takes it out, and the old one is whole.
  await stack.cmd('undo');
  const bare = await stack.diskSong((s) => clips(s).length === 1, 'the section as it was');
  expect([clips(bare)[0]!.start, clips(bare)[0]!.length]).toEqual([0, 24]);
});

// The audio library wants to show a box when a take has no sound in it yet, and the engine used to
// wait for a click on it for ever. Many rounds: the stop must come within the first 10 ms.
test('stopped or started again the moment it began: the engine always answers', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await sine(stack, 660);
  for (let i = 0; i < 40; i++) {
    const since = stack.mark();
    await stack.cmd('transport.record', { from: 4 });
    await stack.waitEvent('transport', (t) => t.countIn, { since });
    await sleep([0, 2, 5, 8, 12][i % 5]!);
    if (i % 2 === 0) await stack.cmd('transport.retake');
    await stack.cmd('transport.stop');
  }
  // And the take after them is a whole one.
  const since = stack.mark();
  await stack.cmd('transport.record', { from: 4 });
  await stack.waitEvent('transport', rolls(6), { since });
  await stack.cmd('transport.stop');
  const { clipIds } = await stack.waitEvent('recorded', () => true, { since });
  expect(clipIds).toHaveLength(1);
  const clip = clipOn((await stack.song()).song, guitar.id)!;
  expect(clip).toMatchObject({ id: clipIds[0], start: 4 });
  expect(Math.abs((await pitchOf(stack, clip)) - 660)).toBeLessThan(1);
});
