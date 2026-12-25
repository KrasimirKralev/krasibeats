// The time signature on the real stack. TIME in the window (ruler, drum grid, refusal
// mid-take) and the count-in and the click heard in x/8.
import type { Page } from '@playwright/test';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { expect, openWindow, test } from './fixture.ts';
import { BLOCK, readJournal, SR } from './takes.ts';
import { mono, peakDb, riseOnsets } from './wav.ts';
import type { Stack } from './stack.ts';

/** Screen x of the ruler's label for a 1-based bar. */
async function barLabelX(page: Page, bar: number): Promise<number> {
  const label = page.locator('.ruler .bnum').filter({ hasText: new RegExp(`^${bar}$`) });
  const box = await label.boundingBox();
  if (!box) throw new Error(`no label for bar ${bar}`);
  return box.x;
}

// Red when the TIME control (screen/src/components/TopBar.tsx) does not send song.setTimeSig, the
// ruler or drum grid (Ruler.tsx, DrumGrid.tsx) keep counting 4/4, a new drum clip is not 4 of the
// new bars, or the core lets the signature change under a take (core/src/commands).
test('TIME 6/8 and 9/8 in the window: ruler and drum grid follow; refused mid-take', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const lanes = (await page.locator('.lanes').boundingBox())!;
  const labelAt = (beat: number) => Math.round(lanes.x + beat * 20 + 5);
  const sig = page.getByRole('button', { name: /^Time signature/ });
  const num = page.getByRole('spinbutton', { name: 'Beats per bar' });
  const den = page.getByRole('combobox', { name: 'Beat note value' });
  await expect(sig).toHaveText(/4\/4/);

  await sig.click();
  await num.fill('9');
  await den.selectOption('8');
  await den.press('Enter');
  let disk = await stack.diskSong((s) => s.timeSig[0] === 9, '9/8 on disk');
  expect(disk.timeSig).toEqual([9, 8]);
  await expect(sig).toHaveText(/9\/8/);
  // 9/8 is 4.5 quarter notes to the bar.
  for (const [bar, beat] of [
    [2, 4.5],
    [3, 9],
    [5, 18],
  ] as const) {
    expect(Math.round(await barLabelX(page, bar)), `bar ${bar}`).toBe(labelAt(beat));
  }
  // A new drum clip is 4 of these bars; its grid draws a bar line every 18 sixteenths.
  const drums = disk.tracks.find((t) => t.name === 'DRUMS')!;
  await page.mouse.dblclick(await screen.beatX(1), await screen.laneY(2, 50));
  disk = await stack.diskSong(
    (s) => (s.tracks.find((t) => t.id === drums.id)?.clips.length ?? 0) === 1,
    'a drum clip',
  );
  expect(disk.tracks.find((t) => t.id === drums.id)!.clips[0]).toMatchObject({
    start: 0,
    length: 18,
  });
  const cell = (col: number) => page.locator(`.drums [data-drum="kick"][data-col="${col}"]`);
  await expect(cell(17)).toHaveClass(/\bbar\b/);
  await expect(cell(15)).not.toHaveClass(/\bbar\b/);

  await sig.click();
  await num.fill('6');
  await num.press('Enter');
  disk = await stack.diskSong((s) => s.timeSig[0] === 6, '6/8 on disk');
  expect(disk.timeSig).toEqual([6, 8]);
  await expect(sig).toHaveText(/6\/8/);
  expect(Math.round(await barLabelX(page, 3))).toBe(labelAt(6));
  await expect(cell(11)).toHaveClass(/\bbar\b/);
  await expect(cell(17)).not.toHaveClass(/\bbar\b/);

  // Mid-take the core refuses it: the window says why and keeps 6/8.
  const guitar = disk.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  const since = stack.mark();
  await stack.cmd('transport.record', { from: 16 });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  await sig.click();
  await num.fill('3');
  await num.press('Enter');
  await expect(page.locator('.toast')).toContainText(
    'Stop recording before changing the time signature',
  );
  await expect(sig).toHaveText(/6\/8/);
  const api = await stack.cmdRaw('song.setTimeSig', { num: 3, den: 4 });
  expect([api.status, api.error]).toEqual([
    400,
    'Stop recording before changing the time signature',
  ]);
  expect((await stack.song()).song.timeSig).toEqual([6, 8]);
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
});

/**
 * Records 2 bars after a 1-bar count-in from beat 8 with the click on; what the outputs played.
 * A 20 ms 1 kHz burst on VOCALS at beat 8 marks the downbeat the take starts on: it lands on that
 * bar's first click and makes it the loud one.
 */
async function countInHeard(stack: Stack, num: number, den: number) {
  await stack.cmd('song.setTimeSig', { num, den });
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  const vocals = song.tracks.find((t) => t.name === 'VOCALS')!;
  await stack.placeTone(vocals.id, 8, 1, { hz: 1000, burstMs: 20, name: 'downbeat' });
  await stack.cmd('track.arm', { trackId: guitar.id, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'silence' });
  const bar = (num * 4) / den;
  const since = stack.mark();
  const cap = await stack.capture(`count-in-${num}-${den}`, async () => {
    await stack.cmd('transport.record', { from: 8 });
    await stack.waitEvent('transport', (t) => t.recording && t.beat >= 8 + 2 * bar, {
      since,
      timeoutMs: 20_000,
    });
    await stack.cmd('transport.stop');
    await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  });
  const x = mono(cap);
  const clicks = riseOnsets(x, SR, { thresholdDb: -40, gapMs: 60 });
  const peaks = clicks.map((at) => peakDb(x, at, at + 0.02 * SR));
  return { clicks, peaks, bar, tempo: song.tempo };
}

for (const [num, den] of [
  [6, 8],
  [9, 8],
] as const) {
  // A Tracktion beat is a 1/denominator note. Red on an engine that ignores that: the click
  // would tick quarters and the count-in would last `num` quarters instead of one bar.
  const title = `${num}/${den}: a one-bar count-in of ${num} eighth clicks; eighths tick`;
  test(title, async ({ stack }) => {
    const heard = await countInHeard(stack, num, den);
    const spb = 60 / heard.tempo;
    const { clicks, peaks } = heard;
    const gaps = clicks.slice(1).map((at, i) => (at - clicks[i]!) / SR);
    const list = (v: number[], digits: number) => v.map((g) => g.toFixed(digits)).join(' ');
    test.info().annotations.push({
      type: 'clicks',
      description: `${clicks.length}, gaps ${list(gaps, 3)}; peaks ${list(peaks, 1)}`,
    });
    // The count-in bar and the two recorded bars, an eighth (half a quarter) apart.
    expect(clicks.length).toBeGreaterThanOrEqual(3 * num);
    for (const g of gaps.slice(0, 3 * num - 1)) expect(Math.abs(g - spb / 2)).toBeLessThan(0.003);
    // The downbeat the take starts on is the loud one: `num` clicks of count-in before it.
    const loud = peaks.findIndex((p) => p > peaks[0]! + 3);
    expect(loud, 'the first click on the downbeat burst').toBe(num);
    expect(Math.abs((clicks[num]! - clicks[0]!) / SR - heard.bar * spb)).toBeLessThan(0.003);
  });
}

const audioClipAt = (s: Song, trackId: string, start: number): AudioClip | undefined => {
  const c = s.tracks.find((t) => t.id === trackId)?.clips.find((k) => k.start === start);
  return c?.kind === 'audio' ? c : undefined;
};

/**
 * Records GUITAR from `from` after a one-bar count-in; `end` finishes the take (a stop, or an
 * engine crash and restart). Resolves with the journal written at the start and the landed take's
 * offset into its file (seconds).
 */
async function countInTake(stack: Stack, from: number, end: () => Promise<void>) {
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  const bar = (song.timeSig[0] * 4) / song.timeSig[1];
  const since = stack.mark();
  await stack.cmd('transport.record', { from });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  const journal = readJournal((await stack.song()).songDir);
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= from + bar, {
    since,
    timeoutMs: 20_000,
  });
  await end();
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  const disk = await stack.diskSong(
    (s) => !!audioClipAt(s, guitar.id, from),
    `the take from beat ${from}`,
  );
  return { journal, offset: audioClipAt(disk, guitar.id, from)!.takes[0]!.offset };
}

for (const [num, den] of [
  [6, 8],
  [4, 4],
] as const) {
  // Red when the core's count-in pre-roll (prerollBeats, core/src/recorder.ts, which writes the
  // journal's fileStart that crash recovery trusts) is not the engine's: the count-in bars plus
  // half a time-signature beat. With the old flat 0.5 quarter the 6/8 take recovered
  // after a crash sits 0.125 s (a quarter of a beat at 120 BPM) off the same take stopped
  // normally. The 4/4 twin pins that the common case did not move.
  const title = `${num}/${den} count-in: a crash-recovered take lands where a stopped one does`;
  test(title, async ({ stack }) => {
    await stack.cmd('song.setTimeSig', { num, den });
    await stack.cmd('countIn.set', { bars: 1 });
    const { song } = await stack.song();
    const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
    await stack.cmd('track.arm', { trackId: guitar.id, on: true });
    await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
    const spb = 60 / song.tempo;
    // One bar of count-in plus half a beat of the signature: 1.625 s in 6/8, 2.25 s in 4/4.
    const preroll = ((num * 4) / den + 2 / den) * spb;

    const stopped = await countInTake(stack, 8, async () => {
      await stack.cmd('transport.stop');
    });
    const journalSays = (stopped.journal.start - stopped.journal.fileStart) * spb;
    const crashed = await countInTake(stack, 24, async () => {
      const lost = stack.mark();
      await stack.killEngine();
      await stack.waitEvent('engine', (e) => e.connected === false, { since: lost });
      await stack.startEngine();
    });
    test.info().annotations.push({
      type: 'offsets',
      description:
        `stopped ${stopped.offset.toFixed(5)} s (engine), journal ${journalSays.toFixed(5)} s, ` +
        `recovered ${crashed.offset.toFixed(5)} s`,
    });
    // The engine's file starts one count-in pre-roll before `from` (to within a block) ...
    expect(Math.abs(stopped.offset - preroll)).toBeLessThanOrEqual(BLOCK);
    // ... where the core's journal says it does ...
    expect(Math.abs(stopped.offset - journalSays)).toBeLessThanOrEqual(BLOCK);
    // ... so the take recovered from that journal sits where the stopped one does.
    expect(Math.abs(crashed.offset - stopped.offset)).toBeLessThanOrEqual(BLOCK);
  });
}
