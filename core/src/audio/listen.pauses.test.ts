// Pauses and breaks: where the player does not play. A written part that plays through a pause is
// the worst failure, so the pass mark is an eighth of a beat on both edges.
import { describe, expect, it } from 'vitest';
import { seeded, synthGuitar } from './listen-synth.ts';
import { eighths, hear } from './listen-testkit.ts';

const EIGHTH = 0.125;

describe('pauses and breaks', () => {
  it('finds a two-bar break and a one-beat pause with noise under the playing', async () => {
    const tempo = 120;
    const notes = [
      ...eighths(40, 0, 16), // bars 1-4 play
      // bars 5-6 (beats 16-24): the break
      ...eighths(45, 24, 30), // bar 7 and half of bar 8
      // beats 30-31: one beat of pause
      ...eighths(45, 31, 36),
    ];
    const sound = synthGuitar({ tempo, notes, beats: 36, drive: 6, cab: true, noiseDb: -62 });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.pauses).toHaveLength(2);
    const [brk, pause] = data.pauses;
    // The last note before the break ends at 15.95 (it is muted then), so 16 within an eighth.
    expect(Math.abs(brk!.start - 16)).toBeLessThanOrEqual(EIGHTH);
    expect(Math.abs(brk!.end - 24)).toBeLessThanOrEqual(EIGHTH);
    expect(Math.abs(pause!.start - 30)).toBeLessThanOrEqual(EIGHTH);
    expect(Math.abs(pause!.end - 31)).toBeLessThanOrEqual(EIGHTH);
    const bar5 = data.bars.find((b) => b.bar === 5)!;
    const bar6 = data.bars.find((b) => b.bar === 6)!;
    for (const bar of [bar5, bar6]) {
      expect(bar.level).toBe('silent');
      expect(bar.root).toBeNull();
      expect(bar.onsets).toEqual([]);
    }
    // The noise under the playing is the floor (-62 dBFS white noise), within 3 dB.
    expect(Math.abs(data.noiseFloorDb - -62)).toBeLessThanOrEqual(3);
  });

  it('a click inside a break does not split it in two', async () => {
    const tempo = 120;
    const notes = [...eighths(40, 0, 16), ...eighths(40, 24, 32)];
    const sound = synthGuitar({ tempo, notes, beats: 32, drive: 6, cab: true, noiseDb: -62 });
    // A 5 ms burst (a pick touching a string, a cable crackle) at beat 20, mid-break.
    const rnd = seeded(9);
    const at = Math.round(20 * 0.5 * 48000);
    for (let i = 0; i < 240; i++) sound[at + i] = 0.5 * (rnd() * 2 - 1);
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.pauses).toHaveLength(1);
    expect(Math.abs(data.pauses[0]!.start - 16)).toBeLessThanOrEqual(EIGHTH);
    expect(Math.abs(data.pauses[0]!.end - 24)).toBeLessThanOrEqual(EIGHTH);
  });

  it('gives no pause in a take that never goes silent', async () => {
    const tempo = 105;
    // Legato power chords, one per half bar, each ringing into the next.
    const chords = [
      [36, 43, 48],
      [39, 46, 51],
      [41, 48, 53],
      [36, 43, 48],
    ];
    const notes = [];
    for (let b = 0; b < 32; b += 2)
      notes.push({ beat: b, length: 2.05, midi: chords[(b / 2) % 4]! });
    const sound = synthGuitar({ tempo, notes, beats: 32, drive: 10, cab: true, noiseDb: -55 });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.pauses).toEqual([]);
    expect(data.bars.every((b) => b.level !== 'silent')).toBe(true);
  });

  it('counts the silence between two clips of a track as a pause', async () => {
    const tempo = 120;
    const riff = synthGuitar({ tempo, notes: eighths(40, 0, 8), beats: 8, drive: 6 });
    const { data } = await hear(tempo, [
      { sound: riff, start: 0 },
      { sound: riff, start: 16 },
    ]);
    expect(data.start).toBe(0);
    expect(data.end).toBeCloseTo(24, 3);
    expect(data.pauses).toHaveLength(1);
    expect(Math.abs(data.pauses[0]!.start - 8)).toBeLessThanOrEqual(EIGHTH);
    expect(Math.abs(data.pauses[0]!.end - 16)).toBeLessThanOrEqual(EIGHTH);
  });

  it('hears nothing in digital silence', async () => {
    const tempo = 120;
    const { data } = await hear(tempo, [{ sound: new Float32Array(48000 * 8), start: 0 }]);
    expect(data.onsets).toEqual([]);
    expect(data.notes).toEqual([]);
    expect(data.bars.every((b) => b.root === null && b.level === 'silent')).toBe(true);
    expect(data.key.scale).toBe('unclear');
    expect(data.grid.heardTempo).toBeNull();
    expect(data.pauses).toEqual([{ start: 0, end: 16 }]);
  });

  it('hears no notes and no onsets in plain noise', async () => {
    const tempo = 120;
    const sound = synthGuitar({ tempo, notes: [], beats: 16, noiseDb: -30 });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.onsets).toEqual([]);
    expect(data.notes).toEqual([]);
    expect(data.bars.every((b) => b.root === null)).toBe(true);
    expect(data.key.scale).toBe('unclear');
  });
});
