// The cable test through the whole stack. The engine's --virtual-loopback feeds OUT L
// back into IN 1 a fixed number of samples later and reports that as its round trip, like an
// interface with a cable from its output to its input. A marker burst on VOCALS goes out, comes
// back into GUITAR (armed, monitor off, so nothing feeds back) and must land on its own beat:
// in the take file (check A) and in what plays back (check B). The master limiter stays in: the
// song's clips are made up for its look-ahead, and the looped-back marker is one of them.
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { expect, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { SR } from './takes.ts';
import { frequency, mono, readWav, riseOnsets } from './wav.ts';

const FROM = 8;
const MARKER = 8.25;
const REF = 7.5;
/** A burst written as amp·sin(2πft) is 0 at its sample 0, so its onset reads as its sample 1. */
const FIRST_SAMPLE = 1;

const audioClipAt = (s: Song, trackId: string, start: number): AudioClip | undefined => {
  const c = s.tracks.find((t) => t.id === trackId)?.clips.find((k) => k.start === start);
  return c?.kind === 'audio' ? c : undefined;
};

const hzAt = (x: Float32Array, at: number) => frequency(x, SR, at + 0.002 * SR, at + 0.018 * SR);

/** Plays from beat 7 for 2 s with the capture on; the rise onsets (frames) and the samples. */
async function playedBursts(stack: Stack, name: string) {
  const x = mono(await stack.capture(name, () => stack.playFor(7, 2)));
  return { x, rises: riseOnsets(x, SR, { thresholdDb: -30 }) };
}

/**
 * One take through the cable from beat 8 to 12 with `bars` of count-in, then both checks.
 * Errors are in frames, with the burst's sample-1 onset taken off (so exact reads 0).
 */
async function cableTake(stack: Stack, bars: 0 | 1) {
  await stack.cmd('click.set', { on: false });
  await stack.cmd('countIn.set', { bars });
  const { song, songDir } = await stack.song();
  const spb = 60 / song.tempo;
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  const vocals = song.tracks.find((t) => t.name === 'VOCALS')!;
  await stack.placeTone(vocals.id, MARKER, 1, { hz: 1000, burstMs: 20, name: 'marker' });
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.cmd('track.monitor', { trackId: guitar.id, on: false });
  const load = loadavg()[0]!;
  const since = stack.mark();
  await stack.cmd('transport.record', { from: FROM });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= FROM + 4, { since });
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!audioClipAt(s, guitar.id, FROM), 'the take');
  const clip = audioClipAt(disk, guitar.id, FROM)!;
  const take = clip.takes[0]!;

  // Check A, the file: the looped-back burst sits at beat 8.25 by the take's start and offset.
  const file = mono(readWav(join(songDir, take.file)));
  const fileStart = clip.start * spb - take.offset;
  const expected = (MARKER * spb - fileStart) * SR;
  const inFile = riseOnsets(file, SR, { thresholdDb: -30 });
  const burst = inFile.reduce((a, b) => (Math.abs(b - expected) < Math.abs(a - expected) ? b : a));
  expect(Math.abs(hzAt(file, burst) - 1000), 'the burst in the take').toBeLessThan(20);
  const errorA = Math.round(burst - expected) - FIRST_SAMPLE;

  // Check B, what is heard: a 2 kHz reference at beat 7.5 on a track of its own, then the marker
  // alone (GUITAR muted) and the take alone (VOCALS muted), each against the reference.
  const { trackId: refId } = await stack.cmd<{ trackId: string }>('track.add', {
    kind: 'audio',
    name: 'REF',
  });
  await stack.placeTone(refId, REF, 1, { hz: 2000, burstMs: 20, name: 'ref' });
  await stack.cmd('track.mute', { trackId: guitar.id, on: true });
  const marker = await playedBursts(stack, `marker-${bars}`);
  await stack.cmd('track.mute', { trackId: guitar.id, on: false });
  await stack.cmd('track.mute', { trackId: vocals.id, on: true });
  const played = await playedBursts(stack, `take-${bars}`);
  const gap = (p: { x: Float32Array; rises: number[] }, what: string) => {
    expect(p.rises.length, `reference and ${what} in the capture`).toBe(2);
    expect(Math.abs(hzAt(p.x, p.rises[0]!) - 2000), 'the reference').toBeLessThan(40);
    expect(Math.abs(hzAt(p.x, p.rises[1]!) - 1000), what).toBeLessThan(20);
    return p.rises[1]! - p.rises[0]!;
  };
  const markerGap = gap(marker, 'the marker');
  const takeGap = gap(played, 'the take');
  const errorB = takeGap - markerGap;
  test.info().annotations.push({
    type: 'cable',
    description:
      `count-in ${bars}, load ${load.toFixed(1)}: A ${errorA} frames, B ${errorB} frames ` +
      `(marker ${markerGap - Math.round((MARKER - REF) * spb * SR)} off the clip grid), ` +
      `offset ${take.offset.toFixed(5)} s`,
  });
  return { errorA, errorB, markerGap, spb };
}

for (const loopback of [1000, 256]) {
  test.describe(`cable ${loopback}`, () => {
    test.use({ engineArgs: ['--virtual-loopback', String(loopback)] });
    for (const bars of [0, 1] as const) {
      const kind = bars ? 'a count-in take' : 'a take without count-in';
      // Red when the engine's record adjustment is not the round trip (a count-in take once
      // landed a block early at small round trips and under load) or the take plays back away
      // from what it recorded.
      test(`cable ${loopback}: ${kind} lands on the marker and plays with it`, async ({
        stack,
      }) => {
        const { errorA, errorB, markerGap, spb } = await cableTake(stack, bars);
        // Two clips play exactly on the beat grid: the reference check of the method itself.
        expect(Math.abs(markerGap - (MARKER - REF) * spb * SR)).toBeLessThanOrEqual(1);
        expect(Math.abs(errorA), 'check A: the file').toBeLessThanOrEqual(3);
        expect(Math.abs(errorB), 'check B: played back').toBeLessThanOrEqual(3);
      });
    }
  });
}
