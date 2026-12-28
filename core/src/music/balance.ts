// The arithmetic of mix.balance: how far tracks that do the same job lie apart in tone and in
// loudness, what a small EQ and the faders do about it, and the words for it. Reads no file; the
// measuring is in audio/mix-balance.ts.
import { UserError } from '../errors.ts';
import type { Effect } from '../model/types.ts';

/** The power of a sound by frequency: entry k is at k * rate / (2 * (length - 1)) Hz. */
export interface Spectrum {
  rate: number;
  power: Float64Array;
}

/** How much of the whole lies in each band, in dB. */
export interface Tone {
  low: number;
  body: number;
  middle: number;
  bite: number;
}
type Band = keyof Tone;

/** Where each band ends, in Hz: one band for each band of the program's EQ. */
const BAND_ENDS: [Band, number][] = [
  ['low', 150],
  ['body', 500],
  ['middle', 2500],
  ['bite', Infinity],
];
/** Below this there is a truck outside or a DC offset, but no guitar. */
const RUMBLE_HZ = 30;
/** What stands for a band with nothing in it. */
const EMPTY_DB = -120;

/** The gains of the balance EQ, by the names the `eq` effect has for them. */
export interface ToneGains {
  lowGain: number;
  mid1Gain: number;
  mid2Gain: number;
  highGain: number;
}
const GAIN_OF: Record<Band, keyof ToneGains> = {
  low: 'lowGain',
  body: 'mid1Gain',
  middle: 'mid2Gain',
  bite: 'highGain',
};
export const NO_TONE: ToneGains = { lowGain: 0, mid1Gain: 0, mid2Gain: 0, highGain: 0 };

/** Where the balance EQ works. An earlier balance finds its own EQ again by these numbers. */
export const BALANCE_EQ = {
  lowFreq: 150,
  mid1Freq: 300,
  mid1Q: 0.8,
  mid2Freq: 1100,
  mid2Q: 0.7,
  highFreq: 3000,
};

export function isBalanceEq(effect: Effect): boolean {
  if (effect.type !== 'eq') return false;
  return Object.entries(BALANCE_EQ).every(([name, value]) => effect.params[name] === value);
}

const db = (ratio: number) => 10 * Math.log10(ratio);
const hzPerBin = ({ rate, power }: Spectrum) => rate / (2 * (power.length - 1));

/** The balance of the four bands; null for silence. */
export function toneOf(spectra: Spectrum[]): Tone | null {
  const energy: Tone = { low: 0, body: 0, middle: 0, bite: 0 };
  let whole = 0;
  for (const spectrum of spectra) {
    const step = hzPerBin(spectrum);
    spectrum.power.forEach((power, k) => {
      const hz = k * step;
      if (hz < RUMBLE_HZ) return;
      const [band] = BAND_ENDS.find(([, end]) => hz < end)!;
      energy[band] += power;
      whole += power;
    });
  }
  if (whole <= 0) return null;
  const share = (band: Band) => Math.max(EMPTY_DB, db(energy[band] / whole));
  return { low: share('low'), body: share('body'), middle: share('middle'), bite: share('bite') };
}

/** Tracks closer than this in a band are alike there. */
const ALIKE_DB = 1.5;
/** An EQ that moves more than this makes another guitar of it. */
const MOST_DB = 2;

const bandsApart = (tones: Tone[]) =>
  BAND_ENDS.map(([band]) => band).filter((band) => {
    const levels = tones.map((tone) => tone[band]);
    return Math.max(...levels) - Math.min(...levels) >= ALIKE_DB;
  });

/** How far a track lies above the middle of the others, in one band. */
function aboveOthers(tones: Tone[], i: number, band: Band): number {
  const others = tones.filter((_, j) => j !== i);
  return tones[i]![band] - others.reduce((sum, tone) => sum + tone[band], 0) / others.length;
}

/** Half the way to the others for every track, where the tracks differ enough to be heard. */
export function toneMoves(tones: Tone[]): ToneGains[] {
  const apart = bandsApart(tones);
  return tones.map((_, i) => {
    const gains = { ...NO_TONE };
    for (const band of apart) {
      const way = Math.min(MOST_DB, Math.max(-MOST_DB, -aboveOthers(tones, i, band) / 2));
      // To the nearest half dB; a quarter goes the shorter way, so that two never pass each other.
      const steps = Math.ceil(Math.abs(way) * 2 - 0.5);
      if (steps > 0) gains[GAIN_OF[band]] = (Math.sign(way) * steps) / 2;
    }
    return gains;
  });
}

type Three = [number, number, number];

/** What a second-order filter (b over a) does to the power at `w` radians a sample. */
function filterPower([b0, b1, b2]: Three, [a0, a1, a2]: Three, w: number): number {
  const of = (x: number, y: number, z: number) =>
    x * x + y * y + z * z + 2 * y * (x + z) * Math.cos(w) + 2 * x * z * Math.cos(2 * w);
  return of(b0, b1, b2) / of(a0, a1, a2);
}

/** A shelf as the engine makes it: always with a Q of 0.5. `side` 1 = low, -1 = high. */
function shelf(side: 1 | -1, hz: number, gainDb: number, rate: number): [Three, Three] {
  const a = 10 ** (gainDb / 40);
  const w = (2 * Math.PI * hz) / rate;
  const cos = side * Math.cos(w);
  const slope = (Math.sin(w) * Math.sqrt(a)) / 0.5;
  const [up, down] = [a + 1, a - 1];
  return [
    [
      a * (up - down * cos + slope),
      side * 2 * a * (down - up * cos),
      a * (up - down * cos - slope),
    ],
    [up + down * cos + slope, side * -2 * (down + up * cos), up + down * cos - slope],
  ];
}

function bell(hz: number, q: number, gainDb: number, rate: number): [Three, Three] {
  const a = 10 ** (gainDb / 40);
  const w = (2 * Math.PI * hz) / rate;
  const width = Math.sin(w) / (2 * q);
  const middle = -2 * Math.cos(w);
  return [
    [1 + width * a, middle, 1 - width * a],
    [1 + width / a, middle, 1 - width / a],
  ];
}

/** The two filters a loudness meter hears through (ITU-R BS.1770), at any sample rate. */
function earFilters(rate: number): [Three, Three][] {
  const lift = Math.tan((Math.PI * 1681.974450955533) / rate);
  const high = 10 ** (3.999843853973347 / 20);
  const band = high ** 0.4996667741545416;
  const s = lift / 0.7071752369554196;
  const cut = Math.tan((Math.PI * 38.13547087602444) / rate);
  const c = cut / 0.5003270373238773;
  return [
    [
      [high + band * s + lift * lift, 2 * (lift * lift - high), high - band * s + lift * lift],
      [1 + s + lift * lift, 2 * (lift * lift - 1), 1 - s + lift * lift],
    ],
    [
      [1, -2, 1],
      [1 + c + cut * cut, 2 * (cut * cut - 1), 1 - c + cut * cut],
    ],
  ];
}

/** By how many dB the balance EQ with these gains makes a sound louder. */
export function eqLoudness(spectra: Spectrum[], gains: ToneGains): number {
  let without = 0;
  let through = 0;
  for (const spectrum of spectra) {
    const { rate, power } = spectrum;
    const ear = earFilters(rate);
    const eq = [
      shelf(1, BALANCE_EQ.lowFreq, gains.lowGain, rate),
      bell(BALANCE_EQ.mid1Freq, BALANCE_EQ.mid1Q, gains.mid1Gain, rate),
      bell(BALANCE_EQ.mid2Freq, BALANCE_EQ.mid2Q, gains.mid2Gain, rate),
      shelf(-1, BALANCE_EQ.highFreq, gains.highGain, rate),
    ];
    const after = (filters: [Three, Three][], w: number) =>
      filters.reduce((all, [b, a]) => all * filterPower(b, a, w), 1);
    for (let k = 1; k < power.length; k++) {
      if (power[k] === 0) continue;
      const w = (Math.PI * k) / (power.length - 1);
      const heard = power[k]! * after(ear, w);
      without += heard;
      through += heard * after(eq, w);
    }
  }
  return without > 0 ? db(through / without) : 0;
}

/** A piece this far below the rest is a rest: the measuring does the same inside a file. */
const REST_LU = 10;

/** The loudness of all pieces of a track as one, by energy and length; null when there is none. */
export function joinLoudness(pieces: { lufs: number; seconds: number }[]): number | null {
  if (pieces.length === 0) return null;
  const together = (some: typeof pieces) => {
    const seconds = some.reduce((sum, p) => sum + p.seconds, 0);
    return db(some.reduce((sum, p) => sum + p.seconds * 10 ** (p.lufs / 10), 0) / seconds);
  };
  const line = together(pieces) - REST_LU;
  return together(pieces.filter((p) => p.lufs >= line));
}

/** Closer than this two tracks are equally loud. */
const EQUAL_LU = 0.5;
const TOP_DB = 6;
/** The lowest a fader can stand and still be heard: at -60 it is off. */
const LOWEST_DB = -59.9;

const spread = (levels: number[]) => Math.max(...levels) - Math.min(...levels);

export interface Faders {
  volumes: number[];
  /** The track that would have had to go over the top of its fader; -1 when none. */
  atTop: number;
}

/**
 * The faders that make all tracks equally loud and leave the group as loud as it was. `was`: how
 * loud a track plays at its old fader; `now`: the same with its new EQ. Where one would have to go
 * over the top, all of them end lower instead, and higher where one would be switched off.
 */
export function balanceFaders(tracks: { volume: number; was: number; now: number }[]): Faders {
  if (spread(tracks.map((t) => t.now)) < EQUAL_LU) {
    return { volumes: tracks.map((t) => t.volume), atTop: -1 };
  }
  const each = db(tracks.reduce((sum, t) => sum + 10 ** (t.was / 10), 0) / tracks.length);
  const wanted = tracks.map((t) => t.volume + each - t.now);
  const [lowest, highest] = [Math.min(...wanted), Math.max(...wanted)];
  if (highest - lowest > TOP_DB - LOWEST_DB) {
    throw new UserError(
      'These tracks are too far apart for their faders: raise the clip gain of the quiet one first',
    );
  }
  const over = Math.max(0, highest - TOP_DB);
  const under = Math.max(0, LOWEST_DB - lowest);
  return {
    volumes: wanted.map((v) => Math.round((v - over + under) * 10) / 10),
    atTop: over > 0 ? wanted.indexOf(highest) : -1,
  };
}

export interface Balanced {
  names: string[];
  /** How loud each played before. */
  was: number[];
  /** The tones as recorded; null when only the loudness was asked for. */
  tones: Tone[] | null;
  /** What became of the balance EQs. */
  eq: 'new' | 'changed' | 'same';
  fadersMoved: boolean;
  /** A track whose fader is at its top and could go no further. */
  atTop: string | null;
  /** Tracks with effects of their own, which the measuring leaves out. */
  withEffects: string[];
}

/** "A, B and C" */
export const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)!}`;

const BAND_WORD: Record<Band, string> = {
  low: 'low end',
  body: 'body',
  middle: 'middle',
  bite: 'bite',
};

/** Who stands out where: "RHYTHM 1 had more low end and less bite"; nothing when nobody does. */
function toneWords(names: string[], tones: Tone[]): string {
  const said = new Map<number, string[]>();
  for (const band of bandsApart(tones)) {
    const above = tones.map((_, i) => aboveOthers(tones, i, band));
    const most = Math.max(...above.map(Math.abs));
    // Of two they stand out equally far: then it is said of the first.
    const who = above.findIndex((x) => Math.abs(x) > most - 1e-6);
    const words = said.get(who) ?? [];
    words.push(`${above[who]! > 0 ? 'more' : 'less'} ${BAND_WORD[band]}`);
    said.set(who, words);
  }
  const tracks = [...said].sort(([a], [b]) => a - b);
  return listed(
    tracks.map(([i, words], k) => `${names[i]!}${k === 0 ? ' had' : ''} ${listed(words)}`),
  );
}

/** What was different and what was done about it, in words that can be handed on as they are. */
export function balanceText(told: Balanced): string {
  const { names, was, tones, eq, fadersMoved, atTop, withEffects } = told;
  const loudest = names[was.indexOf(Math.max(...was))]!;
  const softest = names[was.indexOf(Math.min(...was))]!;
  const apart = spread(was);
  const equal = apart < EQUAL_LU;
  const two = names.length === 2;
  const says: string[] = [];

  if (!fadersMoved && eq === 'same') {
    if (tones && bandsApart(tones).length > 0) says.push('They are balanced already');
    else says.push(`They were equally loud${tones ? ' and alike in tone' : ''}`);
    says[0] += ': nothing to change.';
  } else {
    if (equal) {
      says.push(`They were equally loud${fadersMoved ? ' and still are' : ''}.`);
    } else if (two) {
      const much = apart < 2 ? 'a little louder' : apart < 6 ? 'louder' : 'much louder';
      says.push(`${loudest} was ${much} than ${softest}, now they are equally loud.`);
    } else {
      says.push(
        `${loudest} was the loudest and ${softest} the softest, now they are all equally loud.`,
      );
    }
    if (tones && eq !== 'same') {
      const who = toneWords(names, tones);
      if (who === '') says.push('They are alike in tone, so their small EQ does nothing now.');
      else if (eq === 'changed') {
        says.push(`${who}, so their small EQ was set again and they are more alike now.`);
      } else {
        says.push(`${who}, so ${two ? 'both' : 'they'} got a small EQ and are more alike now.`);
      }
    }
    if (atTop) says.push(`${atTop} is at the top of its fader, so the rest came down.`);
  }
  if (withEffects.length === 1) says.push(`${withEffects[0]!} was measured before its effects.`);
  else if (withEffects.length > 1) {
    says.push(`${listed(withEffects)} were measured before their effects.`);
  }
  return says.join(' ');
}
