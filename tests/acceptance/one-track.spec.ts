// track.consolidate on the real engine: several tracks become one, and the song sounds as before.
// The proof is a subtraction: the song exported before and after it, sample by sample. The sounds
// are noise: one sample too early or too late, and the difference is as loud as they are.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioClip, Track } from '../../core/src/model/types.ts';
import { expect, openWindow, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { differenceDb, floatWav, peakDb, readWav, type Wav } from './wav.ts';

type Made = { trackId: string; how: 'clips' | 'recording'; reverbInside: boolean };

/** Beats to export: 25 s after the last clip, more than the longest delay in here rings. */
const END = 70;
/** What may differ: the tail of a clip ends where it is under -90 dB, and the master adds to it. */
const SAME_DB = -84;

/** Noise that is the same in every run. */
function noise(seconds: number, rate: number, amp: number, seed: number): Float32Array {
  let state = seed;
  return Float32Array.from({ length: Math.round(seconds * rate) }, () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return amp * ((state >>> 8) / 2 ** 23 - 1);
  });
}

/** Four tracks and two recordings, at a tempo at which no beat falls on a whole sample. */
async function prepare(stack: Stack) {
  await stack.cmd('song.setTempo', { bpm: 97 });
  await stack.cmd('click.set', { on: false });
  const { song, songDir } = await stack.song();
  const [guitar, vocals, drums] = ['GUITAR', 'VOCALS', 'DRUMS'].map(
    (name) => song.tracks.find((t) => t.name === name)!.id,
  );
  const second = await stack.cmd('track.add', { kind: 'audio', name: 'GUITAR 2', index: 1 });
  await mkdir(join(songDir, 'audio'), { recursive: true });
  const write = (name: string, wav: Buffer) => writeFile(join(songDir, 'audio', name), wav);
  await write('mono.wav', floatWav(noise(8, 48000, 0.2, 7), 48000));
  await write('stereo.wav', floatWav([noise(8, 44100, 0.2, 21), noise(8, 44100, 0.15, 35)], 44100));
  const { clipId } = await stack.cmd('drums.addClip', { trackId: drums, start: 0, length: 32 });
  await stack.cmd('drums.addNotes', {
    clipId,
    notes: [0, 5, 9.5, 14, 22, 27.25].flatMap((beat) => [
      { beat, drum: 'kick', velocity: 110 },
      { beat: beat + 1, drum: 'snare', velocity: 90 },
    ]),
  });
  await stack.cmd('track.setVolume', { trackId: drums, db: -9 });
  await stack.cmd('track.setSend', { trackId: drums, db: -12 });
  return { guitar: guitar!, guitar2: second.trackId as string, vocals: vocals!, drums: drums! };
}

/** A stretch of a recording on a track; `offset`: seconds into the recording. */
async function place(
  stack: Stack,
  trackId: string,
  file: 'mono' | 'stereo' | 'long',
  [at, length]: [number, number],
  {
    offset = 0,
    ...more
  }: { offset?: number; gain?: number; fadeIn?: number; fadeOut?: number } = {},
): Promise<void> {
  const takes = [{ id: 'x', file: `audio/${file}.wav`, offset }];
  const clip = { kind: 'audio', name: file, start: 0, length, gain: 0, fadeIn: 0, fadeOut: 0 };
  await stack.cmd('clip.paste', {
    clips: [{ ...clip, ...more, takes, activeTake: 0 }],
    trackId,
    at,
  });
}

/** An effect with these settings on a track, on `master` or on `reverb`. */
async function effect(stack: Stack, target: string, type: string, params: Record<string, number>) {
  const { effectId } = await stack.cmd('effect.add', { target, type });
  await stack.cmd('effect.set', { target, effectId, params });
}

const mix = async (stack: Stack): Promise<Wav> =>
  readWav((await stack.cmd<{ file: string }>('export.wav', { start: 0, end: END })).file);

const tracksOf = async (stack: Stack): Promise<Track[]> => (await stack.song()).song.tracks;

/** Loud enough to compare, and nothing of it cut off at full scale. */
function heard(wav: Wav) {
  for (const side of wav.data) {
    expect(peakDb(side)).toBeGreaterThan(-25);
    expect(peakDb(side)).toBeLessThan(-0.5);
  }
}

/** Makes one track, checks that the song sounds the same, and that undo brings all of it back. */
async function makeOne(stack: Stack, trackIds: string[]): Promise<{ made: Made; track: Track }> {
  const was = await tracksOf(stack);
  const before = await mix(stack);
  heard(before);
  const made = await stack.cmd<Made>('track.consolidate', { trackIds });
  const now = await tracksOf(stack);
  expect(now).toHaveLength(was.length - trackIds.length + 1);
  const after = await mix(stack);
  const left = differenceDb(before.data, after.data);
  console.log(`[one track] ${made.how}: what is left of the song without itself: ${left} dB`);
  expect(left).toBeLessThan(SAME_DB);
  await stack.cmd('undo');
  expect(await tracksOf(stack)).toEqual(was);
  expect(differenceDb(before.data, (await mix(stack)).data)).toBeLessThan(-120);
  return { made, track: now.find((t) => t.id === made.trackId)! };
}

test('tracks with sounds of their own become one recording; the reverb stays on the track', async ({
  stack,
}) => {
  const { guitar, guitar2, vocals } = await prepare(stack);
  await place(stack, guitar, 'mono', [1.37, 5.2], { offset: 0.31, gain: -2, fadeIn: 0.05 });
  await place(stack, guitar, 'mono', [26.5, 3.3], { offset: 1.7, fadeOut: 0.1 });
  await place(stack, guitar2, 'stereo', [2.613, 6.9], { offset: 0.123 });
  await place(stack, vocals, 'mono', [3, 4], { offset: 2.5 });
  for (const [trackId, db, pan] of [
    [guitar, -4, -0.6],
    [guitar2, -7.5, 0.8],
    [vocals, -3, 0.15],
  ] as const) {
    await stack.cmd('track.setVolume', { trackId, db });
    await stack.cmd('track.setPan', { trackId, pan });
    await stack.cmd('track.setSend', { trackId, db: -8 });
  }
  await effect(stack, guitar, 'eq', { mid1Freq: 800, mid1Gain: 5 });
  // It rings for 21 s: into the second stretch, and long after that one.
  await effect(stack, guitar, 'delay', { time: 400, feedback: 80, mix: 40 });
  await effect(stack, vocals, 'compressor', { threshold: -30 });
  // The bus gets the same sound as before, whatever is on it.
  await effect(stack, 'reverb', 'compressor', { threshold: -40 });

  const { made, track } = await makeOne(stack, [guitar, guitar2, vocals]);
  expect(made).toMatchObject({ how: 'recording', reverbInside: false });
  expect(track).toMatchObject({ kind: 'audio', volume: 0, pan: 0, reverbSend: -8, effects: [] });
  const [first, second] = track.clips as AudioClip[];
  expect(track.clips).toHaveLength(2);
  expect(first!.start).toBeCloseTo(1.37, 6);
  // The delay is still heard where the second stretch begins.
  expect(first!.start + first!.length).toBeCloseTo(26.5, 6);
  expect(second!.start).toBeCloseTo(26.5, 6);
  expect(second!.length).toBeGreaterThan(20);
  expect(second!.takes[0]!.file).toBe(first!.takes[0]!.file);
});

test('with different sends the reverb is in the recording; a loud sum is not cut off', async ({
  stack,
}) => {
  const { guitar, guitar2, vocals, drums } = await prepare(stack);
  await place(stack, guitar, 'mono', [1.37, 5.2], { offset: 0.31, gain: 11 });
  await place(stack, guitar2, 'stereo', [2.613, 6.9], { offset: 0.123, gain: 11 });
  await place(stack, vocals, 'mono', [30.4, 4], { offset: 2.5 });
  await effect(stack, vocals, 'delay', { time: 150, feedback: 20, mix: 30 });
  await stack.cmd('track.setVolume', { trackId: guitar, db: 6 });
  await stack.cmd('track.setVolume', { trackId: guitar2, db: 4 });
  await stack.cmd('track.setPan', { trackId: guitar2, pan: -1 });
  await stack.cmd('track.setSend', { trackId: guitar, db: -8 });
  await stack.cmd('track.setSend', { trackId: guitar2, db: -20 });
  await effect(stack, 'reverb', 'delay', { time: 90, feedback: 30, mix: 50 });
  await stack.cmd('bus.setVolume', { bus: 'reverb', db: -3 });
  // Over full scale before the master, under it after.
  await stack.cmd('bus.setVolume', { bus: 'master', db: -18 });

  const { made, track } = await makeOne(stack, [vocals, guitar2, guitar]);
  expect(made).toMatchObject({ how: 'recording', reverbInside: true });
  expect(track).toMatchObject({ volume: 0, pan: 0, reverbSend: -60, effects: [] });
  const [first, second] = track.clips as AudioClip[];
  expect(track.clips).toHaveLength(2);
  // The reverb rings out before the second stretch, and the clip ends there.
  expect(first!.start + first!.length).toBeLessThan(30);
  expect(second!.start).toBeCloseTo(30.4, 6);
  const { songDir } = await stack.song();
  const file = readWav(join(songDir, first!.takes[0]!.file));
  expect([file.bits, file.float, file.channels, file.sampleRate]).toEqual([32, true, 2, 48000]);
  expect(Math.max(...file.data.map((side) => peakDb(side)))).toBeGreaterThan(3);
  expect((await tracksOf(stack)).some((t) => t.id === drums)).toBe(true);
});

test('tracks with the same sound become one without a recording', async ({ stack }) => {
  const { guitar, guitar2 } = await prepare(stack);
  await place(stack, guitar, 'mono', [1.37, 5.2], { offset: 0.31, gain: -2, fadeOut: 0.2 });
  await place(stack, guitar2, 'stereo', [6.57, 6.9], { offset: 0.123 });
  await place(stack, guitar, 'mono', [18.01, 3], { offset: 3 });
  for (const trackId of [guitar, guitar2]) {
    await stack.cmd('track.setVolume', { trackId, db: -4 });
    await stack.cmd('track.setPan', { trackId, pan: 0.3 });
    await stack.cmd('track.setSend', { trackId, db: -10 });
    await effect(stack, trackId, 'eq', { mid1Freq: 800, mid1Gain: 5 });
    await effect(stack, trackId, 'delay', { time: 230, feedback: 40, mix: 40 });
  }
  const { made, track } = await makeOne(stack, [guitar, guitar2]);
  expect(made).toMatchObject({ trackId: guitar, how: 'clips', reverbInside: false });
  expect(track.clips.map((c) => (c as AudioClip).takes[0]!.file)).toEqual([
    'audio/mono.wav',
    'audio/stereo.wav',
    'audio/mono.wav',
  ]);
});

test('behind a compressor clips do not go on one track: they would press on each other', async ({
  stack,
}) => {
  const { guitar, guitar2, drums } = await prepare(stack);
  await place(stack, guitar, 'mono', [2, 4], { gain: 6 });
  await place(stack, guitar2, 'stereo', [6, 4], { gain: -14 });
  // Their limiters are the only look-ahead of the song: with them gone, nothing is held back for
  // it any more, and the drums still start with the guitars. No reverb here: a reverb goes to sleep
  // under -78 dB a whole block at a time, and against the blocks the song is 72 samples earlier.
  const { song } = await stack.song();
  await stack.cmd('effect.remove', { target: 'master', effectId: song.master.effects[0]!.id });
  await stack.cmd('track.setSend', { trackId: drums, db: -60 });
  for (const trackId of [guitar, guitar2]) {
    await effect(stack, trackId, 'compressor', { threshold: -40, release: 900 });
    await effect(stack, trackId, 'limiter', { ceiling: -18 });
  }
  const { made } = await makeOne(stack, [guitar, guitar2]);
  expect(made.how).toBe('recording');
});

test('what cannot sound the same is refused with the reason, and the song stays', async ({
  stack,
}) => {
  const { guitar, guitar2 } = await prepare(stack);
  await place(stack, guitar, 'mono', [1, 4]);
  await place(stack, guitar2, 'stereo', [2, 4]);
  await stack.cmd('track.setSend', { trackId: guitar, db: -8 });
  await effect(stack, 'reverb', 'compressor', { threshold: -40 });
  const was = await stack.song();
  const files = stack.files(join(was.songDir, 'audio'));
  const refused = async (why: RegExp) => {
    const { songDir, song } = await stack.song();
    const reply = await stack.cmdRaw('track.consolidate', { trackIds: [guitar, guitar2] });
    expect(reply).toMatchObject({ ok: false, status: 400 });
    expect(reply.error).toMatch(why);
    expect((await stack.song()).song).toEqual(song);
    expect(stack.files(join(songDir, 'audio'))).toEqual(files);
  };
  await refused(/COMPRESSOR on REVERB/);
  await stack.cmd('track.setSend', { trackId: guitar, db: -60 });
  await stack.cmd('track.mute', { trackId: guitar2, on: true });
  await refused(/GUITAR 2 is muted/);
  await stack.cmd('track.mute', { trackId: guitar2, on: false });
  await stack.cmd('track.solo', { trackId: guitar2, on: true });
  await refused(/solo/i);
});

test('in the window: two tracks go into a group, and the group becomes one track', async ({
  stack,
}) => {
  const { guitar, guitar2 } = await prepare(stack);
  const { songDir } = await stack.song();
  // Long enough to see the window while the engine is at work.
  const long = floatWav(noise(90, 48000, 0.2, 5), 48000);
  await writeFile(join(songDir, 'audio', 'long.wav'), long);
  await place(stack, guitar, 'long', [1.37, 140]);
  await place(stack, guitar2, 'stereo', [2.613, 6.9]);
  await stack.cmd('track.setPan', { trackId: guitar2, pan: 0.8 });
  const { page } = await openWindow(stack);
  const name = (id: string) => page.locator(`[data-track-name="${id}"]`);
  const toast = (text: string) => page.locator('.toast', { hasText: text });
  const names = async () => (await tracksOf(stack)).map((track) => track.name);

  await name(guitar).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'GROUP TRACKS…' }).click();
  // Both names begin with the same word, so both are checked.
  await page.getByRole('button', { name: 'Group 2 tracks' }).click();
  const group = page.getByRole('group', { name: 'Group GUITAR', exact: true });
  await expect(group).toBeVisible();
  const before = await mix(stack);

  await name((await stack.song()).song.groups[0]!.id).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^MAKE ONE TRACK/ }).click();
  const question = page.getByRole('alertdialog', { name: 'MAKE ONE TRACK OF GUITAR?' });
  await expect(question).toContainText('2 tracks become one recording that sounds the same.');
  await question.getByRole('button', { name: 'MAKE ONE TRACK' }).click();
  await expect(page.locator('.jobbadge', { hasText: 'JOINING…' })).toHaveCount(2);
  await page.keyboard.press('Space');
  await expect(toast('Wait until the one track is made')).toBeVisible();
  await expect(toast('2 tracks of GUITAR are one now')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.jobbadge')).toHaveCount(0);
  await expect(group).toHaveCount(0);
  expect(await names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  expect(differenceDb(before.data, (await mix(stack)).data)).toBeLessThan(SAME_DB);

  await page.keyboard.press('Control+z');
  await expect(group).toBeVisible();
  expect(await names()).toEqual(['GUITAR', 'GUITAR 2', 'VOCALS', 'DRUMS']);
});
