// song.demo on the real engine: every part sounds, and the mix stays under its ceiling at a level
// one listens to. Change the levels in core/src/demo/demo-song.ts and this says whether they hold.
import { measureLoudness } from '../../core/src/export/loudness.ts';
import { expect, test } from './fixture.ts';
import { peakDb, readWav, rmsDb } from './wav.ts';

type Stems = { files: { name: string; file: string }[] };

test('the demo song plays: every part sounds, no peak over -1 dB, loud enough', async ({
  stack,
}) => {
  const { songDir } = await stack.cmd<{ songDir: string }>('song.demo');
  expect(songDir).toMatch(/\/Demo Song$/);

  const { file } = await stack.cmd<{ file: string }>('export.wav');
  const mix = readWav(file);
  // Sixteen bars at 110 BPM and the 2 s tail.
  expect(mix.frames / mix.sampleRate).toBeCloseTo((64 * 60) / 110 + 2, 1);
  const loudness = await measureLoudness('ffmpeg', file);
  const peaks = mix.data.map((side) => peakDb(side));
  console.log(`demo song: peak ${Math.max(...peaks).toFixed(2)} dB, ${loudness.lufs} LUFS`);
  expect(Math.max(...peaks)).toBeLessThanOrEqual(-1);
  expect(loudness.lufs).toBeGreaterThan(-18);
  expect(loudness.lufs).toBeLessThan(-12);

  const { files } = await stack.cmd<Stems>('export.stems');
  expect(files.map((f) => f.name)).toEqual(['GUITAR', 'LEAD', 'BASS', 'DRUMS']);
  for (const stem of files) {
    const { data, sampleRate } = readWav(stem.file);
    const chorus = Math.round(((32 * 60) / 110) * sampleRate);
    // Both halves of the song, both sides.
    for (const side of data) {
      for (const half of [side.subarray(0, chorus), side.subarray(chorus, 2 * chorus)]) {
        expect(rmsDb(half), stem.name).toBeGreaterThan(-40);
      }
    }
  }
});
