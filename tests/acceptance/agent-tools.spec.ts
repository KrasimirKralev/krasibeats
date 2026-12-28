// The agent's tools on the real engine: what mix.balance, sync.lean and range.effect say they did
// must be in the sound the engine makes. The guitars are made here, so their times, loudness and
// tone are known; nothing is judged by ear.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { measureLoudness } from '../../core/src/export/loudness.ts';
import { pluck, riff } from '../../core/test/sync-synth.ts';
import { expect, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { floatWav, mono, onsets, readWav, rmsDb } from './wav.ts';

const SR = 48000;
/** Of a new song. */
const TEMPO = 120;
const BEAT = (60 / TEMPO) * SR;
const BEATS = 24;
const SECONDS = (BEATS * 60) / TEMPO;

/** What is left under `hz` (two poles). */
function under(hz: number, x: Float32Array): Float32Array {
  const step = 1 - Math.exp((-2 * Math.PI * hz) / SR);
  let [y, z] = [0, 0];
  return x.map((v) => (z += step * ((y += step * (v - y)) - z)));
}

/** How much of the sound lies over 1 kHz, in dB. */
function highShare(x: Float32Array): number {
  const low = under(1000, x);
  return rmsDb(x.map((v, i) => v - low[i]!)) - rmsDb(x);
}

/** A new audio track whose one clip plays `x` from the song's start. */
async function guitar(stack: Stack, name: string, x: Float32Array): Promise<string> {
  const { songDir } = await stack.song();
  const { trackId } = await stack.cmd<{ trackId: string }>('track.add', { kind: 'audio', name });
  const file = `${name.toLowerCase().replaceAll(' ', '-')}.wav`;
  await mkdir(join(songDir, 'audio'), { recursive: true });
  await writeFile(join(songDir, 'audio', file), floatWav(x, SR));
  const clip = {
    ...{ kind: 'audio', name, start: 0, length: BEATS, gain: 0, fadeIn: 0, fadeOut: 0 },
    ...{ takes: [{ id: 'x', file: `audio/${file}`, offset: 0 }], activeTake: 0 },
  };
  await stack.cmd('clip.paste', { trackId, at: 0, clips: [clip] });
  return trackId;
}

/** Every track as the engine plays it, with its fader and its effects. */
async function stems(stack: Stack) {
  const { files } = await stack.cmd<{ files: { name: string; file: string }[] }>('export.stems');
  const fileOf = (name: string) => files.find((f) => f.name === name)!.file;
  return { fileOf, soundOf: (name: string) => mono(readWav(fileOf(name))) };
}

test('two guitars are as loud and nearly as bright as each other after a balance', async ({
  stack,
}) => {
  const notes = riff({ tempo: TEMPO, seconds: SECONDS, seed: 3 });
  const bright = pluck(SR, SECONDS, notes, { seed: 1 });
  const low = under(400, bright);
  const ids = [
    await guitar(
      stack,
      'BRIGHT',
      bright.map((v, i) => 0.6 * (v - 0.9 * low[i]!)),
    ),
    await guitar(stack, 'DULL', under(400, pluck(SR, SECONDS, notes, { seed: 2 }))),
  ];
  const measured = async () => {
    const { fileOf, soundOf } = await stems(stack);
    const [a, b] = await Promise.all(
      ['BRIGHT', 'DULL'].map((name) => measureLoudness('ffmpeg', fileOf(name))),
    );
    return {
      louder: Math.abs(a!.lufs - b!.lufs),
      brighter: highShare(soundOf('BRIGHT')) - highShare(soundOf('DULL')),
    };
  };
  const before = await measured();
  expect(before.louder).toBeGreaterThan(2);
  expect(before.brighter).toBeGreaterThan(4);
  await stack.cmd('mix.balance', { trackIds: ids });
  const after = await measured();
  expect(after.louder).toBeLessThan(1.5);
  expect(Math.abs(after.brighter)).toBeLessThan(before.brighter - 1);
});

test('guitars that lean back play that much after the other one', async ({ stack }) => {
  // Short notes with silence between them, so that every start can be found in the sound.
  const played = (shiftMs: number, seed: number) => {
    const notes = riff({ tempo: TEMPO, seconds: SECONDS, seed: 5, perBeat: 2, shiftMs });
    return pluck(
      SR,
      SECONDS,
      notes.filter((n) => n.time > 0.2),
      { seed, decay: 0.03 },
    );
  };
  const reference = await guitar(stack, 'STEADY', played(0, 1));
  const ids = [
    await guitar(stack, 'LEFT', played(-8, 2)),
    await guitar(stack, 'RIGHT', played(-8, 3)),
  ];
  await stack.cmd('sync.lean', { trackIds: ids, ms: 20, reference });
  const { soundOf } = await stems(stack);
  const starts = (name: string) => onsets(soundOf(name), SR, { thresholdDb: -45, quietMs: 40 });
  const steady = starts('STEADY');
  expect(steady.length).toBeGreaterThan(20);
  for (const name of ['LEFT', 'RIGHT']) {
    const late = starts(name).map((at, i) => ((at - steady[i]!) / SR) * 1000);
    expect(late).toHaveLength(steady.length);
    const middle = late.toSorted((a, b) => a - b)[Math.floor(late.length / 2)]!;
    expect(Math.abs(middle - 20)).toBeLessThan(3);
  }
  const { clips } = await stack.cmd<{ clips: { offsetMs: number }[] }>('sync.check', {
    trackIds: ids,
    reference,
  });
  for (const { offsetMs } of clips) expect(Math.abs(offsetMs - 20)).toBeLessThan(4);
});

test('an effect for a stretch is heard there and nowhere else', async ({ stack }) => {
  const notes = riff({ tempo: TEMPO, seconds: SECONDS, seed: 7 });
  const id = await guitar(stack, 'LEAD', pluck(SR, SECONDS, notes, { seed: 4 }));
  const [start, end] = [8, 16];
  const dry = (await stems(stack)).soundOf('LEAD');
  const part = (x: Float32Array, from: number, to: number) => x.subarray(from * BEAT, to * BEAT);
  const level = (x: Float32Array, from: number, to: number) => rmsDb(part(x, from, to));
  for (const style of ['radio', 'echo', 'space', 'swell'] as const) {
    await stack.cmd('range.effect', { trackIds: [id], start, end, style });
    const { soundOf } = await stems(stack);
    const [lead, wet] = [soundOf('LEAD'), soundOf(`LEAD ${style.toUpperCase()}`)];
    // The track itself plays on as before, with a gap for the stretch.
    for (const [from, to] of [
      [0, start - 0.1],
      [end + 0.1, BEATS],
    ] as const) {
      expect(Math.abs(level(lead, from, to) - level(dry, from, to))).toBeLessThan(0.2);
    }
    expect(level(lead, start + 0.1, end - 0.1)).toBeLessThan(-70);
    expect(level(wet, 0, start - 0.1)).toBeLessThan(-70);
    const quarter = (end - start) / 4;
    const first = level(wet, start, start + quarter) - level(dry, start, start + quarter);
    const last = level(wet, end - quarter, end) - level(dry, end - quarter, end);
    const tail = level(wet, end + 0.2, end + 1.2);
    const low = rmsDb(under(120, part(wet, start, end))) - rmsDb(under(120, part(dry, start, end)));
    if (style === 'radio') expect(low).toBeLessThan(-8);
    if (style === 'echo' || style === 'space') expect(tail).toBeGreaterThan(-60);
    else expect(tail).toBeLessThan(-70);
    if (style === 'space' || style === 'swell') expect(first).toBeLessThan(last - 6);
    if (style === 'swell') expect(Math.abs(last)).toBeLessThan(3);
    await stack.cmd('undo');
  }
});
