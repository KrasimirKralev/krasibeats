// The playing read note by note, on made guitars whose notes the test knows: chords through an amp
// with a weak fundamental, palm mutes, gallops, runs, a line high on the neck, a detuned guitar.
// Pass mark: nine notes in ten at the right pitch (the lowest string struck) within 50 ms.
import { describe, expect, it } from 'vitest';
import { synthGuitar } from './listen-synth.ts';
import type { SynthNote, SynthOptions } from './listen-synth.ts';
import { hear } from './listen-testkit.ts';
import type { ListenRiffNote } from './listen-types.ts';

/** [midi or null for a rest, beats], one after another. */
type Step = [midi: number | null, beats: number];

const times = (steps: Step[], n: number): Step[] => Array.from({ length: n }, () => steps).flat();
const power = (midi: number) => [midi, midi + 7, midi + 12];

/** `fill`: how much of its place a note sounds (a palm mute is short). */
function line(steps: Step[], fill = 0.95, chord: (m: number) => number | number[] = (m) => m) {
  const notes: SynthNote[] = [];
  let beat = 0;
  for (const [midi, length] of steps) {
    if (midi !== null) notes.push({ beat, length: length * fill, midi: chord(midi) });
    beat += length;
  }
  return notes;
}

const METAL = { drive: 10, cab: true, noiseDb: -60 };
const CRUNCH = { drive: 3, cab: true };

const lowest = (n: SynthNote) => (Array.isArray(n.midi) ? Math.min(...n.midi) : n.midi);

/** Share of the notes that are right, of those played and those read (F1). */
function score(read: ListenRiffNote[], played: SynthNote[], tempo: number): number {
  const near = (0.05 * tempo) / 60;
  const left = played.map((n) => ({ beat: n.beat, midi: lowest(n) }));
  let right = 0;
  for (const n of read) {
    const i = left.findIndex((p) => Math.abs(p.beat - n.beat) <= near && p.midi === n.midi);
    if (i < 0) continue;
    left.splice(i, 1);
    right++;
  }
  return (2 * right) / (read.length + played.length);
}

async function read(tempo: number, notes: SynthNote[], how: Partial<SynthOptions>, riff = true) {
  const sound = synthGuitar({ tempo, notes, jitterMs: 6, rolloff: 1.1, seed: 7, ...how });
  const { data } = await hear(tempo, [{ sound, start: 0 }], { riff });
  return data;
}

const CASES: [string, number, SynthNote[], Partial<SynthOptions>][] = [
  [
    'power chords on a guitar tuned down',
    128,
    line(
      times(
        [
          [36, 0.5],
          [36, 0.5],
          [39, 1],
          [36, 0.5],
          [36, 0.5],
          [41, 1],
        ],
        4,
      ),
      0.95,
      power,
    ),
    METAL,
  ],
  [
    'palm mutes with ringing chords between them',
    120,
    line(
      times(
        [
          [40, 0.5],
          [40, 0.5],
          [40, 0.5],
          [43, 0.5],
          [40, 0.5],
          [40, 0.5],
          [45, 1],
        ],
        4,
      ),
      0.5,
    ),
    METAL,
  ],
  [
    'a gallop',
    110,
    line(
      times(
        [
          [40, 0.5],
          [40, 0.25],
          [40, 0.25],
          [43, 0.5],
          [43, 0.25],
          [43, 0.25],
        ],
        6,
      ),
      0.8,
    ),
    CRUNCH,
  ],
  [
    'a run in sixteenths',
    100,
    line(
      times(
        [
          [45, 0.25],
          [48, 0.25],
          [50, 0.25],
          [52, 0.25],
          [55, 0.25],
          [52, 0.25],
          [50, 0.5],
        ],
        6,
      ),
    ),
    { drive: 0 },
  ],
  [
    'single notes high on the neck',
    128,
    line(
      times(
        [
          [64, 0.5],
          [67, 0.5],
          [69, 0.5],
          [71, 0.5],
          [74, 1],
          [71, 0.5],
          [69, 0.5],
        ],
        4,
      ),
    ),
    CRUNCH,
  ],
  [
    'long chords in drop B',
    90,
    line(
      [
        [35, 4],
        [40, 4],
        [38, 2],
        [42, 2],
        [35, 4],
      ],
      0.98,
      power,
    ),
    METAL,
  ],
  [
    'a guitar 30 cents over the tuning fork',
    120,
    line(
      times(
        [
          [40, 0.5],
          [43, 0.5],
          [45, 1],
          [40, 0.5],
          [47, 0.5],
          [45, 1],
        ],
        4,
      ),
    ),
    { ...CRUNCH, detuneCents: 30 },
  ],
];

describe('the playing, note by note', () => {
  it.each(CASES)('%s', async (_name, tempo, notes, how) => {
    const { riff } = await read(tempo, notes, how);
    expect(riff!.length).toBeGreaterThan(0);
    const got = score(riff!, notes, tempo);
    expect(got, `${(100 * got).toFixed(0)} % right`).toBeGreaterThanOrEqual(0.9);
  });

  it('reads an open chord with drive as its lowest string, not as the hum of the amp under it', async () => {
    // Both ways to hold a G: their top strings hum a fourth under the root, at D2.
    for (const strings of [
      [43, 47, 50, 55, 59, 67],
      [43, 47, 50, 55, 62, 67],
    ]) {
      const struck = Array.from({ length: 12 }, (_, i) => (i < 8 ? i : 8 + 2 * (i - 8)));
      const notes = struck.flatMap((beat, i) =>
        strings.map((midi, s) => {
          const length = (i < 8 ? 0.93 : 1.9) - s * 0.02;
          return { beat: beat + s * 0.02, length, midi, velocity: 0.35 };
        }),
      );
      for (const drive of [3, 10]) {
        const { riff } = await read(100, notes, { drive, cab: true, beats: 16 });
        expect(riff!.length).toBeGreaterThanOrEqual(12);
        expect(riff!.filter((n) => n.midi % 12 !== 7).length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('gives the notes one after another, each with a length and a level', async () => {
    const [, tempo, notes, how] = CASES[0]!;
    const { riff } = await read(tempo, notes, how);
    riff!.forEach((n, i) => {
      expect(n.length).toBeGreaterThan(0);
      expect(n.db).toBeLessThanOrEqual(0);
      expect(n.strength).toBeGreaterThanOrEqual(0);
      // Kept to a thousandth of a beat, each on its own.
      const next = riff![i + 1];
      if (next) expect(n.beat + n.length).toBeLessThanOrEqual(next.beat + 0.0021);
    });
  });

  it('reads nothing where nothing is played, and says nothing unless asked', async () => {
    const [, tempo, notes, how] = CASES[0]!;
    expect((await read(tempo, notes, how, false)).riff).toBeUndefined();
    const some = notes.filter((n) => n.beat < 4 || n.beat >= 12);
    const { riff } = await read(tempo, some, how);
    expect(riff!.filter((n) => n.beat > 4.2 && n.beat < 11.8)).toEqual([]);
  });
});
