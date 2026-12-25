// Where a take's audio sits against what played at the same moment, with no cable (the virtual
// driver's round trip is 0). GUITAR records IN 1 with its monitor on, so the input reaches the
// outputs too: the capture shows when the input's onset played against a marker burst at a known
// beat, and the take file shows where the take put it. The cable test (cable.spec.ts) is the
// physical one; this one pins the zero-round-trip case, where a count-in take once sat 2 blocks
// early (the clamp, and the re-punch's dropped first block).
// The master limiter is taken out first: its 1.5 ms look-ahead (72 frames) is made up for clips
// but cannot be for live input, so the monitored input would play 72 frames behind the marker
// (−71 here, which is right; the engine self-tests pin the take itself with a limiter).
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './fixture.ts';
import { sleep, type Stack } from './stack.ts';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { continuousSine, SR } from './takes.ts';
import { frequency, mono, readWav, riseOnsets } from './wav.ts';

/**
 * Records GUITAR from `from` with `bars` of count-in: IN 1 silent, then a 440 Hz sine from ~300 ms
 * into the take. A 20 ms 1 kHz burst on VOCALS a quarter beat after `from` is the marker. Returns
 * the take's length and the onset's error: (song time of the onset by the take) − (by the
 * capture), in frames.
 */
async function alignedTake(stack: Stack, bars: 0 | 1, from = 8) {
  await stack.cmd('click.set', { on: false });
  await stack.cmd('countIn.set', { bars });
  const { song, songDir } = await stack.song();
  const spb = 60 / song.tempo;
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  const vocals = song.tracks.find((t) => t.name === 'VOCALS')!;
  for (const fx of song.master.effects.filter((e) => e.type === 'limiter')) {
    await stack.cmd('effect.remove', { target: 'master', effectId: fx.id });
  }
  const marker = from + 0.25;
  await stack.placeTone(vocals.id, marker, 1, { hz: 1000, burstMs: 20, name: 'marker' });
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.cmd('track.monitor', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'silence' });
  const load = loadavg()[0]!;
  const since = stack.mark();
  const cap = mono(
    await stack.capture(`align-${bars}-${from}`, async () => {
      await stack.cmd('transport.record', { from });
      await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
        since,
        timeoutMs: 20_000,
      });
      await sleep(300);
      await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
      await stack.waitEvent('transport', (t) => t.recording && t.beat >= from + 4, { since });
      await stack.cmd('transport.stop');
      await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
    }),
  );
  const at = (s: Song) =>
    s.tracks.find((t) => t.id === guitar.id)?.clips.find((c) => c.start === from);
  const disk = await stack.diskSong((s) => at(s)?.kind === 'audio', `the take from ${from}`);
  const clip = at(disk) as AudioClip;
  const take = clip.takes.at(-1)!;
  const file = mono(readWav(join(songDir, take.file)));
  const seconds = clip.length * spb;
  // The capture: the count-in clicks (they sound with the click off), the marker burst, then
  // the monitored input's onset, which holds to the end.
  const heard = riseOnsets(cap, SR, { thresholdDb: -30 });
  const [onFile] = riseOnsets(file, SR, { thresholdDb: -30 });
  expect(heard.length, 'marker and input onset in the capture').toBeGreaterThanOrEqual(2);
  expect(onFile, 'the input onset in the take file').toBeDefined();
  const [atMarker, atInput] = heard.slice(-2) as [number, number];
  const hz = (x: Float32Array, at: number) => frequency(x, SR, at + 0.002 * SR, at + 0.018 * SR);
  expect(Math.abs(hz(cap, atMarker) - 1000), 'the marker burst').toBeLessThan(20);
  expect(Math.abs(hz(cap, atInput) - 440), 'the monitored input').toBeLessThan(5);
  // Song seconds of the file's sample 0: the clip start less the hidden head (the pre-roll).
  const fileStart = clip.start * spb - take.offset;
  const byTake = fileStart + onFile! / SR;
  const byCapture = marker * spb + (atInput - atMarker) / SR;
  const error = Math.round((byTake - byCapture) * SR);
  test.info().annotations.push({
    type: 'take',
    description:
      `count-in ${bars}, load ${load.toFixed(1)}: ${seconds.toFixed(3)} s, offset ` +
      `${take.offset.toFixed(5)} s, onset error ${error} frames`,
  });
  return { seconds, error, file, onFile: onFile!, take };
}

/** The take holds the whole input from its onset to its end: nothing cut (ACC-B). */
function expectWhole({ seconds, file, onFile, take }: Awaited<ReturnType<typeof alignedTake>>) {
  expect(seconds).toBeGreaterThanOrEqual(1.9);
  continuousSine(file, onFile / SR + 0.02, take.offset + seconds - 0.05);
}

/** The marker burst is 0 at its sample 0, so its onset reads one frame late: exact reads +1. */
const FIRST_SAMPLE = 1;

for (const bars of [0, 1] as const) {
  const kind = bars ? 'a count-in take' : 'a take without count-in';
  // Red when a take is cut (ACC-B: a plain take held only its first 15-120 ms under load) or its
  // audio sits off what played with it: a count-in take once read −511 here.
  test(`${kind} is whole and its audio sits where it played, to 3 frames`, async ({ stack }) => {
    const take = await alignedTake(stack, bars);
    expectWhole(take);
    expect(Math.abs(take.error - FIRST_SAMPLE)).toBeLessThanOrEqual(3);
  });
}
