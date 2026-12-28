import { describe, expect, it } from 'vitest';
import type { DrumId } from '../model/types.ts';
import { drumsOfRecord } from './drums-of-record.ts';
import type { RecordBeats, RecordHit } from './drums-of-record.ts';

/** Always the same "chance", so that a failure can be repeated. */
function chance(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

type Pattern = [place: number, drum: DrumId, loud?: number][];

const ROCK: Pattern = [
  [0, 'kick'],
  [0, 'hatClosed'],
  [0.5, 'hatClosed'],
  [1, 'snare'],
  [1, 'hatClosed'],
  [1.5, 'hatClosed'],
  [2, 'kick'],
  [2, 'hatClosed'],
  [2.5, 'kick'],
  [2.5, 'hatClosed'],
  [3, 'snare'],
  [3, 'hatClosed'],
  [3.5, 'hatClosed'],
];

interface Take {
  bars: number;
  /** Seconds of a place, counted in beats from the first beat of the record. */
  clock: (place: number) => number;
  pattern: Pattern;
  perBar?: number;
  quarters?: number;
  /** Bars at the start without drums. */
  silent?: number;
  /** How far the hits lie off, at most, in seconds. */
  loose?: number;
  /** Seconds each drum is late. */
  late?: Partial<Record<DrumId, number>>;
}

/** What the reader hears of a drummer, and where the search puts the beats (in steps of 5 ms). */
function play(take: Take): { hits: RecordHit[]; beats: RecordBeats } {
  const { bars, clock, pattern, perBar = 4, quarters = 1, silent = 0, loose = 0.004 } = take;
  const random = chance(7);
  const hits: RecordHit[] = [];
  for (let bar = silent; bar < bars; bar++) {
    for (const [place, drum, loud = -12] of pattern) {
      const time = clock(bar * perBar + place) + (take.late?.[drum] ?? 0);
      hits.push({ time: time + (random() * 2 - 1) * loose, drum, loud });
    }
  }
  const times = Array.from(
    { length: bars * perBar + 1 },
    (_, k) => Math.round(clock(k) / 0.005) * 0.005,
  );
  return {
    hits: hits.sort((a, b) => a.time - b.time),
    beats: { times, first: 0, perBar, quarters },
  };
}

const click =
  (bpm: number, from = 0.4) =>
  (place: number) =>
    from + (place * 60) / bpm;
const places = ({ notes }: { notes: { beat: number; drum: DrumId }[] }, drum: DrumId, perBar = 4) =>
  notes.filter((n) => n.drum === drum).map((n) => Math.round((n.beat % perBar) * 1e3) / 1e3);

describe('drumsOfRecord', () => {
  it('puts a beat played to a click exactly on the lines, with the exact tempo', () => {
    const { hits, beats } = play({ bars: 16, clock: click(128), pattern: ROCK });
    const drums = drumsOfRecord(hits, beats)!;
    expect(drums).toMatchObject({ tempo: 128, steady: true, length: 64 });
    expect(drums.start).toBeCloseTo(0.4, 2);
    expect(drums.notes).toHaveLength(16 * ROCK.length);
    expect(new Set(places(drums, 'snare'))).toEqual(new Set([1, 3]));
    expect(new Set(places(drums, 'kick'))).toEqual(new Set([0, 2, 2.5]));
  });

  it('finds a tempo that is no whole number', () => {
    const { hits, beats } = play({ bars: 24, clock: click(97.38), pattern: ROCK });
    expect(drumsOfRecord(hits, beats)).toMatchObject({ steady: true });
    expect(drumsOfRecord(hits, beats)!.tempo).toBeCloseTo(97.38, 1);
  });

  it('follows a drummer whose tempo moves', () => {
    // Two percent faster and slower, over and over.
    const clock = (place: number) => 0.4 + (place * 60) / 110 + 0.12 * Math.sin(place / 11);
    const { hits, beats } = play({ bars: 32, clock, pattern: ROCK });
    const drums = drumsOfRecord(hits, beats)!;
    expect(drums.steady).toBe(false);
    expect(Math.abs(drums.tempo - 110)).toBeLessThan(2.5);
    expect(new Set(places(drums, 'snare'))).toEqual(new Set([1, 3]));
    expect(new Set(places(drums, 'kick'))).toEqual(new Set([0, 2, 2.5]));
  });

  it('keeps thirds in a shuffle and sixteenths in a funk beat', () => {
    const third = 1 / 3;
    const shuffle: Pattern = [0, 1, 2, 3].flatMap((beat): Pattern => [
      [beat, 'ride'],
      [beat + 2 * third, 'ride'],
      [beat, beat % 2 === 0 ? 'kick' : 'snare'],
    ]);
    const swung = play({ bars: 16, clock: click(120), pattern: shuffle, loose: 0.008 });
    expect(new Set(places(drumsOfRecord(swung.hits, swung.beats, 'grid')!, 'ride'))).toEqual(
      new Set([0, 0.667, 1, 1.667, 2, 2.667, 3, 3.667]),
    );
    const funk: Pattern = [
      ...ROCK,
      [0.75, 'kick'],
      [1.75, 'snare', -30],
      [2.25, 'snare', -30],
      [3.75, 'kick'],
    ];
    const straight = play({ bars: 16, clock: click(100), pattern: funk, loose: 0.008 });
    expect(new Set(places(drumsOfRecord(straight.hits, straight.beats, 'grid')!, 'kick'))).toEqual(
      new Set([0, 0.75, 2, 2.5, 3.75]),
    );
  });

  it('keeps sixteenths that swing, also in a beat with one of them', () => {
    const pattern: Pattern = [
      [0, 'kick'],
      [1, 'snare'],
      [1 + 5 / 6, 'kick'],
      [2 + 1 / 2, 'kick'],
      [2 + 5 / 6, 'kick'],
      [3, 'snare'],
    ];
    const { hits, beats } = play({ bars: 16, clock: click(86), pattern, loose: 0.008 });
    const drums = drumsOfRecord(hits, { ...beats, swing: 6 }, 'grid')!;
    expect(new Set(places(drums, 'kick'))).toEqual(new Set([0, 1.833, 2.5, 2.833]));
  });

  it('keeps a snare that is always late, and puts it on the line when asked to', () => {
    const { hits, beats } = play({
      bars: 24,
      clock: click(100),
      pattern: ROCK,
      late: { snare: 0.015 },
    });
    // 15 ms at 100 bpm are 0.025 of a beat.
    const late = drumsOfRecord(hits, beats)!;
    const snares = late.notes.filter((n) => n.drum === 'snare');
    for (const { beat } of snares) expect((beat % 2) - 1).toBeCloseTo(0.025, 2);
    expect(new Set(places(late, 'kick'))).toEqual(new Set([0, 2, 2.5]));
    expect(new Set(places(drumsOfRecord(hits, beats, 'grid')!, 'snare'))).toEqual(new Set([1, 3]));
  });

  it('starts at the first bar with drums', () => {
    const { hits, beats } = play({ bars: 20, clock: click(120), pattern: ROCK, silent: 4 });
    const drums = drumsOfRecord(hits, beats)!;
    expect(drums.start).toBeCloseTo(0.4 + 8, 2);
    expect(drums.length).toBe(64);
    expect(drums.notes[0]!.beat).toBe(0);
    // A fill before the first bar gets a bar of its own.
    const fill = [3, 3.5].map((place) => ({
      time: click(120)(12 + place),
      drum: 'snare' as const,
      loud: -12,
    }));
    const led = drumsOfRecord([...fill, ...hits], beats)!;
    expect(led.start).toBeCloseTo(0.4 + 6, 2);
    expect(led.notes.slice(0, 2).map((n) => n.beat)).toEqual([3, 3.5]);
    expect(led.length).toBe(68);
  });

  it('counts 7/8 in eighths and tells the notes in quarters', () => {
    const seven: Pattern = [
      [0, 'kick'],
      [2, 'snare'],
      [3.5, 'hatClosed'],
      [4, 'snare'],
      [6, 'hatClosed'],
    ];
    const { hits, beats } = play({
      bars: 16,
      clock: click(260),
      pattern: seven,
      perBar: 7,
      quarters: 0.5,
    });
    const drums = drumsOfRecord(hits, beats, 'grid')!;
    expect(drums).toMatchObject({ tempo: 130, length: 56 });
    expect(new Set(places(drums, 'snare', 3.5))).toEqual(new Set([1, 2]));
    expect(new Set(places(drums, 'hatClosed', 3.5))).toEqual(new Set([1.75, 3]));
  });

  it('says how hard each hit was against the loud ones of its drum', () => {
    const pattern: Pattern = [
      [0, 'kick', -6],
      [1, 'snare', -10],
      [1.75, 'snare', -22],
      [2, 'kick', -6],
      [3, 'snare', -10],
    ];
    const { hits, beats } = play({ bars: 8, clock: click(120), pattern });
    const { notes } = drumsOfRecord(hits, beats)!;
    const [first, ghost] = notes.filter((n) => n.drum === 'snare');
    expect(first!.velocity).toBe(108);
    expect(ghost!.velocity).toBe(54);
    expect(notes[0]!.velocity).toBe(108);
  });

  it('makes one note of a hit that was heard twice, and never an open and a closed hat', () => {
    const { hits, beats } = play({ bars: 8, clock: click(120), pattern: [[0, 'kick']] });
    const twice = hits.flatMap((h) => [h, { ...h, time: h.time + 0.02, loud: h.loud + 1 }]);
    expect(drumsOfRecord(twice, beats)!.notes).toHaveLength(8);
    const hats = hits.flatMap((h): RecordHit[] => [
      { ...h, drum: 'hatOpen' },
      { ...h, drum: 'hatClosed' },
    ]);
    const { notes } = drumsOfRecord(hats, beats)!;
    expect(new Set(notes.map((n) => n.drum))).toEqual(new Set(['hatOpen']));
  });

  it('takes more hits than a call takes arguments', () => {
    const { hits, beats } = play({ bars: 4, clock: (place) => place / 2, pattern: ROCK });
    const many = Array.from({ length: 200_000 }, (_, i) => hits[i % hits.length]!);
    expect(drumsOfRecord(many, beats)!.notes).toHaveLength(4 * ROCK.length);
  });

  it('has nothing to say about a record without drums', () => {
    expect(drumsOfRecord([], { times: [0, 0.5], first: 0, perBar: 4, quarters: 1 })).toBeNull();
  });
});
