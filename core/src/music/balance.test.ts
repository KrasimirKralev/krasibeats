// The arithmetic of mix.balance on made numbers: bands, the small EQ, the faders, the words.
import { describe, expect, it } from 'vitest';
import {
  balanceFaders,
  balanceText,
  eqLoudness,
  isBalanceEq,
  joinLoudness,
  NO_TONE,
  toneMoves,
  toneOf,
} from './balance.ts';
import type { Spectrum, Tone } from './balance.ts';

/** A sound of single tones, [Hz, dB] each, in a spectrum with one line for every Hz. */
function tones(...parts: [hz: number, db: number][]): Spectrum {
  const power = new Float64Array(24001);
  for (const [hz, db] of parts) power[hz]! += 10 ** (db / 10);
  return { rate: 48000, power };
}
const tone = (low: number, body: number, middle: number, bite: number): Tone => ({
  low,
  body,
  middle,
  bite,
});

describe('toneOf: how much of a sound lies in each band', () => {
  it('four tones as loud as each other: a quarter in every band', () => {
    const { low, body, middle, bite } = toneOf([tones([100, 0], [300, 0], [1000, 0], [5000, 0])])!;
    for (const db of [low, body, middle, bite]) expect(db).toBeCloseTo(-6.02, 2);
  });

  it('the bands end at 150, 500 and 2500 Hz', () => {
    const only = (hz: number) => {
      const got = toneOf([tones([hz, 0])])!;
      return Object.keys(got).filter((band) => got[band as keyof Tone] > -1);
    };
    expect([40, 140, 160, 490, 510, 2490, 2510, 12000].map((hz) => only(hz)[0])).toEqual([
      'low',
      'low',
      'body',
      'body',
      'middle',
      'middle',
      'bite',
      'bite',
    ]);
  });

  it('it is the balance that counts, not the level, and rumble is not low end', () => {
    const soft = toneOf([tones([100, -40], [1000, -40])])!;
    const loud = toneOf([tones([100, -10], [1000, -10])])!;
    expect(loud.low).toBeCloseTo(soft.low, 9);
    // A DC offset or a truck outside is no part of the guitar.
    expect(toneOf([tones([12, 20], [100, -10], [1000, -10])])!.low).toBeCloseTo(loud.low, 9);
  });

  it('files of two sample rates add up by frequency', () => {
    const at44 = { rate: 44100, power: new Float64Array(2049) };
    at44.power[Math.round((1000 * 4096) / 44100)] = 1;
    const both = toneOf([tones([100, 0]), at44])!;
    expect(both.low).toBeCloseTo(-3.01, 2);
    expect(both.middle).toBeCloseTo(-3.01, 2);
  });

  it('silence has no tone', () => {
    expect(toneOf([tones()])).toBeNull();
    expect(toneOf([])).toBeNull();
  });
});

describe('toneMoves: half the way to the others', () => {
  const zero = NO_TONE;

  it('two tracks meet in the middle', () => {
    expect(toneMoves([tone(-2, -6, -6, -12), tone(-5, -6, -6, -9)])).toEqual([
      { ...zero, lowGain: -1.5, highGain: 1.5 },
      { ...zero, lowGain: 1.5, highGain: -1.5 },
    ]);
  });

  it('never more than 2 dB, in steps of half a dB', () => {
    expect(toneMoves([tone(0, 0, 0, 0), tone(12, -2.2, 3, -30)])).toEqual([
      { lowGain: 2, mid1Gain: -1, mid2Gain: 1.5, highGain: -2 },
      { lowGain: -2, mid1Gain: 1, mid2Gain: -1.5, highGain: 2 },
    ]);
  });

  it('under 1.5 dB apart they are alike: nothing moves', () => {
    expect(toneMoves([tone(0, 0, 0, 0), tone(1.4, -1.4, 1, -1)])).toEqual([zero, zero]);
    // At 1.5 dB they do, and never past each other.
    expect(toneMoves([tone(0, 0, 0, 0), tone(1.5, 0, 0, 0)])).toEqual([
      { ...zero, lowGain: 0.5 },
      { ...zero, lowGain: -0.5 },
    ]);
  });

  it('of three each goes half the way to the middle of the other two', () => {
    // The middle of the other two: 3, 4 and 1.
    const moves = toneMoves([tone(2, 0, 0, 0), tone(0, 0, 0, 0), tone(6, 0, 0, 0)]);
    expect(moves.map((m) => m.lowGain)).toEqual([0.5, 2, -2]);
  });
});

describe('eqLoudness: what the small EQ does to how loud a sound is', () => {
  it('nothing with all gains at 0', () => {
    expect(eqLoudness([tones([100, 0], [1000, 0])], NO_TONE)).toBeCloseTo(0, 9);
  });

  it('a sound far inside a band moves by the gain of that band, one far outside hardly', () => {
    const { lowGain, mid1Gain, mid2Gain, highGain } = NO_TONE;
    const up = { lowGain, mid1Gain, mid2Gain, highGain: highGain + 2 };
    expect(eqLoudness([tones([15000, 0])], up)).toBeCloseTo(2, 1);
    expect(eqLoudness([tones([200, 0])], up)).toBeCloseTo(0, 1);
    expect(eqLoudness([tones([1100, 0])], { ...NO_TONE, mid2Gain: -2 })).toBeCloseTo(-2, 1);
  });

  // Measured at one impulse through ffmpeg's filters of the same kind (bass and treble at a Q of
  // 0.5 / sqrt(2), equalizer), which match the engine's own formulas.
  it.each([
    ['lowGain', 40, 1.866],
    ['lowGain', 80, 1.558],
    ['lowGain', 150, 1],
    ['lowGain', 600, 0.118],
    ['highGain', 1500, 0.394],
    ['highGain', 3000, 1],
    ['highGain', 6000, 1.625],
    ['highGain', 12000, 1.924],
  ])('%s at 2 dB lifts a tone of %i Hz by %f dB', (gain, hz, db) => {
    expect(eqLoudness([tones([hz, 0])], { ...NO_TONE, [gain]: 2 })).toBeCloseTo(db, 2);
  });

  it('the ear counts bass less: the same lift of the low end changes the loudness less', () => {
    const lift = { ...NO_TONE, lowGain: 2 };
    // As much energy at 60 Hz as at 1 kHz, but a loudness meter hears less of the 60 Hz.
    const change = eqLoudness([tones([60, 0], [1000, 0])], lift);
    expect(change).toBeGreaterThan(0.2);
    expect(change).toBeLessThan(10 * Math.log10((10 ** 0.2 + 1) / 2));
  });

  it('silence stays silent', () => {
    expect(eqLoudness([tones()], { ...NO_TONE, lowGain: 2 })).toBe(0);
  });
});

describe('joinLoudness: the pieces of one track as one number', () => {
  it('by energy and length', () => {
    expect(joinLoudness([{ lufs: -20, seconds: 5 }])).toBeCloseTo(-20, 9);
    const equal = [
      { lufs: -20, seconds: 10 },
      { lufs: -23.0103, seconds: 10 },
    ];
    expect(joinLoudness(equal)).toBeCloseTo(-21.25, 2);
    const long = [
      { lufs: -20, seconds: 30 },
      { lufs: -23.0103, seconds: 10 },
    ];
    expect(joinLoudness(long)).toBeCloseTo(-20.58, 2);
  });

  it('a piece far below the rest is a rest, as inside a file', () => {
    const pieces = [
      { lufs: -18, seconds: 10 },
      { lufs: -45, seconds: 60 },
    ];
    expect(joinLoudness(pieces)).toBeCloseTo(-18, 9);
  });

  it('of nothing there is nothing', () => {
    expect(joinLoudness([])).toBeNull();
  });
});

describe('balanceFaders', () => {
  /** Two tracks that measure `a` and `b` as they play now, their faders at `va` and `vb`. */
  const two = (a: number, b: number, va = 0, vb = 0) =>
    balanceFaders([
      { volume: va, was: a, now: a },
      { volume: vb, was: b, now: b },
    ]).volumes;

  it('all end equally loud and the group as loud as it was', () => {
    const [a, b] = two(-14, -20) as [number, number];
    expect(-14 + a).toBeCloseTo(-20 + b, 1);
    const energy = (...levels: number[]) => levels.reduce((sum, db) => sum + 10 ** (db / 10), 0);
    const before = 10 * Math.log10(energy(-14, -20));
    expect(10 * Math.log10(energy(-14 + a, -20 + b))).toBeCloseTo(before, 1);
  });

  it('less than half a dB apart no fader moves', () => {
    expect(two(-16, -16.4, -3, 1.25)).toEqual([-3, 1.25]);
    expect(two(-16, -16.6, 0, 0)).not.toEqual([0, 0]);
  });

  it('nobody goes over +6 dB: then the others come down', () => {
    const [a, b] = two(-10, -30, 0, 3) as [number, number];
    expect(b).toBe(6);
    // 3 dB more on the soft one, so the loud one meets it 17 dB lower.
    expect(a).toBeCloseTo(-17, 5);
    const at = (first: number, second: number) =>
      balanceFaders([
        { volume: 0, was: first, now: first },
        { volume: 3, was: second, now: second },
      ]).atTop;
    expect([at(-10, -30), at(-10, -12), at(-10, -10)]).toEqual([1, -1, -1]);
  });

  it('nobody is switched off: near the bottom all of them end higher', () => {
    const [a, b] = two(-79, -85, -59, -59) as [number, number];
    expect(Math.min(a, b)).toBeGreaterThan(-60);
    expect(b - a).toBeCloseTo(6, 1);
  });

  it('further apart than a fader reaches, it says so', () => {
    expect(() => two(-10, -90)).toThrow(/too far apart for their faders/);
  });

  it('what the EQ took or gave is in it', () => {
    // Equal before; the EQ takes 1 dB from the first.
    const [a, b] = balanceFaders([
      { volume: 0, was: -16, now: -17 },
      { volume: 0, was: -16, now: -16 },
    ]).volumes as [number, number];
    expect(a).toBeCloseTo(1, 5);
    expect(b).toBeCloseTo(0, 5);
  });
});

it('the EQ of an earlier balance is known by its frequencies alone', () => {
  const at = {
    lowFreq: 150,
    mid1Freq: 300,
    mid1Q: 0.8,
    mid2Freq: 1100,
    mid2Q: 0.7,
    highFreq: 3000,
  };
  const eq = (params: Record<string, number>, on = true) => ({
    id: 'fx',
    type: 'eq' as const,
    on,
    params,
  });
  expect(isBalanceEq(eq({ ...at, lowGain: 5 }))).toBe(true);
  expect(isBalanceEq(eq(at, false))).toBe(true);
  expect(isBalanceEq(eq({ ...at, highFreq: 3100 }))).toBe(false);
  expect(isBalanceEq({ ...eq(at), type: 'compressor' })).toBe(false);
});

describe('balanceText: words a player can use', () => {
  const alike = tone(-6, -6, -6, -6);
  const told = (over: Partial<Parameters<typeof balanceText>[0]>) =>
    balanceText({
      names: ['RHYTHM 1', 'RHYTHM 2'],
      was: [-16, -16],
      tones: [alike, alike],
      eq: 'same',
      fadersMoved: false,
      atTop: null,
      withEffects: [],
      ...over,
    });

  it('nothing to change', () => {
    expect(told({})).toBe('They were equally loud and alike in tone: nothing to change.');
    expect(told({ tones: null })).toBe('They were equally loud: nothing to change.');
    // The EQ of the last balance does what it has to.
    expect(told({ tones: [tone(-3, -6, -6, -6), alike] })).toBe(
      'They are balanced already: nothing to change.',
    );
  });

  it('what was different, and that the tone changed', () => {
    const tonesApart = [tone(-3, -6, -6, -9), alike];
    expect(told({ tones: tonesApart, eq: 'new' })).toBe(
      'They were equally loud. RHYTHM 1 had more low end and less bite, so both got a small EQ ' +
        'and are more alike now.',
    );
    expect(told({ tones: tonesApart, eq: 'new', fadersMoved: true })).toMatch(
      /^They were equally loud and still are\. RHYTHM 1 had/,
    );
    expect(told({ tones: tonesApart, eq: 'changed' })).toMatch(
      /less bite, so their small EQ was set again and they are more alike now\.$/,
    );
  });

  it('new recordings that are alike: the EQ of the last balance goes flat', () => {
    expect(told({ eq: 'changed' })).toBe(
      'They were equally loud. They are alike in tone, so their small EQ does nothing now.',
    );
  });

  it.each([
    [-15, 'RHYTHM 1 was a little louder than RHYTHM 2, now they are equally loud.'],
    [-12, 'RHYTHM 1 was louder than RHYTHM 2, now they are equally loud.'],
    [-8, 'RHYTHM 1 was much louder than RHYTHM 2, now they are equally loud.'],
    [-19, 'RHYTHM 2 was louder than RHYTHM 1, now they are equally loud.'],
  ])('the first at %i LUFS, the second at -16', (first, words) => {
    expect(told({ was: [first, -16], fadersMoved: true, tones: null })).toBe(words);
  });

  it('three tracks: the loudest and the softest, and who stands out in which band', () => {
    const names = ['A', 'B', 'C'];
    expect(
      told({
        names,
        was: [-16, -20, -13],
        tones: [tone(-2, -6, -6, -6), alike, tone(-6, -6, -9, -6)],
        eq: 'new',
        fadersMoved: true,
      }),
    ).toBe(
      'C was the loudest and B the softest, now they are all equally loud. A had more low end ' +
        'and C less middle, so they got a small EQ and are more alike now.',
    );
  });

  it('a fader at its top, and effects that were left out of the measuring', () => {
    expect(
      told({
        was: [-10, -30],
        tones: null,
        fadersMoved: true,
        atTop: 'RHYTHM 2',
        withEffects: ['RHYTHM 1'],
      }),
    ).toBe(
      'RHYTHM 1 was much louder than RHYTHM 2, now they are equally loud. RHYTHM 2 is at the top ' +
        'of its fader, so the rest came down. RHYTHM 1 was measured before its effects.',
    );
    expect(told({ withEffects: ['RHYTHM 1', 'RHYTHM 2'] })).toMatch(
      /RHYTHM 1 and RHYTHM 2 were measured before their effects\.$/,
    );
  });

  it('never a dB and never the name of a tool', () => {
    const all = [
      told({}),
      told({ was: [-10, -30], fadersMoved: true, atTop: 'RHYTHM 2', withEffects: ['RHYTHM 1'] }),
      told({ tones: [tone(-3, -9, -6, -9), alike], eq: 'new' }),
    ].join(' ');
    expect(all).not.toMatch(/dB|LUFS|_|\d\d/);
  });
});
