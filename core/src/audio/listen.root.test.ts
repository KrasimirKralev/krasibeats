// The root line: the lowest strong pitch per bar, as a bass would play it. The made sound puts the
// classic traps in the signal on purpose: a weak fundamental under distortion and a cabinet (the
// octave trap: the second harmonic is louder than the note), power chords distorted as one sum
// (the fifth trap, plus the real difference tone an octave below), a down-tuned B1, +30 cents.
// Pass mark: the exact MIDI note per bar, except where a test says the pitch class is the claim.
import { describe, expect, it } from 'vitest';
import { synthGuitar } from './listen-synth.ts';
import type { SynthNote } from './listen-synth.ts';
import { hear } from './listen-testkit.ts';
import type { ListenData } from './listen-types.ts';

/** One bar per entry: four quarter notes of it (single note or chord). */
function barsOf(entries: (number | number[])[], beatsPerBar = 4): SynthNote[] {
  const notes: SynthNote[] = [];
  entries.forEach((midi, i) => {
    for (let q = 0; q < beatsPerBar; q++) {
      notes.push({ beat: i * beatsPerBar + q, length: 0.9, midi });
    }
  });
  return notes;
}

const roots = (data: ListenData) => data.bars.map((b) => b.root);

describe('root line', () => {
  it('hears single notes with a weak fundamental at their own pitch, not an octave up', async () => {
    const tempo = 120;
    const midis = [40, 45, 50, 43, 38, 47]; // E2 A2 D3 G2 D2 B2
    const sound = synthGuitar({
      tempo,
      notes: barsOf(midis),
      drive: 6,
      cab: true,
      fundamental: 0.3,
      noiseDb: -70,
    });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(roots(data).slice(0, midis.length)).toEqual(midis);
  });

  it('hears distorted power chords on their root, never the fifth', async () => {
    const tempo = 120;
    const chords = [
      [36, 43, 48], // C2 G2 C3
      [41, 48, 53], // F2 C3 F3
      [43, 50, 55], // G2 D3 G3
      [39, 46, 51], // D#2 A#2 D#3
      [40, 47], // E2 B2
      [38, 45], // D2 A2
    ];
    const sound = synthGuitar({ tempo, notes: barsOf(chords), drive: 10, cab: true, noiseDb: -65 });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(roots(data).slice(0, chords.length)).toEqual(chords.map((c) => c[0]));
  });

  it('keeps the pitch class of a power chord higher up (its difference tone sits an octave below)', async () => {
    const tempo = 120;
    const chords = [
      [48, 55], // C3 G3: G3 - C3 makes a real 65 Hz tone (C2) in the distortion
      [53, 60], // F3 C4
      [50, 57], // D3 A3
    ];
    const sound = synthGuitar({ tempo, notes: barsOf(chords), drive: 10, cab: true });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    const got = roots(data).slice(0, chords.length);
    // For these the claim is the pitch class; the octave may be the root's
    // or the difference tone's, never the fifth's class.
    expect(got.map((m) => (m === null ? null : m % 12))).toEqual(chords.map((c) => c[0]! % 12));
    for (let i = 0; i < chords.length; i++) {
      expect([chords[i]![0], chords[i]![0]! - 12]).toContain(got[i]);
    }
  });

  it('reaches a down-tuned B1', async () => {
    const tempo = 140;
    const midis = [35, 36, 38, 35, 41, 35]; // B1 C2 D2 B1 F2 B1
    const sound = synthGuitar({ tempo, notes: barsOf(midis), drive: 8, cab: true });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(roots(data).slice(0, midis.length)).toEqual(midis);
  });

  it('reports +30 cents of detune and names the notes after correcting for it', async () => {
    const tempo = 120;
    const midis = [40, 43, 45, 40, 47, 45];
    const sound = synthGuitar({
      tempo,
      notes: barsOf(midis),
      drive: 8,
      cab: true,
      detuneCents: 30,
    });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(Math.abs(data.tuningCents - 30)).toBeLessThanOrEqual(5);
    expect(roots(data).slice(0, midis.length)).toEqual(midis);
  });

  it('reports -40 cents too (closer to the next note down than to A440)', async () => {
    const tempo = 120;
    const midis = [41, 43, 46, 41];
    const sound = synthGuitar({ tempo, notes: barsOf(midis), drive: 6, detuneCents: -40 });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(Math.abs(data.tuningCents - -40)).toBeLessThanOrEqual(5);
    expect(roots(data).slice(0, midis.length)).toEqual(midis);
  });

  it('finds where the root changes inside a bar', async () => {
    const tempo = 100;
    const notes: SynthNote[] = [];
    for (let bar = 0; bar < 4; bar++) {
      notes.push({ beat: bar * 4, length: 1.9, midi: [36, 43] });
      notes.push({ beat: bar * 4 + 2, length: 0.9, midi: [41, 48] });
      notes.push({ beat: bar * 4 + 3, length: 0.9, midi: [39, 46] });
    }
    const sound = synthGuitar({ tempo, notes, drive: 9, cab: true });
    const { data } = await hear(tempo, [{ sound, start: 0 }]);
    for (const bar of data.bars.slice(0, 4)) {
      expect(bar.root).toBe(36);
      expect(bar.roots.map((r) => r.midi)).toEqual([36, 41, 39]);
      const at = bar.roots.map((r) => r.beat - bar.start);
      expect(Math.abs(at[0]!)).toBeLessThanOrEqual(0.125);
      expect(Math.abs(at[1]! - 2)).toBeLessThanOrEqual(0.125);
      expect(Math.abs(at[2]! - 3)).toBeLessThanOrEqual(0.125);
    }
    // The root line holds the same changes as notes.
    const first = data.notes.slice(0, 3).map((n) => n.midi);
    expect(first).toEqual([36, 41, 39]);
  });

  it('holds the root of power chords across drive, cabinet and random phases', async () => {
    const tempo = 120;
    const chords = [
      [35, 42, 47], // B1 F#2 B2 (down-tuned)
      [36, 43, 48],
      [41, 48, 53],
      [43, 50, 55],
      [40, 47],
      [46, 53, 58], // A#2 F3 A#3: its difference tone A#1 (58 Hz) is inside the search range
    ];
    const misses: string[] = [];
    for (const drive of [3, 8, 14]) {
      for (const cab of [true, false]) {
        for (const seed of [2, 3]) {
          const sound = synthGuitar({
            tempo,
            notes: barsOf(chords),
            drive,
            cab,
            seed,
            noiseDb: -60,
          });
          const { data } = await hear(tempo, [{ sound, start: 0 }]);
          const got = roots(data).slice(0, chords.length);
          const ok = chords.every((c, i) =>
            // Exact below A#2; from A#2 up the root or the difference tone an octave down.
            c[0]! < 46 ? got[i] === c[0] : got[i] === c[0] || got[i] === c[0]! - 12,
          );
          if (!ok) misses.push(`drive ${drive} cab ${cab} seed ${seed}: ${got.join()}`);
        }
      }
    }
    // Pass mark: every bar of all 12 variants (72 bars).
    expect(misses).toEqual([]);
  });

  it('holds single notes across clean and driven sound, weak fundamentals and phases', async () => {
    const tempo = 120;
    const midis = [35, 38, 40, 43, 45, 47, 50, 52]; // B1 D2 E2 G2 A2 B2 D3 E3
    const misses: string[] = [];
    for (const drive of [0, 6, 14]) {
      for (const fundamental of [1, 0.25]) {
        for (const seed of [4, 5]) {
          const sound = synthGuitar({
            tempo,
            notes: barsOf(midis),
            drive,
            cab: true,
            fundamental,
            seed,
            noiseDb: -60,
          });
          const { data } = await hear(tempo, [{ sound, start: 0 }]);
          const got = roots(data).slice(0, midis.length);
          if (got.join() !== midis.join()) {
            misses.push(`drive ${drive} fundamental ${fundamental} seed ${seed}: ${got.join()}`);
          }
        }
      }
    }
    // Pass mark: every bar of all 12 variants (96 bars) on the exact note.
    expect(misses).toEqual([]);
  });
});
