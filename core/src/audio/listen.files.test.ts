// What a track plays: the active take, its offset, the clip length and gain, files at another
// rate or in 24-bit, and plain errors for what cannot be heard. Pass marks: the same notes and the
// same timing (onsets within 0.02 beat = 10 ms at 120 bpm) as the sound heard directly.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listen } from './listen.ts';
import { resampleLinear, synthGuitar } from './listen-synth.ts';
import type { SynthNote } from './listen-synth.ts';
import { hear, makeSong } from './listen-testkit.ts';

const tempo = 120;

function quarters(midis: number[]): SynthNote[] {
  return midis.flatMap((midi, bar) =>
    [0, 1, 2, 3].map((q) => ({ beat: bar * 4 + q, length: 0.8, midi })),
  );
}

const riffNotes = quarters([40, 45, 43, 40]);
const riff = synthGuitar({ tempo, notes: riffNotes, beats: 16, drive: 7, cab: true });

describe('what a track plays', () => {
  it('hears the active take from its offset, for the clip length only', async () => {
    const lead = synthGuitar({ tempo, notes: quarters([50]), beats: 4, drive: 7 }); // 2 s of D3
    const file = new Float32Array(lead.length + riff.length + 48000 * 2);
    file.set(lead, 0);
    file.set(riff, lead.length);
    file.set(
      synthGuitar({ tempo, notes: quarters([55]), beats: 4, drive: 7 }),
      lead.length + riff.length,
    );
    const otherTake = synthGuitar({ tempo, notes: quarters([60, 60, 60, 60]), beats: 16 });
    const { data } = await hear(tempo, [
      { sound: file, start: 8, offset: 2, length: 16, otherTakes: [otherTake] },
    ]);
    expect(data.start).toBe(8);
    expect(data.end).toBe(24);
    expect(data.bars.map((b) => b.root)).toEqual([40, 45, 43, 40]);
    expect(Math.abs(data.onsets[0]!.beat - 8)).toBeLessThan(0.02);
    expect(Math.abs(data.onsets[1]!.beat - 9)).toBeLessThan(0.02);
  });

  it('reads a 44.1 kHz file in a 48 kHz song at the right pitch and time', async () => {
    const at44 = resampleLinear(riff, 48000, 44100);
    const { data } = await hear(tempo, [{ sound: at44, start: 0, rate: 44100 }]);
    // Read at the wrong rate, it would be 147 cents flat and 8.8 % longer.
    expect(Math.abs(data.end - 16)).toBeLessThan(0.01);
    expect(data.bars.map((b) => b.root)).toEqual([40, 45, 43, 40]);
    expect(Math.abs(data.tuningCents)).toBeLessThanOrEqual(5);
    for (const [i, o] of data.onsets.slice(0, 16).entries()) {
      expect(Math.abs(o.beat - i)).toBeLessThan(0.02);
    }
  });

  it('reads 24-bit integer files like older takes', async () => {
    const { data } = await hear(tempo, [{ sound: riff, start: 0, format: 'pcm24' }]);
    expect(data.bars.map((b) => b.root)).toEqual([40, 45, 43, 40]);
  });

  it('applies the clip gain to the level', async () => {
    const plain = await hear(tempo, [{ sound: riff, start: 0 }]);
    const made = await makeSong(tempo, [{ sound: riff, start: 0 }]);
    try {
      const clip = made.song.tracks[0]!.clips[0]!;
      if (clip.kind === 'audio') clip.gain = -12;
      const quiet = await listen({ song: made.song, songDir: made.songDir, trackId: made.trackId });
      const d = quiet.data.bars[1]!.levelDb - plain.data.bars[1]!.levelDb;
      expect(Math.abs(d - -12)).toBeLessThan(0.5);
    } finally {
      await made.cleanup();
    }
  });

  it('hears one clip by its id, over that clip only', async () => {
    const made = await makeSong(tempo, [
      { sound: riff, start: 0 },
      { sound: riff, start: 20 },
    ]);
    try {
      const r = await listen({ song: made.song, songDir: made.songDir, clipId: made.clipIds[1]! });
      expect([r.data.start, r.data.end]).toEqual([20, 36]);
      expect(r.text).toMatch(/^Heard clip /);
    } finally {
      await made.cleanup();
    }
  });

  it('says plainly what it cannot hear', async () => {
    const made = await makeSong(tempo, [{ sound: riff, start: 0 }]);
    try {
      const req = { song: made.song, songDir: made.songDir };
      await expect(listen(req)).rejects.toThrow(/exactly one of trackId or clipId/);
      await expect(
        listen({ ...req, trackId: made.trackId, clipId: made.clipIds[0]! }),
      ).rejects.toThrow(/exactly one/);
      const drums = made.song.tracks.find((t) => t.kind === 'drums')!;
      await expect(listen({ ...req, trackId: drums.id })).rejects.toThrow(/drum track/);
      const vocals = made.song.tracks[1]!;
      await expect(listen({ ...req, trackId: vocals.id })).rejects.toThrow(/has no audio clips/);
      await expect(listen({ ...req, trackId: made.trackId, start: 40, end: 48 })).rejects.toThrow(
        /no audio between beat 40 and beat 48/,
      );
      await expect(listen({ ...req, trackId: made.trackId, start: 8, end: 4 })).rejects.toThrow(
        /end must be after the start/,
      );
      // A missing file and a file that is not a WAV: plain sentences naming the clip.
      const clip = made.song.tracks[0]!.clips[0]!;
      if (clip.kind !== 'audio') throw new Error('made an audio clip');
      clip.takes[clip.activeTake]!.file = 'audio/gone.wav';
      await expect(listen({ ...req, trackId: made.trackId })).rejects.toThrow(
        /recording of clip Made \d+ \(audio\/gone\.wav\) cannot be read: the file is missing/,
      );
      await writeFile(join(made.songDir, 'audio', 'junk.wav'), 'not a sound at all');
      clip.takes[clip.activeTake]!.file = 'audio/junk.wav';
      await expect(listen({ ...req, trackId: made.trackId })).rejects.toThrow(
        /cannot be read: (file is too short to be a WAV|not a WAV file)/,
      );
    } finally {
      await made.cleanup();
    }
  });
});
