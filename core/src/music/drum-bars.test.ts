import { describe, expect, it } from 'vitest';
import { madeUpNumbers } from '../audio/fixtures/made-up-net.ts';
import { HINTS_A_SECOND } from './beat-hints.ts';
import { readBars } from './drum-bars.ts';
import { beatLine, findBeats, isThere } from './drum-beats.ts';
import type { HeardHit } from './drum-beats.ts';

const [KICK, SNARE, HAT, CYMBAL] = [0, 1, 3, 4];

/** Which places of a bar (in quarter notes) each sort of hit is on. */
type Pattern = Record<number, number[]>;
const ROCK: Pattern = {
  [KICK]: [0, 2, 2.5],
  [SNARE]: [1, 3],
  [HAT]: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
};

/** A shuffle: the second half of every beat comes on its last third. */
const SHUFFLE: Pattern = {
  [KICK]: [0, 2 / 3, 2, 2 + 2 / 3],
  [SNARE]: [1, 3],
  [HAT]: [0, 2 / 3, 1, 5 / 3, 2, 8 / 3, 3, 11 / 3],
};
/** The same with sixteenths that swing, at half the tempo. */
const HALF_TIME: Pattern = {
  [KICK]: [0, 5 / 6, 5 / 2],
  [SNARE]: [1, 3],
  [HAT]: Array.from({ length: 8 }, (_, i) => [i / 2, i / 2 + 1 / 3]).flat(),
};

interface Groove {
  /** Quarter notes a minute at a bar. */
  bpm: (bar: number) => number;
  bars: number;
  pattern: Pattern;
  /** Quarter notes in a bar. */
  perBar?: number;
  /** Seconds before the first bar. */
  lead?: number;
}

/** What the reader would hear of a drummer who plays a pattern, a little loosely. */
function play({ bpm, bars, pattern, perBar = 4, lead = 0.7 }: Groove) {
  const number = madeUpNumbers(3);
  const hits: HeardHit[] = [];
  const starts: number[] = [];
  let at = lead;
  for (let bar = 0; bar < bars; bar++) {
    starts.push(at);
    const quarter = 60 / bpm(bar);
    const hit = (curve: number, place: number, strength: number) =>
      hits.push({ time: at + place * quarter + (number() - 0.5) * 0.012, curve, strength });
    for (const [curve, places] of Object.entries(pattern)) {
      for (const place of places) hit(Number(curve), place, 0.6 + 0.4 * number());
    }
    if (bar % 8 === 0) hit(CYMBAL, 0, 0.9);
    at += perBar * quarter;
  }
  hits.sort((a, b) => a.time - b.time);
  return { hits, seconds: at + 0.5, starts };
}

/** The starts of the bars that were read, among those that were played. */
function barsFound(times: readonly number[], first: number, perBar: number, starts: number[]) {
  const found = times.filter((_, i) => i >= first && (i - first) % perBar === 0);
  const near = (t: number) => found.some((f) => Math.abs(f - t) < 0.03);
  return starts.filter(near).length / starts.length;
}

describe('readBars', () => {
  it.each([72, 96, 128, 170])('counts a rock beat at %i bpm', (bpm) => {
    const { hits, seconds, starts } = play({ bpm: () => bpm, bars: 24, pattern: ROCK });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [4, 4] }), seconds)!;
    expect(bars.bpm / bpm).toBeCloseTo(1, 1);
    expect(bars).toMatchObject({ perBar: 4, quarters: 1 });
    expect(barsFound(bars.times, bars.first, 4, starts)).toBeGreaterThan(0.95);
    expect(bars.sure).toBeGreaterThan(0.7);
  });

  it('follows a drummer who gets faster', () => {
    const { hits, seconds, starts } = play({
      bpm: (bar) => 100 + bar * 0.5,
      bars: 32,
      pattern: ROCK,
    });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [4, 4] }), seconds)!;
    expect(barsFound(bars.times, bars.first, 4, starts)).toBeGreaterThan(0.95);
  });

  it.each([88, 118, 140])('counts a shuffle at %i bpm, not at another tempo', (bpm) => {
    const { hits, seconds, starts } = play({ bpm: () => bpm, bars: 32, pattern: SHUFFLE });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [4, 4] }), seconds)!;
    expect(bars.bpm / bpm).toBeCloseTo(1, 1);
    expect(bars.swing).toBe(3);
    expect(barsFound(bars.times, bars.first, 4, starts)).toBeGreaterThan(0.95);
  });

  it('counts a beat whose sixteenths swing at its own tempo', () => {
    const { hits, seconds, starts } = play({ bpm: () => 84, bars: 32, pattern: HALF_TIME });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [4, 4] }), seconds)!;
    expect(bars.bpm / 84).toBeCloseTo(1, 1);
    expect(bars.swing).toBe(6);
    expect(barsFound(bars.times, bars.first, 4, starts)).toBeGreaterThan(0.95);
  });

  it.each([
    ['swings', 3, { [KICK]: [0, 5 / 3], [SNARE]: [3, 4], [HAT]: [0, 1, 5 / 3, 2, 3, 11 / 3, 4] }],
    [
      'is straight',
      0,
      { [KICK]: [0, 1.5], [SNARE]: [3, 4], [HAT]: [0, 0.5, 1, 1.5, 2, 2.5, 3, 4] },
    ],
  ] as [string, number, Pattern][])('counts a bar of five that %s', (_, swing, pattern) => {
    const { hits, seconds, starts } = play({ bpm: () => 160, bars: 32, pattern, perBar: 5 });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [5, 4] }), seconds)!;
    expect(bars.bpm / 160).toBeCloseTo(1, 1);
    expect(bars.swing).toBe(swing);
    expect(barsFound(bars.times, bars.first, 5, starts)).toBeGreaterThan(0.9);
  });

  // Three straight eighths look like the thirds of a beat, at two thirds of the tempo.
  const eighths = (perBar: number) => Array.from({ length: 2 * perBar }, (_, i) => i / 2);
  const thirds = (perBar: number) =>
    Array.from({ length: perBar }, (_, beat) => [beat, beat + 2 / 3]).flat();
  it.each([
    ['a waltz', [3, 4], 0, { [KICK]: [0], [SNARE]: [1, 2], [HAT]: eighths(3) }, 120],
    ['three with a push', [3, 4], 0, { [KICK]: [0, 1.5], [SNARE]: [2], [HAT]: eighths(3) }, 100],
    ['three on the ride', [3, 4], 0, { [KICK]: [0], [SNARE]: [2], [CYMBAL]: eighths(3) }, 90],
    ['five', [5, 4], 0, { [KICK]: [0, 1.5], [SNARE]: [3, 4], [HAT]: eighths(5) }, 140],
    ['seven', [7, 4], 0, { [KICK]: [0, 2, 4.5], [SNARE]: [1, 3, 6], [HAT]: eighths(7) }, 110],
    ['two', [2, 4], 0, { [KICK]: [0], [SNARE]: [1], [HAT]: eighths(2) }, 140],
    ['a jazz waltz', [3, 4], 3, { [KICK]: [0], [HAT]: [1, 2], [CYMBAL]: [0, 1, 5 / 3, 2] }, 150],
    ['six that swing', [6, 4], 3, { [KICK]: [0, 3], [SNARE]: [2, 5], [HAT]: thirds(6) }, 110],
  ] as [string, [number, number], number, Pattern, number][])(
    'counts %s at its own tempo',
    (_, timeSig, swing, pattern, bpm) => {
      const played = play({ bpm: () => bpm, bars: 40, pattern, perBar: timeSig[0] });
      const { hits, seconds } = played;
      const bars = readBars(hits, findBeats(hits, seconds, { timeSig }), seconds)!;
      expect(bars.bpm / bpm).toBeCloseTo(1, 1);
      expect(bars.swing).toBe(swing);
    },
  );

  it('counts a slow bar of twelve eighths, whose halves are alike, as one', () => {
    const pattern = {
      [KICK]: [0, 3],
      [SNARE]: [1.5, 4.5],
      [HAT]: Array.from({ length: 12 }, (_, i) => i / 2),
    };
    const { hits, seconds } = play({ bpm: () => 90, bars: 24, pattern, perBar: 6 });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [12, 8] }), seconds)!;
    expect(bars.bpm / 90).toBeCloseTo(1, 1);
  });

  /** What is heard in 15 seconds of music with so many beats from each of `firsts` on. */
  const music = (firsts: number[], beats: number, every: number) => {
    const said = new Float32Array(2 * 15 * HINTS_A_SECOND).fill(-5);
    const say = (time: number, kind: number) => {
      const frame = Math.round(time * HINTS_A_SECOND);
      if (2 * frame < said.length) said[2 * frame + kind] = 4;
    };
    for (const first of firsts) {
      say(first, 1);
      for (let beat = 0; beat < beats; beat++) say(first + beat * every, 0);
    }
    return [{ start: 0, said }];
  };

  it('starts the bar where the rest of the music does', () => {
    // Kick, snare, kick, snare: the drums do not say which kick is the first.
    const pattern = { [KICK]: [0, 2], [SNARE]: [1, 3], [HAT]: eighths(4) };
    const { hits: all, seconds, starts } = play({ bpm: () => 120, bars: 24, pattern });
    const hits = all.filter((h) => h.curve !== CYMBAL);
    const beats = findBeats(hits, seconds, { timeSig: [4, 4] });
    for (const late of [0, 1]) {
      const firsts = starts.map((t) => t + late);
      const bars = readBars(hits, beats, seconds, { hints: music(firsts, 4, 0.5) })!;
      expect(bars.bpm / 120).toBeCloseTo(1, 1);
      expect(barsFound(bars.times, bars.first, 4, firsts)).toBeGreaterThan(0.9);
      expect(bars.sure).toBeGreaterThan(0.9);
    }
  });

  it.each([1, 2])('hears in the rest of the music whether a bar of six is %i', (many) => {
    // Its halves are alike: this can be one bar at 100 bpm or two of them at 200.
    const pattern = { [KICK]: [0, 3], [SNARE]: [2, 5], [HAT]: eighths(6) };
    const { hits, seconds, starts } = play({ bpm: () => 100, bars: 24, pattern, perBar: 6 });
    const beats = findBeats(hits, seconds, { timeSig: [6, 4] });
    const every = 0.6 / many;
    const firsts = starts.flatMap((t) => (many === 1 ? [t] : [t, t + 6 * every]));
    const bars = readBars(hits, beats, seconds, { hints: music(firsts, 6, every) })!;
    expect(bars.bpm / (100 * many)).toBeCloseTo(1, 1);
  });

  it('says that a rock beat does not swing', () => {
    const { hits, seconds } = play({ bpm: () => 118, bars: 32, pattern: ROCK });
    const bars = readBars(hits, findBeats(hits, seconds, { timeSig: [4, 4] }), seconds)!;
    expect(bars.swing).toBe(0);
  });

  it('counts at half or twice the tempo when that is asked for', () => {
    const { hits, seconds } = play({ bpm: () => 150, bars: 24, pattern: ROCK });
    const beats = findBeats(hits, seconds, { timeSig: [4, 4] });
    const usual = readBars(hits, beats, seconds)!;
    expect(usual.bpm).toBeCloseTo(150, -0.5);
    const half = readBars(hits, beats, seconds, { bpm: 74 })!;
    expect(half.bpm).toBeCloseTo(75, 0);
    expect(half.times.length).toBeCloseTo(usual.times.length / 2, -0.5);
    // Nobody can count this as 130 bpm.
    expect(readBars(hits, beats, seconds, { bpm: 130 })).toBeNull();
  });

  it('finds a tempo above the usual ones when it is asked for', () => {
    const { hits, seconds, starts } = play({ bpm: () => 250, bars: 48, pattern: ROCK });
    const closer = findBeats(hits, seconds, { timeSig: [4, 4], bpm: 248 });
    const bars = readBars(hits, closer, seconds, { bpm: 248 })!;
    expect(bars.bpm).toBeCloseTo(250, -0.5);
    expect(barsFound(bars.times, bars.first, 4, starts)).toBeGreaterThan(0.9);
  });

  it.each([
    [[3, 4], 3, { [KICK]: [0], [SNARE]: [1, 2], [HAT]: [0, 1, 2] }, 140],
    [[7, 8], 3.5, { [KICK]: [0, 2], [SNARE]: [1, 3], [HAT]: [0, 0.5, 1, 1.5, 2, 2.5, 3] }, 210],
    [[6, 8], 3, { [KICK]: [0], [SNARE]: [1.5], [HAT]: [0, 0.5, 1, 1.5, 2, 2.5] }, 170],
  ] as [[number, number], number, Pattern, number][])(
    'finds the bars of %j',
    (timeSig, perBar, pattern, bpm) => {
      const played = play({ bpm: () => bpm, bars: 32, pattern, perBar });
      const { hits, seconds, starts } = played;
      const bars = readBars(hits, findBeats(hits, seconds, { timeSig }), seconds)!;
      expect(bars.perBar * bars.quarters).toBe(perBar);
      expect(bars.bpm / bpm).toBeCloseTo(1, 1);
      expect(barsFound(bars.times, bars.first, bars.perBar, starts)).toBeGreaterThan(0.9);
    },
  );

  it('makes no tempo of a second or two', () => {
    const busy = { ...ROCK, [HAT]: Array.from({ length: 16 }, (_, i) => i / 4) };
    const { hits } = play({ bpm: () => 130, bars: 4, pattern: busy });
    for (const timeSig of [
      [4, 4],
      [3, 4],
      [7, 8],
    ] as const) {
      for (let seconds = 0.6; seconds < 2.2; seconds += 0.1) {
        const some = hits
          .map((h) => ({ ...h, time: h.time - 1.2 }))
          .filter((h) => h.time > 0 && h.time < seconds);
        const beats = findBeats(some, seconds, { timeSig });
        for (const { times } of beats) expect(times.length).toBeGreaterThan(1);
        const bars = readBars(some, beats, seconds);
        if (bars) expect(bars.bpm).toBeLessThan(400);
      }
      // One blow is one beat, and one beat has no tempo.
      const blow = Array.from({ length: 8 }, (_, i) => ({ time: 0.5, curve: i % 5, strength: 1 }));
      expect(findBeats(blow, 1, { timeSig })).toEqual([]);
    }
  });

  it('knows a tempo that is not there', () => {
    const { hits, seconds } = play({ bpm: () => 120, bars: 24, pattern: ROCK });
    const free = findBeats(hits, seconds, { timeSig: [4, 4] });
    const at = (bpm: number) =>
      findBeats(hits, seconds, { timeSig: [4, 4], bpm }).some((found) => isThere(found, free));
    expect(at(120)).toBe(true);
    for (const bpm of [100, 137, 145]) expect(at(bpm)).toBe(false);
  });

  it.each([
    [1, 32],
    [3, 32],
  ])('finds no beats in %i/%i, whose bar is no whole number of steps', (num, den) => {
    const { hits, seconds } = play({ bpm: () => 120, bars: 16, pattern: ROCK });
    expect(findBeats(hits, seconds, { timeSig: [num, den] })).toEqual([]);
  });

  it('has nothing to say about a handful of hits', () => {
    const { hits, seconds } = play({ bpm: () => 100, bars: 1, pattern: { [KICK]: [0, 2] } });
    expect(findBeats(hits, seconds, { timeSig: [4, 4] })).toEqual([]);
    expect(findBeats([], 10, { timeSig: [4, 4] })).toEqual([]);
  });
});

describe('beatLine', () => {
  it('goes from seconds to places and back, also outside of the beats', () => {
    const line = beatLine([1, 1.5, 2, 2.6, 3.1]);
    expect(line.every).toBe(0.5);
    for (const [place, time] of [
      [-2, 0],
      [0, 1],
      [2.5, 2.3],
      [4, 3.1],
      [6, 4.1],
    ] as const) {
      expect(line.moment(place)).toBeCloseTo(time);
      expect(line.place(time)).toBeCloseTo(place);
    }
  });
});
