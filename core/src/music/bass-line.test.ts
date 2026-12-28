// The bass line of each style on hand-made hearings: which notes, where, and what may be changed.
import { describe, expect, it } from 'vitest';
import { buildListen, randomListen, seeded } from '../../test/listen-builders.ts';
import type { BarSpec } from '../../test/listen-builders.ts';
import type { ListenData, ListenRiffNote } from '../audio/listen-types.ts';
import type { BassNote } from '../audio/parts-types.ts';
import { BASS_STYLES, bassLine, readsNotes } from './bass-line.ts';
import { bassFromListen } from './bass-writer.ts';
import { timingOf } from './listen-time.ts';
import { HIGHEST, LOWEST, RIFF_HIGHEST } from './riff-bass.ts';

type Played = [beat: number, length: number, midi: number];

const pc = (midi: number) => ((midi % 12) + 12) % 12;
const at = (notes: BassNote[]): Played[] => notes.map((n) => [n.beat, n.length, n.midi]);
const heard = (list: Played[], db = -20): ListenRiffNote[] =>
  list.map(([beat, length, midi]) => ({ beat, length, midi, strength: 0.6, db }));

/** A hearing of `bars` full bars whose notes the test gives itself. */
function hearing(bars: number, riff: Played[], opts: Parameters<typeof buildListen>[1] = {}) {
  const specs: BarSpec[] = Array.from({ length: bars }, () => ({ level: 'medium', root: 40 }));
  return { ...buildListen(specs, opts), riff: heard(riff) };
}

/** Two bars of a riff on E with a chord on G, again and again. */
function riffOf(bars: number): Played[] {
  const out: Played[] = [];
  for (let b = 0; b < bars; b++) {
    const low = b % 2 ? 43 : 40;
    out.push([b * 4, 0.5, low], [b * 4 + 0.5, 0.5, low], [b * 4 + 1, 1, low + 3]);
    out.push([b * 4 + 2, 0.5, low], [b * 4 + 2.5, 0.5, low + 5], [b * 4 + 3, 1, low]);
  }
  return out;
}

describe('bass line: the riff', () => {
  it('plays every note the guitar plays, an octave lower, at the same time', () => {
    const riff = riffOf(8).map(([b, l, m], i): Played => [b + (i % 3) * 0.013, l - 0.05, m]);
    const { notes } = bassLine(hearing(8, riff), { style: 'riff' });
    expect(notes).toHaveLength(riff.length);
    notes.forEach((n, i) => {
      expect(n.beat).toBeCloseTo(riff[i]![0], 5);
      expect(n.length).toBeCloseTo(riff[i]![1], 5);
      expect(n.midi).toBe(riff[i]![2] - 12);
    });
  });

  it('is one voice: a note ends where the next begins', () => {
    const { notes } = bassLine(
      hearing(1, [
        [0, 4, 40],
        [1, 3, 43],
        [2, 1, 45],
      ]),
      { style: 'riff' },
    );
    expect(at(notes)).toEqual([
      [0, 1, 28],
      [1, 1, 31],
      [2, 1, 33],
    ]);
  });

  it('plays a soft note softer than a loud one, and none silent', () => {
    const riff = heard(riffOf(4)).map((n, i) => ({ ...n, db: i % 6 === 1 ? -34 : -18 }));
    const { notes } = bassLine({ ...hearing(4, []), riff }, { style: 'riff' });
    const soft = notes.filter((_, i) => i % 6 === 1);
    const loud = notes.filter((_, i) => i % 6 !== 1);
    expect(Math.max(...soft.map((n) => n.velocity!))).toBeLessThan(
      Math.min(...loud.map((n) => n.velocity!)),
    );
    expect(Math.min(...soft.map((n) => n.velocity!))).toBeGreaterThanOrEqual(45);
  });

  it('takes a line high on the neck down by whole octaves, never breaking it in the middle', () => {
    const high: Played[] = [64, 67, 69, 71, 74, 76, 74, 71].map((m, i) => [i / 2, 0.5, m]);
    const { notes } = bassLine(hearing(1, high), { style: 'riff' });
    const steps = notes.slice(1).map((n, i) => n.midi - notes[i]!.midi);
    expect(steps).toEqual([3, 2, 2, 3, 2, -2, -3]);
    expect(pc(notes[0]!.midi)).toBe(4);
    expect(Math.max(...notes.map((n) => n.midi))).toBeLessThanOrEqual(RIFF_HIGHEST);
  });

  it('stops at the end of what was heard', () => {
    const data = hearing(2, [
      [0, 4, 40],
      [6, 9, 43],
      [8, 1, 45],
    ]);
    const { notes } = bassLine(data, { style: 'riff' });
    expect(at(notes)).toEqual([
      [0, 4, 28],
      [6, 2, 31],
    ]);
  });

  it('writes nothing when no note was clear enough', () => {
    for (const style of ['bassist', 'riff'] as const) {
      expect(bassLine(hearing(2, []), { style }).notes).toEqual([]);
      expect(bassLine({ ...hearing(2, []), riff: undefined }, { style }).notes).toEqual([]);
    }
  });
});

describe('bass line: the bass player', () => {
  it('is the default, and changes only the way into every second bar', () => {
    const data = hearing(16, riffOf(16));
    const plain = bassLine(data, { style: 'riff' }).notes;
    const { notes } = bassLine(data);
    const leads = (beat: number) => beat % 8 >= 6.4;
    const same = (list: BassNote[]) => at(list.filter((n) => !leads(n.beat)));
    expect(same(notes)).toEqual(same(plain));
    const changed = notes.filter((n) => !plain.some((p) => p.beat === n.beat && p.midi === n.midi));
    expect(changed.length).toBeGreaterThan(0);
    // Little: most of the bass stays the riff.
    expect(changed.length / notes.length).toBeLessThan(0.15);
    for (const n of changed) expect(n.length).toBeLessThanOrEqual(0.5);
  });

  it('leads into the next phrase on notes of the key, by half steps where the way is too short', () => {
    // Two bars that end on `from`, then E: the first fuller change comes before bar 5.
    const into = (from: number) => {
      const riff: Played[] = [];
      for (let b = 0; b < 6; b++) for (let i = 0; i < 4; i++) riff.push([b * 4 + i, 1, 40]);
      riff[15]![2] = from;
      return bassLine(hearing(6, riff)).notes.filter((n) => n.beat > 15 && n.beat < 16);
    };
    // A to E in E minor: over G and F#. G to E has one step of the key between, so F# and F.
    expect(into(45).map((n) => [n.beat, n.midi])).toEqual([
      [15.5, 31],
      [15.75, 30],
    ]);
    expect(into(43).map((n) => [n.beat, n.midi])).toEqual([
      [15.5, 30],
      [15.75, 29],
    ]);
  });

  it('keeps the pulse under a chord the guitar only holds', () => {
    const { notes } = bassLine(
      hearing(2, [
        [0, 4, 40],
        [4, 4, 43],
      ]),
    );
    const first = notes.filter((n) => n.beat < 4);
    expect(at(first)).toEqual([
      [0, 1, 28],
      [1, 1, 28],
      [2, 1, 28],
      [3, 0.5, 28],
      [3.5, 0.5, 40],
    ]);
  });

  /** A chord held for `length` beats from `from`, and another one right after it. */
  const held = (from: number, length: number, timeSig: [number, number] = [4, 4]) => {
    const bars = Math.ceil((from + length + 4) / ((timeSig[0] * 4) / timeSig[1]));
    const riff: Played[] = [
      [from, length, 40],
      [from + length, 2, 43],
    ];
    const { notes } = bassLine(hearing(bars, riff, { timeSig }));
    return notes.filter((n) => n.beat < from + length - 1e-3);
  };

  it('strikes on the beats of the song under it, however long the chord is held', () => {
    expect(at(held(0, 2.5))).toEqual([
      [0, 1, 28],
      [1, 1, 28],
      [2, 0.5, 40],
    ]);
    expect(held(0, 3.5).map((n) => [n.beat, n.midi])).toEqual([
      [0, 28],
      [1, 28],
      [2, 28],
      [3, 40],
    ]);
    // It ends a sixteenth before the beat: no half beat there to lead in on.
    expect(held(0, 2.75).map((n) => [n.beat, n.midi])).toEqual([
      [0, 28],
      [1, 28],
      [2, 28],
    ]);
  });

  it('lets a chord that comes in ahead of the beat ring over it', () => {
    expect(held(3.5, 4.5).map((n) => [n.beat, n.midi])).toEqual([
      [3.5, 28],
      [5, 28],
      [6, 28],
      [7, 28],
      [7.5, 40],
    ]);
  });

  it('counts dotted quarters in 6/8 and quarters in 7/8', () => {
    expect(held(0, 3, [6, 8]).map((n) => [n.beat, n.midi])).toEqual([
      [0, 28],
      [1.5, 28],
      [2.5, 40],
    ]);
    expect(held(0, 3.5, [7, 8]).map((n) => [n.beat, n.midi])).toEqual([
      [0, 28],
      [1, 28],
      [2, 28],
      [3, 40],
    ]);
  });

  it('keeps the lean of the playing under a held chord, and the beats of a free player', () => {
    const late = bassLine(
      hearing(3, [
        [0.06, 3.98, 40],
        [4.04, 4, 43],
        [8.05, 2, 40],
      ]),
    ).notes.filter((n) => n.beat < 4);
    [0.06, 1.055, 2.05, 3.045, 3.54].forEach((beat, i) => {
      expect(late[i]!.beat).toBeCloseTo(beat, 2);
    });
    // Beats of 1.2: a chord on the first, the next one four beats later.
    const beats = Array.from({ length: 13 }, (_, i) => i * 1.2);
    const free = hearing(
      4,
      [
        [0, 4.8, 40],
        [4.8, 4.8, 43],
        [9.6, 2, 40],
      ],
      { regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: 100 }, beats }] },
    );
    const own = bassLine(free).notes.filter((n) => n.beat < 4.79);
    [0, 1.2, 2.4, 3.6, 4.2].forEach((beat, i) => expect(own[i]!.beat).toBeCloseTo(beat, 3));
    expect(own).toHaveLength(5);
  });

  it('rings out with the last chord, and with one before a rest', () => {
    const riff: Played[] = [
      [0, 3, 40],
      [8, 7, 43],
    ];
    expect(at(bassLine(hearing(4, riff)).notes)).toEqual([
      [0, 3, 28],
      [8, 7, 31],
    ]);
  });

  it('holds a chord where no beat was heard', () => {
    const riff: Played[] = [
      [0.37, 3, 40],
      [3.37, 3.1, 43],
      [6.47, 1, 45],
    ];
    const data = hearing(2, riff, {
      regions: [{ start: 0, end: 8, grid: { verdict: 'free', heardTempo: null }, beats: [] }],
    });
    expect(bassLine(data).notes.map((n) => n.beat)).toEqual(riff.map(([b]) => b));
  });

  it('leaves the end of a phrase alone where the guitar itself runs into the next one', () => {
    const riff: Played[] = [];
    for (let b = 0; b < 8; b++) {
      riff.push([b * 4, 2, 40]);
      [47, 45, 43, 42].forEach((m, i) => riff.push([b * 4 + 2 + i / 2, 0.5, m]));
    }
    const data = hearing(8, riff);
    const run = (notes: BassNote[]) => at(notes.filter((n) => n.beat % 4 >= 2));
    expect(run(bassLine(data).notes)).toEqual(run(bassLine(data, { style: 'riff' }).notes));
  });
});

describe('bass line: roots', () => {
  it('one long note on each chord, struck again on every bar line', () => {
    const riff: Played[] = [];
    // E for two bars in eighths, then G and A for half a bar each.
    for (let i = 0; i < 16; i++) riff.push([i / 2, 0.48, 40]);
    for (let i = 0; i < 4; i++) riff.push([8 + i / 2, 0.48, 43]);
    for (let i = 0; i < 4; i++) riff.push([10 + i / 2, 0.48, 45]);
    const { notes } = bassLine(hearing(3, riff), { style: 'roots' });
    expect(notes.map((n) => [n.beat, n.midi])).toEqual([
      [0, 28],
      [4, 28],
      [8, 31],
      [10, 33],
    ]);
    expect(notes[0]!.length).toBeGreaterThan(3.9);
    expect(notes[2]!.length).toBeGreaterThan(1.9);
  });

  it('starts with the guitar, also when the first note comes a moment early or late', () => {
    for (const off of [-0.08, 0.06]) {
      const riff: Played[] = [];
      for (let i = 0; i < 8; i++) riff.push([4 + i / 2 + off, 0.45, 40]);
      const { notes } = bassLine(hearing(3, riff), { style: 'roots' });
      expect(notes[0]!.beat).toBeCloseTo(4 + off, 5);
    }
  });

  it('is the chord, not a short note that runs past it', () => {
    const riff: Played[] = [
      [0, 1.5, 40],
      [1.5, 0.25, 43],
      [1.75, 0.25, 45],
      [2, 2, 40],
    ];
    const { notes } = bassLine(hearing(1, riff), { style: 'roots' });
    expect(notes.map((n) => [n.beat, n.midi])).toEqual([[0, 28]]);
  });

  it('strikes again in the middle of a bar that lasts longer than a recorded note', () => {
    const riff: Played[] = [
      [0, 4, 40],
      [4, 4, 40],
    ];
    const roots = (tempo: number) =>
      bassLine(hearing(2, riff, { tempo }), { style: 'roots' }).notes.map((n) => n.beat);
    expect(roots(120)).toEqual([0, 4]);
    // A bar of 5.3 s: the recorded note is over after four of them.
    expect(roots(45)).toEqual([0, 2, 4, 6]);
  });

  it('strikes a long chord again also where the bar has no halves', () => {
    // A bar of 7.5 s in 5/4: a recorded note rings for four of them.
    const data = hearing(1, [[0, 5, 40]], { tempo: 40, timeSig: [5, 4] });
    const { notes } = bassLine(data, { style: 'roots' });
    expect(at(notes)).toEqual([
      [0, 2, 28],
      [2, 2, 28],
      [4, 1, 28],
    ]);
  });

  it('rests with the guitar', () => {
    const { notes } = bassLine(
      hearing(2, [
        [0, 0.5, 40],
        [3, 0.5, 40],
        [4, 0.4, 40],
        [5.75, 0.25, 40],
      ]),
      { style: 'roots' },
    );
    expect(at(notes)).toEqual([
      [0, 0.5, 28],
      [3, 0.5, 28],
      [4, expect.closeTo(0.4, 6), 28],
      [5.75, 0.25, 28],
    ]);
  });

  it('plays the root of a bar once where two recordings meet in it', () => {
    const riff: Played[] = [
      [0, 1, 40],
      [1.12, 1, 43],
      [2.12, 1.88, 43],
    ];
    // The second one is played 60 ms late.
    const late = { start: 1, end: 4, grid: { verdict: 'shifted' as const, offsetMs: 60 } };
    const data = hearing(1, riff, { regions: [{ start: 0, end: 1, grid: {} }, late] });
    const { notes } = bassLine(data, { style: 'roots' });
    expect(notes.map((n) => [n.midi, Math.round(n.beat * 100) / 100])).toEqual([
      [28, 0],
      [31, 1.12],
    ]);
  });

  it('takes the roots of the summary when no note was clear enough', () => {
    const data = { ...hearing(4, []), riff: [] };
    const old = bassFromListen(data, { style: 'roots' });
    expect(old.notes.length).toBeGreaterThan(0);
    expect(bassLine(data, { style: 'roots' }).notes).toEqual(old.notes);
  });
});

describe('bass line: the styles that follow the roots', () => {
  it('are the writer of before, moved by what `transpose` adds to an octave', () => {
    const data = hearing(4, riffOf(4));
    for (const style of ['follow', 'eighths'] as const) {
      const before = bassFromListen(data, { style }).notes;
      expect(bassLine(data, { style }).notes).toEqual(before);
      const higher = bassLine(data, { style, transpose: -7 }).notes;
      expect(higher.map((n) => n.midi)).toEqual(before.map((n) => n.midi + 5));
      expect(bassLine(data, { style, feel: 'grid' }).notes).toEqual(before);
    }
  });

  it('give the root as it was played when that is asked for', () => {
    // E3: without a number the bass takes it down to its own octave.
    const specs: BarSpec[] = [{ level: 'medium', root: 52 }];
    const data = { ...buildListen(specs), riff: [] };
    for (const style of ['follow', 'eighths', 'roots'] as const) {
      const midis = (transpose?: number) => [
        ...new Set(bassLine(data, { style, transpose }).notes.map((n) => n.midi)),
      ];
      expect(midis()).toEqual([28]);
      expect(midis(0)).toEqual([52]);
      expect(midis(-12)).toEqual([40]);
    }
  });
});

describe('bass line: other pitches', () => {
  it('moves the whole line by the semitones asked for', () => {
    const data = hearing(2, riffOf(2));
    const base = bassLine(data, { style: 'riff' }).notes.map((n) => n.midi);
    const moved = bassLine(data, { style: 'riff', transpose: -10 }).notes.map((n) => n.midi);
    expect(moved).toEqual(base.map((m) => m + 2));
  });

  it('gives exactly what was asked for, as long as the bass has the notes', () => {
    // B2 D3 E3 and an octave over it: without a number they go down to where a bass plays them.
    const riff: Played[] = [47, 50, 52, 50].map((m, i) => [i, 0.9, m]);
    const midis = (transpose?: number) =>
      bassLine(hearing(1, riff), { style: 'riff', transpose }).notes.map((n) => n.midi);
    expect(midis(0)).toEqual([47, 50, 52, 50]);
    expect(midis(5)).toEqual([52, 55, 57, 55]);
    expect(midis(12)).toEqual([59, 62, 64, 62]);
    expect(midis(-12)).toEqual([35, 38, 40, 38]);
  });

  it('moves a whole phrase by octaves when notes of it would leave the bass, and counts it', () => {
    const riff: Played[] = [40, 43, 45, 47].map((m, i) => [i, 0.9, m]);
    const line = (transpose?: number) => bassLine(hearing(1, riff), { style: 'riff', transpose });
    // E0 G0 A0 B0: the two lowest alone an octave up would be another melody.
    expect(line(-24).notes.map((n) => n.midi)).toEqual([28, 31, 33, 35]);
    expect(line(-24).folded).toBe(4);
    expect(line(-12).folded).toBe(0);
    expect(line().folded).toBe(0);
  });

  it('keeps the name of a note that would leave the bass', () => {
    for (const transpose of [-36, -24, 0, 12]) {
      for (const style of BASS_STYLES) {
        for (const n of bassLine(hearing(4, riffOf(4)), { style, transpose }).notes) {
          expect(n.midi).toBeGreaterThanOrEqual(LOWEST);
          expect(n.midi).toBeLessThanOrEqual(HIGHEST);
        }
      }
      const { notes } = bassLine(hearing(2, riffOf(2)), { style: 'riff', transpose });
      expect(notes.map((n) => pc(n.midi))).toEqual(riffOf(2).map(([, , m]) => pc(m + transpose)));
    }
  });
});

describe('bass line: on the grid', () => {
  const late = (list: Played[], by: (i: number) => number) =>
    list.map(([b, l, m], i): Played => [b + by(i), l, m]);
  const onSixteenths = (notes: BassNote[], shift = 0) =>
    notes.every((n) => Math.abs((n.beat - shift) * 4 - Math.round((n.beat - shift) * 4)) < 1e-6);

  it('puts every note on the sixteenth it was meant for', () => {
    const riff = late(riffOf(4), (i) => [0.03, -0.04, 0.05, 0.01][i % 4]!).map(
      ([b, l, m]): Played => [Math.max(0, b), l, m],
    );
    const { notes } = bassLine(hearing(4, riff), { style: 'riff', feel: 'grid' });
    expect(notes.map((n) => [n.beat, n.midi])).toEqual(riffOf(4).map(([b, , m]) => [b, m - 12]));
  });

  it('stays where the guitar plays without it', () => {
    const riff = late(riffOf(4), () => 0.05);
    const { notes } = bassLine(hearing(4, riff), { style: 'riff' });
    expect(notes[0]!.beat).toBeCloseTo(0.05, 5);
  });

  it('hears triplets as triplets', () => {
    const riff: Played[] = [];
    for (let i = 0; i < 24; i++) riff.push([i / 3 + (i % 2 ? 0.02 : -0.01), 0.3, 40 + (i % 3)]);
    riff[0]![0] = 0;
    const { notes } = bassLine(hearing(2, riff), { style: 'riff', feel: 'grid' });
    notes.forEach((n, i) => expect(n.beat).toBeCloseTo(i / 3, 5));
  });

  it('takes off the lean of a take that sits next to the beat', () => {
    // 60 ms late at 120 bpm = 0.12 beats.
    const riff = late(riffOf(4), () => 0.12);
    const data = hearing(4, riff, {
      regions: [{ start: 0, end: 16, grid: { verdict: 'shifted', offsetMs: 60 }, shift: 0.12 }],
    });
    const { notes } = bassLine(data, { style: 'riff', feel: 'grid' });
    expect(onSixteenths(notes)).toBe(true);
    expect(notes[0]!.beat).toBe(0);
  });

  it('follows the beats of a player who does not play to the song', () => {
    const beats = Array.from({ length: 13 }, (_, i) => 0.3 + i * 1.18);
    const riff = beats.map((b, i): Played => [b + (i % 2 ? 0.04 : -0.03), 0.9, 40]);
    const data = hearing(4, riff, {
      regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: 102 }, beats }],
    });
    const { notes } = bassLine(data, { style: 'riff', feel: 'grid' });
    expect(notes).toHaveLength(beats.length);
    notes.forEach((n, i) => expect(n.beat).toBeCloseTo(beats[i]!, 3));
  });

  it('leaves the notes alone where no beat was heard', () => {
    const riff: Played[] = [
      [0.37, 1, 40],
      [2.91, 1, 43],
      [5.13, 1, 45],
    ];
    const data = hearing(2, riff, {
      regions: [{ start: 0, end: 8, grid: { verdict: 'free', heardTempo: null }, beats: [] }],
    });
    const { notes } = bassLine(data, { style: 'riff', feel: 'grid' });
    expect(notes.map((n) => n.beat)).toEqual(riff.map(([b]) => b));
  });
});

describe('bass line: whatever was heard', () => {
  function expectWellFormed(notes: BassNote[], data: ListenData): void {
    notes.forEach((n, i) => {
      expect(Number.isInteger(n.midi)).toBe(true);
      expect(n.midi).toBeGreaterThanOrEqual(LOWEST);
      expect(n.midi).toBeLessThanOrEqual(HIGHEST);
      expect(Number.isInteger(n.velocity) && n.velocity! >= 1 && n.velocity! <= 127).toBe(true);
      expect(n.length).toBeGreaterThan(0);
      expect(n.beat).toBeGreaterThanOrEqual(data.start - 1e-6);
      expect(n.beat + n.length).toBeLessThanOrEqual(data.end + 1e-6);
      const next = notes[i + 1];
      // Beats and lengths are kept to a millionth, each rounded on its own.
      if (next) expect(n.beat + n.length).toBeLessThanOrEqual(next.beat + 2e-6);
    });
  }

  it('gives one voice in the range of a bass, for every style and feel', () => {
    for (let seed = 1; seed <= 120; seed++) {
      const data = randomListen(seeded(seed));
      for (const style of BASS_STYLES) {
        for (const feel of ['player', 'grid'] as const) {
          const line = bassLine(data, { style, feel });
          expectWellFormed(line.notes, data);
          expect(line.start).toBe(data.start);
          expect(line.end).toBe(data.end);
        }
      }
    }
  });

  it('names the bars it leaves empty', () => {
    const riff = riffOf(8).filter(([b]) => b < 8 || b >= 16);
    const { rests } = bassLine(hearing(8, riff), { style: 'riff' });
    expect(rests).toEqual([{ start: 8, end: 16 }]);
  });

  it('names a bar once, also where the recordings leave it out or meet in it', () => {
    const riff = riffOf(8).filter(([b]) => b < 8 || b >= 20);
    const grid = { verdict: 'on-grid' } as const;
    // One take ends in the middle of bar 5 where the next one begins; then nothing between two.
    for (const regions of [
      [
        { start: 0, end: 18, grid },
        { start: 18, end: 32, grid },
      ],
      [
        { start: 0, end: 8, grid },
        { start: 20, end: 32, grid },
      ],
    ])
      expect(bassLine(hearing(8, riff, { regions }), { style: 'riff' }).rests).toEqual([
        { start: 8, end: 20 },
      ]);
  });

  it('knows which styles need every note read', () => {
    expect(BASS_STYLES.filter(readsNotes)).toEqual(['bassist', 'riff', 'roots']);
    expect(timingOf(hearing(1, [])).bars).toHaveLength(1);
  });
});
