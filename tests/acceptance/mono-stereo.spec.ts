// A recording with one channel and a recording with two on the same track: each must sound at the
// level it has on a track of its own, at the centre and panned hard to one side.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { firstSound, rmsDb, type Wav } from './wav.ts';

const SR = 48000;
const AMP = 0.1;
/** RMS of a sine of amplitude AMP, in dB. */
const TONE_DB = 20 * Math.log10(AMP / Math.SQRT2);

function stereoFloatWav(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  const bytes = left.length * 8;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 8, 28);
  header.writeUInt16LE(8, 32);
  header.writeUInt16LE(32, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(bytes, 40);
  const data = Buffer.alloc(bytes);
  for (let i = 0; i < left.length; i++) {
    data.writeFloatLE(left[i]!, i * 8);
    data.writeFloatLE(right[i]!, i * 8 + 4);
  }
  return Buffer.concat([header, data]);
}

/** A two-channel sine (the same on both sides) pasted as one clip. */
async function placeStereoTone(stack: Stack, trackId: string, at: number, beats: number) {
  const { song, songDir } = await stack.song();
  const frames = Math.round(((beats * 60) / song.tempo) * SR);
  const x = new Float32Array(frames);
  for (let i = 0; i < frames; i++) x[i] = AMP * Math.sin((2 * Math.PI * 660 * i) / SR);
  const file = `stereo-${Date.now()}.wav`;
  await mkdir(join(songDir, 'audio'), { recursive: true });
  await writeFile(join(songDir, 'audio', file), stereoFloatWav(x, x, SR));
  const clip = {
    kind: 'audio',
    name: 'STEREO',
    start: 0,
    length: beats,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: 'x', file: `audio/${file}`, offset: 0 }],
    activeTake: 0,
  };
  await stack.cmd('clip.paste', { clips: [clip], trackId, at });
}

/** Left and right level (dB RMS) of 0.8 s of the sound that starts the capture. */
function levels(wav: Wav): [number, number] {
  const loud = wav.data[0]!.map((v, i) => Math.max(Math.abs(v), Math.abs(wav.data[1]![i]!)));
  const at = firstSound(loud);
  expect(at, 'the capture holds sound').toBeGreaterThanOrEqual(0);
  const from = at + 0.2 * SR;
  const to = at + 1.0 * SR;
  return [rmsDb(wav.data[0]!, from, to), rmsDb(wav.data[1]!, from, to)];
}

const played = async (stack: Stack, name: string, from: number) =>
  levels(await stack.capture(name, () => stack.playFor(from, 1.6)));

// Fails if the sound library adds a one-channel clip to itself when it widens it beside a
// two-channel clip (ChannelRemappingNode::processExplicitMapping in third_party/tracktion_engine,
// which shares its storage with its input inside a CombiningNode): the clip then plays 6.02 dB
// too loud on both sides. The library carries one local commit for this; this test guards it
// when the library is updated.
test('a one-channel clip keeps its level beside a two-channel clip on its track', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.placeTone(guitar.id, 0, 4, { hz: 440, amp: AMP });

  const alone = await played(stack, 'alone-centre', 0);
  await stack.cmd('track.setPan', { trackId: guitar.id, pan: -1 });
  const aloneLeft = await played(stack, 'alone-left', 0);
  await stack.cmd('track.setPan', { trackId: guitar.id, pan: 0 });

  await placeStereoTone(stack, guitar.id, 8, 4);
  const mixed = await played(stack, 'mixed-centre', 0);
  const stereo = await played(stack, 'stereo-centre', 8);
  await stack.cmd('track.setPan', { trackId: guitar.id, pan: -1 });
  const mixedLeft = await played(stack, 'mixed-left', 0);
  const stereoLeft = await played(stack, 'stereo-left', 8);
  await stack.cmd('track.setPan', { trackId: guitar.id, pan: 1 });
  const mixedRight = await played(stack, 'mixed-right', 0);

  // Alone on its track: both sides at the tone's level; hard left doubles the left (+6.02 dB).
  expect(Math.abs(alone[0] - TONE_DB)).toBeLessThan(0.2);
  expect(Math.abs(alone[1] - TONE_DB)).toBeLessThan(0.2);
  expect(Math.abs(aloneLeft[0] - (TONE_DB + 6.02))).toBeLessThan(0.2);
  expect(aloneLeft[1]).toBeLessThan(-80);
  // The two-channel clip, for reference: the same rule.
  expect(Math.abs(stereo[0] - TONE_DB)).toBeLessThan(0.2);
  expect(Math.abs(stereo[1] - TONE_DB)).toBeLessThan(0.2);
  expect(Math.abs(stereoLeft[0] - (TONE_DB + 6.02))).toBeLessThan(0.2);
  // Beside the two-channel clip the one-channel clip sounds exactly as it does alone.
  expect(Math.abs(mixed[0] - TONE_DB)).toBeLessThan(0.2);
  expect(Math.abs(mixed[1] - TONE_DB)).toBeLessThan(0.2);
  expect(Math.abs(mixedLeft[0] - (TONE_DB + 6.02))).toBeLessThan(0.2);
  expect(mixedLeft[1]).toBeLessThan(-80);
  expect(Math.abs(mixedRight[1] - (TONE_DB + 6.02))).toBeLessThan(0.2);
  expect(mixedRight[0]).toBeLessThan(-80);
});
