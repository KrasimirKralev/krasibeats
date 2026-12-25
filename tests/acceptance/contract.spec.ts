// Contract: the real core against the real engine binary (virtual driver), no window.
// Tolerances: a recorded 440 Hz sine reads 440 ± 1 Hz and its peak -6.02 ± 0.5 dB (amp 0.5);
// the play line moves at the tempo ± 15 % over a second of wall-clock time.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { BLOCK, readJournal } from './takes.ts';
import { firstSound, frequency, mono, peakDb, readWav, riseOnsets, rmsDb } from './wav.ts';

test.describe('contract: core ↔ real engine', () => {
  test('contract: hello and status report the virtual engine, connected', async ({ stack }) => {
    const hello = await stack.waitEvent('hello');
    expect(hello.engine).toMatchObject({ connected: true, driver: 'virtual', sampleRate: 48000 });
    const status = stack.kbStatus();
    expect(status.engine).toMatchObject({ connected: true, driver: 'virtual', deviceOk: true });
    expect(status.song?.name ?? status.song).toBeTruthy();
  });

  test('contract: the engine mirrors the song after commands', async ({ stack }) => {
    await stack.cmd('click.set', { on: false });
    const { trackId } = await stack.cmd<{ trackId: string }>('track.add', {
      kind: 'audio',
      name: 'MIRROR',
    });
    // The engine reports meters per track id it has built: the new track shows up there.
    const since = stack.mark();
    await stack.waitEvent('meters', (m) => trackId in m.tracks, { since });
    // What it plays follows the song: a pasted clip sounds, its track muted it does not, moved
    // 2 beats later it starts 1 s later (± 3 ms) relative to a fixed burst on another track.
    const { song } = await stack.song();
    const vocals = song.tracks.find((t) => t.name === 'VOCALS')!;
    await stack.placeTone(vocals.id, 0, 1, { hz: 1000, burstMs: 20, name: 'ref' });
    const clipId = await stack.placeTone(trackId, 2, 2, { hz: 440 });
    const played = async (name: string) =>
      mono(await stack.capture(name, () => stack.playFor(0, 2.6)));
    const startOf440 = (x: Float32Array) => {
      const hits = riseOnsets(x, 48000, { thresholdDb: -30 });
      return hits.length >= 2 ? (hits[1]! - hits[0]!) / 48000 : -1;
    };
    const first = await played('mirror-1');
    expect(Math.abs(startOf440(first) - 1)).toBeLessThan(0.003);
    expect(
      Math.abs(
        frequency(
          first,
          48000,
          (1.05 + firstSound(first) / 48000) * 48000,
          (1.9 + firstSound(first) / 48000) * 48000,
        ) - 440,
      ),
    ).toBeLessThan(1);
    await stack.cmd('track.mute', { trackId, on: true });
    const muted = await played('mirror-2');
    const t0 = firstSound(muted) / 48000;
    expect(rmsDb(muted, (t0 + 1.05) * 48000, (t0 + 1.9) * 48000)).toBeLessThan(-80);
    await stack.cmd('track.mute', { trackId, on: false });
    await stack.cmd('clip.move', { clipIds: [clipId], delta: 2 });
    const moved = await played('mirror-3');
    // One block (0.0053 s) too much was a click before the first burst: the last sample of the
    // playback before, faded out when the move put the clip under the play line (StaleSampleTests).
    expect(Math.abs(startOf440(moved) - 2)).toBeLessThan(0.003);

    await stack.cmd('track.remove', { trackId });
    await stack.waitEvent('meters', (m) => !(trackId in m.tracks), { since: stack.mark() });
  });

  // ACC-A: song.set maps every clip file before it replies. Red on engines that do not:
  // song.set replied before a new clip's audio could be read, so a play started at
  // once lost its first ~514 frames (2 blocks): the 960-frame burst came out 446 frames long.
  test('contract: a clip played as soon as it is added sounds from its start', async ({
    stack,
  }) => {
    await stack.cmd('click.set', { on: false });
    const { song } = await stack.song();
    const vocals = song.tracks.find((t) => t.name === 'VOCALS')!;
    await stack.placeTone(vocals.id, 0, 1, { hz: 1000, burstMs: 20, name: 'ref' });
    const x = mono(await stack.capture('first-block', () => stack.playFor(0, 0.4)));
    const first = firstSound(x, -80);
    let last = first;
    for (let i = first; i < x.length; i++) if (Math.abs(x[i]!) > 1e-4) last = i;
    expect(last - first + 1).toBeGreaterThanOrEqual(958);
  });

  test('contract: the play position advances at the tempo and stops', async ({ stack }) => {
    await stack.cmd('click.set', { on: false });
    const since = stack.mark();
    await stack.cmd('transport.play', { from: 4 });
    const first = await stack.waitEvent('transport', (t) => t.playing && t.beat >= 4, { since });
    expect(first.beat).toBeLessThan(4.5);
    await new Promise((r) => setTimeout(r, 1500));
    // The rate between two engine reports, so the request's own latency does not count.
    const rolling = stack.events
      .slice(since)
      .filter((e) => e.type === 'transport' && e.data.playing);
    const a = rolling[0]!;
    const b = rolling.at(-1)!;
    expect(b.at - a.at).toBeGreaterThan(1000);
    const beatsPerSecond = (b.data.beat - a.data.beat) / ((b.at - a.at) / 1000);
    expect(beatsPerSecond).toBeGreaterThan(2 * 0.85);
    expect(beatsPerSecond).toBeLessThan(2 * 1.15);
    expect(rolling.every((e, i) => i === 0 || e.data.beat >= rolling[i - 1]!.data.beat)).toBe(true);
    const stopAt = stack.mark();
    await stack.cmd('transport.stop');
    await stack.waitEvent('transport', (t) => !t.playing, { since: stopAt });
  });

  test('contract: a recorded virtual sine lands as a take WAV holding that sine', async ({
    stack,
  }) => {
    // The song's own count-in (1 bar): the file starts 4.5 beats (2.25 s) early and the offset
    // hides that. Note C (fixed with ACC-B): the engine punches in again at the
    // pre-roll, so the file starts there to within one audio block, as the journal says.
    // Red on an engine that starts the file late under load (seen: up to 27 ms).
    const { take, journal } = await recordSine(stack, 1);
    const nominal = ((journal.start - journal.fileStart) * 60) / journal.tempo;
    expect(nominal).toBe(2.25);
    expect(Math.abs(take.offset - nominal), 'file start vs the journal').toBeLessThanOrEqual(BLOCK);
  });

  // ACC-B (fixed: record.start rebuilds the playback context, so Tracktion's queued
  // record-status update cannot cut the take): with countInBars 0 and the machine busy, the take
  // used to hold only its first 15-120 ms. Red without that fix under load 11-17.
  test('contract: a take recorded without a count-in is whole', async ({ stack }) => {
    const { take } = await recordSine(stack, 0);
    expect(take.offset).toBe(0);
  });

  test('contract: unplug makes deviceOk false, replug makes it true', async ({ stack }) => {
    const since = stack.mark();
    await stack.virtual('virtual.unplug');
    await stack.waitEvent('engine', (e) => e.connected && e.deviceOk === false, { since });
    expect(stack.kbStatus().engine).toMatchObject({ connected: true, deviceOk: false });
    const back = stack.mark();
    await stack.virtual('virtual.replug');
    await stack.waitEvent('engine', (e) => e.connected && e.deviceOk === true, { since: back });
    expect(stack.kbStatus().engine).toMatchObject({ connected: true, deviceOk: true });
  });
});

/** Arms GUITAR, records a 440 Hz sine on IN 1 for 4 beats after the count-in, checks the take. */
async function recordSine(stack: Stack, bars: number) {
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.cmd('countIn.set', { bars });
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  const since = stack.mark();
  await stack.cmd('transport.record', { from: 0 });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn && t.beat > 4, {
    since,
    timeoutMs: 20_000,
  });
  const journal = readJournal((await stack.song()).songDir);
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since });
  const after = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === guitar.id)?.clips.length ?? 0) === 1,
    'one clip on GUITAR',
  );
  const clip = after.tracks.find((t) => t.id === guitar.id)!.clips[0]!;
  expect(clip.kind).toBe('audio');
  if (clip.kind !== 'audio') throw new Error('not an audio clip');
  expect(clip.start).toBe(0);
  expect(clip.takes).toHaveLength(1);
  const take = clip.takes[0]!;
  expect(take.file).toMatch(/^audio\/[^/]+\.wav$/);
  const path = join((await stack.song()).songDir, take.file);
  expect(existsSync(path)).toBe(true);
  const wav = readWav(path);
  expect(wav).toMatchObject({ sampleRate: 48000, bits: 32, float: true });
  const x = mono(wav);
  const from = Math.round((take.offset + 0.05) * 48000);
  const to = Math.round((take.offset + (clip.length * 60) / song.tempo - 0.05) * 48000);
  // 4 beats at 120 bpm were recorded after the count-in.
  expect(to - from).toBeGreaterThan(1.8 * 48000);
  expect(Math.abs(frequency(x, 48000, from, to) - 440)).toBeLessThan(1);
  expect(Math.abs(peakDb(x, from, to) - -6.02)).toBeLessThan(0.5);
  // A pure sine: RMS 3 dB under its peak, so no dropouts or clicks inside the take.
  expect(Math.abs(rmsDb(x, from, to) - (peakDb(x, from, to) - 3.01))).toBeLessThan(0.3);
  test.info().annotations.push({
    type: 'take',
    description: `offset ${take.offset.toFixed(5)} s, file ${(x.length / 48000).toFixed(3)} s`,
  });
  return { clip, take, journal };
}
