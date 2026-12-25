// The bass writer on hand-made ListenData: the roots, folded into bass range, rests in the pauses.
import { describe, expect, it } from 'vitest';
import { buildListen, jittered, randomListen, RIFF, seeded } from '../../test/listen-builders.ts';
import type { BarSpec } from '../../test/listen-builders.ts';
import type { ListenData } from '../audio/listen-types.ts';
import type { BassNote } from '../audio/parts-types.ts';
import { bassFromListen } from './bass-writer.ts';
import { inSpans, timingOf } from './listen-time.ts';

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const pc = (midi: number) => ((midi % 12) + 12) % 12;
const starts = (notes: BassNote[]) => notes.map((n) => n.beat);
const within = (notes: BassNote[], start: number, end: number) =>
  notes.filter((n) => n.beat >= start - 1e-9 && n.beat < end - 1e-9);

/** Bars 1-8 medium riff (E, A, G, E→B inside bar 8), a two-bar break, then 11-16. */
function song(): ListenData {
  const specs: BarSpec[] = [
    ...Array.from({ length: 4 }, () => ({ level: 'medium' as const, root: 40 })),
    { level: 'medium', root: 45 },
    { level: 'medium', root: 45 },
    { level: 'medium', root: 43 },
    { level: 'medium', root: 40, changes: [[2, 47]] },
    { level: 'pause', root: null },
    { level: 'pause', root: null },
    { level: 'loud', root: 40 },
    { level: 'loud', root: 40 },
    { level: 'loud', root: 43 },
    { level: 'loud', root: 45 },
    { level: 'quiet', root: 40 },
    { level: 'quiet', root: 40 },
  ];
  return buildListen(specs);
}

/** What the bar (and its changes) says the root is at a beat. */
function heardRoot(data: ListenData, beat: number): number | null {
  const bar = data.bars.find((b) => beat >= b.start - 1e-9 && beat < b.start + 4 - 1e-9);
  if (!bar) return null;
  let root = bar.root;
  for (const r of bar.roots) if (r.beat <= beat + 1e-9) root = r.midi;
  return root;
}

function expectWellFormed(notes: BassNote[], data: ListenData): void {
  const rests = timingOf(data).rests;
  notes.forEach((n, i) => {
    expect(Number.isInteger(n.midi) && n.midi >= 24 && n.midi <= 67).toBe(true);
    expect(Number.isInteger(n.velocity) && n.velocity! >= 1 && n.velocity! <= 127).toBe(true);
    expect(n.length).toBeGreaterThan(0);
    expect(n.beat).toBeGreaterThanOrEqual(data.start - 1e-9);
    expect(n.beat + n.length).toBeLessThanOrEqual(data.end + 1e-9);
    expect(inSpans(n.beat, rests)).toBe(false);
    for (const r of rests) {
      if (n.beat < r.start) expect(n.beat + n.length).toBeLessThanOrEqual(r.start + 1e-9);
    }
    const next = notes[i + 1];
    if (next) expect(n.beat + n.length).toBeLessThanOrEqual(next.beat + 1e-9);
  });
}

describe('bass writer: the heard roots', () => {
  it('plays the heard root of every bar, and the change inside bar 8', () => {
    const data = song();
    const { notes } = bassFromListen(data);
    expect(notes.length).toBeGreaterThan(80);
    for (const n of notes) expect(pc(n.midi)).toBe(pc(heardRoot(data, n.beat)!));
    expect(within(notes, 28, 30).every((n) => pc(n.midi) === 4)).toBe(true);
    expect(within(notes, 30, 32).every((n) => pc(n.midi) === 11)).toBe(true);
    expectWellFormed(notes, data);
  });

  it('folds standard-tuning roots into E1..D#2', () => {
    const line = bassFromListen(song());
    expect(line.floor).toBe(28);
    for (const n of line.notes) expect(n.midi >= 28 && n.midi < 40).toBe(true);
    expect(line.notes[0]!.midi).toBe(28);
  });

  it('goes lower when the guitar is tuned down (C2 is the lowest root: the bass reaches C1)', () => {
    const specs: BarSpec[] = [
      { level: 'medium', root: 36 },
      { level: 'medium', root: 39 },
      { level: 'medium', root: 43 },
    ];
    const line = bassFromListen(buildListen(specs));
    expect(line.floor).toBe(24);
    expect(within(line.notes, 0, 4).every((n) => n.midi === 24)).toBe(true);
    expect(within(line.notes, 4, 8).every((n) => n.midi === 27)).toBe(true);
    expect(within(line.notes, 8, 12).every((n) => n.midi === 31)).toBe(true);
    // B1 (tuned to B) would need B0: the bass stops at C1, the B lands an octave up.
    const low = bassFromListen(buildListen([{ level: 'medium', root: 35 }]));
    expect(low.floor).toBe(24);
    expect(low.notes.every((n) => n.midi === 35)).toBe(true);
  });

  it('a bar with no clear root keeps the last root while the playing goes on, and rests after a pause', () => {
    const specs: BarSpec[] = [
      { level: 'medium', root: 45 },
      { level: 'medium', root: null },
      { level: 'pause', root: null },
      { level: 'medium', root: null },
      { level: 'medium', root: 40 },
    ];
    const { notes } = bassFromListen(buildListen(specs));
    expect(within(notes, 4, 8).length).toBeGreaterThan(3);
    expect(within(notes, 4, 8).every((n) => pc(n.midi) === 9)).toBe(true);
    expect(within(notes, 12, 16)).toEqual([]);
    expect(within(notes, 16, 20).every((n) => pc(n.midi) === 4)).toBe(true);
  });
});

describe('bass writer: rhythm and rests', () => {
  it('follow: a note on each onset, none in the break, none running into it', () => {
    const data = song();
    const { notes } = bassFromListen(data);
    const heard = data.onsets.map((o) => o.beat);
    expect(starts(notes)).toEqual(heard);
    expect(within(notes, 32, 40)).toEqual([]);
    const lastBefore = within(notes, 0, 32).at(-1)!;
    expect(lastBefore.beat + lastBefore.length).toBeLessThanOrEqual(32);
    expectWellFormed(notes, data);
  });

  it('roots: one long note per bar and one at the root change', () => {
    const data = song();
    const { notes } = bassFromListen(data, { style: 'roots' });
    const bars = [0, 4, 8, 12, 16, 20, 24, 28, 30, 40, 44, 48, 52, 56, 60];
    expect(starts(notes)).toEqual(bars);
    expect(notes[0]!.length).toBeGreaterThan(3.5);
    expectWellFormed(notes, data);
  });

  it('eighths: straight eighths wherever there is playing', () => {
    const data = song();
    const { notes } = bassFromListen(data, { style: 'eighths' });
    const expected: number[] = [];
    for (let b = 0; b < 64; b += 0.5) if (b < 32 || b >= 40) expected.push(b);
    expect(starts(notes)).toEqual(expected);
    for (const n of notes) expect(n.length).toBeLessThanOrEqual(0.5);
    expectWellFormed(notes, data);
  });

  it('a loud bar with no onsets is a ringing chord: the bass rests there too', () => {
    const specs: BarSpec[] = [
      { level: 'loud', root: 40 },
      { level: 'loud', root: 40, onsets: [[0, 1]] },
      { level: 'loud', root: 40, onsets: [] },
      { level: 'loud', root: 43 },
    ];
    const data = buildListen(specs);
    const { notes } = bassFromListen(data);
    expect(within(notes, 8, 12)).toEqual([]);
    expect(within(notes, 12, 16)[0]!.beat).toBe(12);
    expectWellFormed(notes, data);
  });

  it('a span that does not start at the song start', () => {
    const specs: BarSpec[] = [
      { level: 'medium', root: 40 },
      { level: 'medium', root: 43 },
    ];
    const at0 = bassFromListen(buildListen(specs));
    const at16 = bassFromListen(buildListen(specs, { firstBeat: 16 }));
    expect(at16.notes.map((n) => ({ ...n, beat: n.beat - 16 }))).toEqual(at0.notes);
  });
});

describe('bass writer: each region decides by itself (amendment 1)', () => {
  const riff = (n: number, root = 40): BarSpec[] =>
    Array.from({ length: n }, () => ({ level: 'medium' as const, root }));

  it('shifted: notes on the onsets read on the grid', () => {
    const data = buildListen(riff(2), {
      regions: [{ start: 0, end: 8, grid: { verdict: 'shifted', offsetMs: -40 }, shift: -0.08 }],
    });
    const { notes } = bassFromListen(data);
    const expected = data.onsets.map((o) => o.beat + 0.08).filter((b) => b < 8 - 1e-9);
    expect(starts(notes).length).toBe(expected.length);
    starts(notes).forEach((b, i) => expect(near(b, expected[i]!, 1e-9)).toBe(true));
  });

  it('free with heard beats: eighths on the heard beats, roots from the root line', () => {
    const beats = Array.from({ length: 7 }, (_, i) => 0.3 + i * 1.1);
    const data = buildListen(riff(2), {
      regions: [{ start: 0, end: 8, grid: { verdict: 'free', heardTempo: 109 }, beats }],
    });
    // The root line says A for the second half, though the song-grid bar 2 says E.
    data.notes = [
      { beat: 0, length: 4.5, midi: 40, confidence: 0.9 },
      { beat: 4.5, length: 3.5, midi: 45, confidence: 0.9 },
    ];
    const { notes } = bassFromListen(data, { style: 'eighths' });
    const ext = [...beats, beats.at(-1)! + 1.1];
    expect(notes.length).toBeGreaterThan(10);
    // It comes in with the first note (beat 0) on the nearest sixteenth of the heard beats (0.3
    // minus a quarter of 1.1), then plays their eighths.
    expect(notes[0]!.beat).toBeCloseTo(0.025, 9);
    for (const n of notes.slice(1)) {
      const onBeat = beats.some((b) => near(b, n.beat));
      const between = ext.some((b, i) => i > 0 && near((ext[i - 1]! + b) / 2, n.beat));
      expect(onBeat || between).toBe(true);
      expect(pc(n.midi)).toBe(n.beat < 4.5 ? 4 : 9);
    }
  });

  it('free with no pulse: the heard notes at their own times', () => {
    const data = buildListen(riff(2), {
      regions: [{ start: 0, end: 8, grid: { verdict: 'free', heardTempo: null } }],
    });
    data.beats = [];
    data.notes = [
      { beat: 0.13, length: 2.4, midi: 40, confidence: 0.9 },
      { beat: 2.71, length: 1.9, midi: 43, confidence: 0.9 },
      { beat: 5.02, length: 2.5, midi: 45, confidence: 0.9 },
    ];
    for (const style of ['follow', 'roots', 'eighths'] as const) {
      const { notes } = bassFromListen(data, { style });
      expect(starts(notes)).toEqual([0.13, 2.71, 5.02]);
      expect(notes.map((n) => pc(n.midi))).toEqual([4, 7, 9]);
      expect(notes[0]!.length).toBeLessThanOrEqual(2.4);
    }
  });
});

describe('bass writer: timing is never exact (real readings)', () => {
  const sixteenth = (beat: number) => near(beat * 4, Math.round(beat * 4), 1e-9);

  for (const [verdict, shift] of [
    ['on-grid', 0],
    ['shifted', -0.08],
  ] as const) {
    for (const style of ['follow', 'roots', 'eighths'] as const) {
      it(`${verdict}, ${style}: every note starts on a sixteenth of the song's grid`, () => {
        const specs: BarSpec[] = Array.from({ length: 8 }, (_, i) => ({
          level: 'medium',
          root: [40, 45, 43, 40][i % 4]!,
          onsets: RIFF,
          changes: i % 4 === 3 ? [[2, 47]] : [],
        }));
        const exact = buildListen(specs, {
          regions: [{ start: 0, end: 32, grid: { verdict, offsetMs: shift * 500 }, shift }],
        });
        const line = bassFromListen(jittered(exact, seeded(3), 0.12), { style });
        expect(line.notes.length).toBeGreaterThan(8);
        expect(line.notes.filter((n) => !sixteenth(n.beat))).toEqual([]);
      });
    }
  }

  it('shifted well early: the note played just before a bar line takes the new bar root', () => {
    // 75 ms early at 120 bpm (0.15 beats, a real take at 105 BPM leans 76 ms): the downbeat of bar
    // 2 sounds at 3.85, before the bar whose root is A.
    const specs: BarSpec[] = [40, 45, 43, 40].map((root) => ({
      level: 'medium',
      root,
      onsets: RIFF,
    }));
    const data = buildListen(specs, {
      regions: [{ start: 0, end: 16, grid: { verdict: 'shifted', offsetMs: -75 }, shift: -0.15 }],
    });
    for (const style of ['follow', 'roots', 'eighths'] as const) {
      const { notes } = bassFromListen(data, { style });
      for (const bar of [1, 2, 3]) {
        const down = notes.find((n) => near(n.beat, bar * 4));
        expect(down && pc(down.midi), `${style} bar ${bar + 1}`).toBe(pc(specs[bar]!.root!));
      }
    }
  });

  it('free with no pulse: the heard notes stay at their own times', () => {
    const exact = buildListen(
      Array.from({ length: 4 }, () => ({ level: 'medium' as const, root: 40, onsets: RIFF })),
      { regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: null }, beats: [] }] },
    );
    const data = jittered(exact, seeded(5), 0.12);
    const line = bassFromListen(data);
    const heard = data.notes.map((n) => n.beat);
    for (const n of line.notes) expect(heard.some((b) => near(b, n.beat))).toBe(true);
  });
});

describe('bass writer: invariants on 300 random hearings', () => {
  it('range, velocity, no overlap, nothing in or into a rest, inside the span', () => {
    const rand = seeded(1221);
    for (let n = 0; n < 300; n++) {
      const data = randomListen(rand);
      const style = (['follow', 'roots', 'eighths'] as const)[n % 3];
      expectWellFormed(bassFromListen(data, { style }).notes, data);
    }
  });

  it('no passing notes: every note is a heard root (pitch classes from the bars or notes)', () => {
    const rand = seeded(77);
    for (let n = 0; n < 100; n++) {
      const data = randomListen(rand);
      const heard = new Set(
        [
          ...data.bars.flatMap((b) => [b.root, ...b.roots.map((r) => r.midi)]),
          ...data.notes.map((x) => x.midi),
        ]
          .filter((m): m is number => m !== null)
          .map(pc),
      );
      for (const note of bassFromListen(data).notes) expect(heard.has(pc(note.midi))).toBe(true);
    }
    expect(RIFF.length).toBe(8);
  });
});
