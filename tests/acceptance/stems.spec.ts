// export.stems on the real engine: the stems of a song add up to its mix without the master and the
// reverb bus, they lie where the song has them, and the engine plays the whole song afterwards.
import { join } from 'node:path';
import type { Song } from '../../core/src/model/types.ts';
import { expect, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { firstSound, peakDb, readWav, rmsDb, toDb, type Wav } from './wav.ts';

const SR = 48000;
type Stems = { folder: string; files: { trackId: string; name: string; file: string }[] };

const trackOf = (song: Song, name: string) => song.tracks.find((t) => t.name === name)!.id;
const exportWav = async (stack: Stack) =>
  readWav((await stack.cmd<{ file: string }>('export.wav')).file);

/** The largest difference between two sounds, in dB below full scale. */
function difference(a: Float32Array[], b: Float32Array[]): number {
  let peak = 0;
  for (const [c, x] of a.entries()) {
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]! - b[c]![i]!));
  }
  return toDb(peak);
}

const sumOf = (wavs: Wav[]) =>
  [0, 1].map((c) => {
    const out = new Float32Array(wavs[0]!.frames);
    for (const wav of wavs) for (let i = 0; i < out.length; i++) out[i]! += wav.data[c]![i]!;
    return out;
  });

/** Three tracks that each use what a stem must keep (or leave out). */
async function mixedSong(stack: Stack) {
  const { song } = await stack.song();
  const [guitar, vocals, drums] = ['GUITAR', 'VOCALS', 'DRUMS'].map((name) => trackOf(song, name));
  await stack.cmd('click.set', { on: false });
  // Quiet enough that the three together stay below full scale: a WAV holds nothing above it, so a
  // louder mix would be cut there and the sum of the stems would not.
  await stack.placeTone(guitar!, 0, 8, { hz: 220, amp: 0.15 });
  await stack.placeTone(vocals!, 4, 2, { hz: 1000, amp: 0.2, burstMs: 30, name: 'burst' });
  const { clipId } = await stack.cmd('drums.addClip', { trackId: drums, start: 0, length: 8 });
  await stack.cmd('drums.addNotes', {
    clipId,
    notes: [0, 2, 4, 6].flatMap((beat) => [
      { beat, drum: 'kick', velocity: 110 },
      { beat: beat + 1, drum: 'snare', velocity: 90 },
      { beat: beat + 0.5, drum: 'hatClosed', velocity: 60 },
    ]),
  });
  await stack.cmd('track.setVolume', { trackId: guitar, db: -4 });
  await stack.cmd('track.setPan', { trackId: guitar, pan: -0.4 });
  await stack.cmd('track.setPan', { trackId: vocals, pan: 0.6 });
  await stack.cmd('track.setVolume', { trackId: drums, db: -9 });
  const eq = await stack.cmd('effect.add', { target: guitar, type: 'eq' });
  await stack.cmd('effect.set', {
    target: guitar,
    effectId: eq.effectId,
    params: { mid1Freq: 220, mid1Gain: 5 },
  });
  const comp = await stack.cmd('effect.add', { target: guitar, type: 'compressor' });
  await stack.cmd('effect.set', {
    target: guitar,
    effectId: comp.effectId,
    params: { threshold: -30 },
  });
  await stack.cmd('effect.add', { target: vocals, type: 'delay' });
  // What must not be in a stem: the reverb bus, the master; mute and solo must not count.
  for (const trackId of [guitar, vocals, drums]) {
    await stack.cmd('track.setSend', { trackId, db: -6 });
  }
  await stack.cmd('bus.setVolume', { bus: 'master', db: 5 });
  await stack.cmd('track.mute', { trackId: guitar, on: true });
  await stack.cmd('track.solo', { trackId: drums, on: true });
  return { guitar: guitar!, vocals: vocals!, drums: drums! };
}

test('stems add up to the mix without the master and the reverb, in time', async ({ stack }) => {
  const { guitar, vocals, drums } = await mixedSong(stack);
  const before = await exportWav(stack);
  const { folder, files } = await stack.cmd<Stems>('export.stems');
  expect(files.map((f) => f.name)).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  expect(files[0]!.file).toBe(join(folder, '01 GUITAR.wav'));
  expect(stack.files(folder).sort()).toEqual(['01 GUITAR.wav', '02 VOCALS.wav', '03 DRUMS.wav']);
  const stems = files.map((f) => readWav(f.file));
  // 8 beats at 120 bpm and the 2 s tail.
  for (const wav of stems) {
    expect([wav.bits, wav.float, wav.channels, wav.sampleRate]).toEqual([24, false, 2, SR]);
    expect(wav.frames).toBe(6 * SR);
  }

  // The engine has the song back: the same export gives the same sound as before, bit for bit.
  const after = await exportWav(stack);
  expect(difference(before.data, after.data)).toBeLessThan(-120);

  // The mix the stems must add up to: all three tracks, no reverb, no master.
  for (const trackId of [guitar, vocals, drums]) {
    await stack.cmd('track.setSend', { trackId, db: -60 });
  }
  await stack.cmd('track.mute', { trackId: guitar, on: false });
  await stack.cmd('track.solo', { trackId: drums, on: false });
  await stack.cmd('bus.setVolume', { bus: 'master', db: 0 });
  const { song } = await stack.song();
  await stack.cmd('effect.remove', { target: 'master', effectId: song.master.effects[0]!.id });
  const mix = await exportWav(stack);
  expect(mix.frames).toBe(6 * SR);
  for (const side of mix.data) {
    expect(rmsDb(side)).toBeGreaterThan(-35);
    expect(peakDb(side)).toBeLessThan(-1);
  }
  for (const [i, wav] of stems.entries()) {
    expect(peakDb(wav.data[0]!), files[i]!.name).toBeGreaterThan(-40);
  }
  // Measured: -132.5 dB, two steps of a 24-bit file: what rounding four files leaves.
  expect(difference(sumOf(stems), mix.data)).toBeLessThan(-120);
  // Beat 4 at 120 bpm is 2 s in, and so is the burst in its stem (measured: one sample later).
  expect(Math.abs(firstSound(stems[1]!.data[1]!, -50) - 2 * SR)).toBeLessThan(48);
});
