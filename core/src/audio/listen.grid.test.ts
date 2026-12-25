// How the playing sits on the song's grid. Pass marks: offset within 5 ms, heard tempo
// within 1 bpm, and for free playing ≥ 90 % of its real beats matched by a heard beat within 30 ms
// (a tenth of a beat at 97 bpm is 62 ms; 30 ms is tighter than a drummer would need).
import { describe, expect, it } from 'vitest';
import { synthGuitar } from './listen-synth.ts';
import type { SynthNote } from './listen-synth.ts';
import { eighths, hear } from './listen-testkit.ts';

/** A riff with accents on the beats and a varied eighth pattern, so a pulse is there to find. */
function riff(from: number, to: number, root = 40): SynthNote[] {
  const pattern = [1, 0, 1, 1, 1, 0, 1, 1]; // eighths of a 4/4 bar, 1 = played
  const notes: SynthNote[] = [];
  for (let b = from, k = 0; b < to - 1e-9; b += 0.5, k++) {
    if (!pattern[k % 8]) continue;
    const onBeat = Math.abs(b - Math.round(b)) < 1e-9;
    notes.push({ beat: b, length: 0.4, midi: [root, root + 7], velocity: onBeat ? 1 : 0.6 });
  }
  return notes;
}

describe('grid', () => {
  for (const tempo of [90, 120, 140]) {
    it(`playing on the grid at ${tempo} bpm reads on-grid`, async () => {
      const sound = synthGuitar({ tempo, notes: riff(0, 32), beats: 32, drive: 8, cab: true });
      const { data } = await hear(tempo, [{ sound, start: 0 }]);
      expect(data.grid.verdict).toBe('on-grid');
      expect(Math.abs(data.grid.offsetMs)).toBeLessThanOrEqual(5);
      expect(Math.abs(data.grid.heardTempo! - tempo)).toBeLessThanOrEqual(1);
      expect(data.grid.fit).toBeGreaterThan(0.8);
      expect(data.regions).toHaveLength(1);
      expect(data.regions[0]!.grid.verdict).toBe('on-grid');
      // On the grid, the heard beats are the song's own.
      expect(data.beats.slice(0, 4)).toEqual([0, 1, 2, 3]);
    });
  }

  it('a part 35 ms late reads shifted, with the offset recovered within 5 ms', async () => {
    const tempo = 120;
    const sound = synthGuitar({
      tempo,
      notes: riff(0, 32),
      beats: 33,
      drive: 8,
      cab: true,
      shiftMs: 35,
    });
    const { data } = await hear(tempo, [{ sound, start: 0 }], { end: 32 });
    expect(data.grid.verdict).toBe('shifted');
    expect(Math.abs(data.grid.offsetMs - 35)).toBeLessThanOrEqual(5);
    // The heard beats are the grid moved by the offset.
    const shift = (0.035 * tempo) / 60;
    expect(Math.abs(data.beats[4]! - (4 + shift))).toBeLessThan(0.01);
  });

  it('loose hand-played timing on the song tempo is not free', async () => {
    const tempo = 105;
    const sound = synthGuitar({
      tempo,
      notes: eighths([41, 48], 0, 64, 0.8),
      beats: 64,
      drive: 8,
      cab: true,
      jitterMs: 40,
      seed: 5,
    });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.grid.verdict).not.toBe('free');
    expect(Math.abs(data.grid.heardTempo! - tempo)).toBeLessThanOrEqual(1);
  });

  it('a part at 97 bpm in a 120 bpm song reads free, with its own beats', async () => {
    const own = 97;
    const song = 120;
    const sound = synthGuitar({ tempo: own, notes: riff(0, 48), beats: 48, drive: 8, cab: true });
    const { data } = await hear(song, [{ sound, start: 0 }]);
    expect(data.grid.verdict).toBe('free');
    expect(Math.abs(data.grid.heardTempo! - own)).toBeLessThanOrEqual(1);
    // Real beats: k * 60/97 s from the clip start, as song beats.
    const real = Array.from({ length: 48 }, (_, k) => (k * 60) / own / (60 / song));
    const tolerance = (0.03 * song) / 60;
    const matched = real.filter((r) => data.beats.some((b) => Math.abs(b - r) <= tolerance));
    expect(matched.length / real.length).toBeGreaterThanOrEqual(0.9);
    // And not twice as many: no invented beats between the real ones.
    expect(data.beats.length).toBeLessThanOrEqual(real.length * 1.1 + 1);
  });

  it('reads 6/8 on its own bars', async () => {
    const tempo = 120; // quarter notes; a 6/8 bar is 3 of them
    const notes: SynthNote[] = [];
    for (let bar = 0; bar < 12; bar++) {
      for (const e of [0, 1, 2, 3, 4, 5]) {
        if (e === 1 || e === 4) continue; // ♩. feel: 1 . 3 | 4 . 6
        notes.push({
          beat: bar * 3 + e * 0.5,
          length: 0.4,
          midi: [43, 50],
          velocity: e % 3 ? 0.6 : 1,
        });
      }
    }
    const sound = synthGuitar({ tempo, notes, beats: 36, drive: 8, cab: true });
    const { data } = await hear(tempo, [{ sound, start: 0 }], { timeSig: [6, 8] });
    expect(data.timeSig).toEqual([6, 8]);
    expect(data.bars).toHaveLength(12);
    expect(data.bars[1]!.start).toBe(3);
    const got = data.bars[1]!.onsets.map((o) => o - 3);
    expect(got).toHaveLength(4);
    [0, 1, 1.5, 2.5].forEach((want, i) => expect(Math.abs(got[i]! - want)).toBeLessThan(0.02));
    expect(data.grid.verdict).toBe('on-grid');
  });

  it('judges each clip by itself: an on-grid clip, then one at an off-grid start and its own tempo', async () => {
    const song = 120;
    const onGrid = synthGuitar({ tempo: song, notes: riff(0, 32), beats: 32, drive: 8, cab: true });
    const other = synthGuitar({
      tempo: 97,
      notes: riff(0, 40, 45),
      beats: 40,
      drive: 8,
      cab: true,
    });
    const { data } = await hear(song, [
      { sound: onGrid, start: 0 },
      { sound: other, start: 40.37 },
    ]);
    expect(data.regions).toHaveLength(2);
    const [a, b] = data.regions;
    expect(a!.start).toBe(0);
    expect(a!.end).toBeCloseTo(32, 3);
    expect(a!.grid.verdict).toBe('on-grid');
    expect(b!.start).toBeCloseTo(40.37, 3);
    expect(b!.grid.verdict).toBe('free');
    expect(Math.abs(b!.grid.heardTempo! - 97)).toBeLessThanOrEqual(1);
    // Beats: the grid's inside the first region, the recording's own inside the second.
    expect(data.beats.filter((x) => x < 32)).toEqual(Array.from({ length: 32 }, (_, k) => k));
    const inB = data.beats.filter((x) => x >= 40);
    expect(Math.abs(inB[0]! - 40.37)).toBeLessThan(0.08);
    // No beats in the gap between the clips.
    expect(data.beats.filter((x) => x > 32.5 && x < 40.3)).toEqual([]);
  });

  it('gives no beats and no verdict of its own where no pulse is found', async () => {
    const tempo = 120;
    // Long held chords at irregular times: no steady pulse.
    const notes: SynthNote[] = [
      { beat: 0, length: 5.3, midi: [36, 43] },
      { beat: 5.7, length: 3.1, midi: [41, 48] },
      { beat: 9.15, length: 6.6, midi: [39, 46] },
      { beat: 16.4, length: 7.2, midi: [36, 43] },
    ];
    const sound = synthGuitar({ tempo, notes, beats: 24, drive: 8, cab: true });
    const { data, text } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.grid.heardTempo).toBeNull();
    // Contract amendment 1: no pulse = free with no heard beats (the writers stay sparse there).
    expect(data.grid.verdict).toBe('free');
    expect(data.beats).toEqual([]);
    // Four chords in six bars: too few onsets for any pulse to show.
    expect(text).toMatch(/free, too few onsets to tell a pulse/);
  });
});
