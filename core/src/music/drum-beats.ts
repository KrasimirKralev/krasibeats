// Where the beats and the bars of a record are, found from its drum hits alone (drum-reader.ts).
// Every place of a bar has its usual drums: kicks on one and three, snares on two and four, hats
// between. The search follows all tempos and all places in the bar at once and keeps the one way
// through the record in which the hits fall where they usually do and the tempo moves least
// (a Viterbi search over a "bar pointer", Whiteley, Cemgil and Godsill 2006). Pure.

import { Rooms, vectorLoops } from '../audio/dsp/vector-loops.ts';

/** A hit as read: seconds from the start, which curve it came from, how sure it is (0 to 1). */
export interface HeardHit {
  time: number;
  /** Index into HEARD: kick, snare, tom, hat, cymbal. */
  curve: number;
  strength: number;
}

export interface Meter {
  /** The tempo may move at every pulse. */
  pulses: number;
  /** How many quarter notes a pulse lasts. */
  quarters: number;
  /** A pulse is cut into this many: sixteenths, or the thirds of a beat that swings. */
  steps: number;
  /** For each curve, how much of its hits falls on each step of the bar (adds up to 1). */
  places: readonly (readonly number[])[];
}

export interface Beats {
  meter: Meter;
  /** Seconds of every pulse, and which pulse of its bar it is. */
  times: number[];
  places: number[];
  /** Mean log-likelihood of a hit: how well the hits fit, to compare meters. */
  fit: number;
}

const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0;

/**
 * The way between seconds and places, which are counted in beats from `times[0]` (two beats at
 * least); before the first and after the last beat the usual tempo goes on.
 */
export function beatLine(times: readonly number[]) {
  const last = times.length - 1;
  const every = median(times.slice(1).map((time, i) => time - times[i]!));
  const place = (seconds: number) => {
    if (seconds < times[0]!) return (seconds - times[0]!) / every;
    if (seconds > times[last]!) return last + (seconds - times[last]!) / every;
    let [low, high] = [0, last];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (times[middle]! <= seconds) low = middle;
      else high = middle;
    }
    return low + (seconds - times[low]!) / (times[high]! - times[low]!);
  };
  const moment = (at: number) => {
    if (at < 0) return times[0]! + at * every;
    if (at >= last) return times[last]! + (at - last) * every;
    const low = Math.floor(at);
    return times[low]! + (at - low) * (times[low + 1]! - times[low]!);
  };
  return { every, place, moment };
}

/** The search looks 200 times a second. */
const FRAME = 0.005;
/** Quarter notes a minute; where eighths are counted they are quicker still. */
const SLOWEST_BPM = 55;
const FASTEST_BPM = 215;
const FASTEST_IN_EIGHTHS = 300;
/** Hits of a player, and of the reader, lie this far from the line (seconds). */
const LOOSE = 0.013;
/** What a hit costs that lies on no line at all. */
const NOWHERE = 0.02;
/** What a change of the tempo by one percent costs, and any change at all. */
const PER_PERCENT = 0.8;
const ANY_CHANGE = 0.7;
/** The widest change from one pulse to the next. */
const WIDEST = 0.05;

/** Rates per sixteenth of a bar in 4/4, measured on 491 performances of the Groove MIDI set. */
const COMMON = {
  kick: [75, 4, 16, 26, 29, 7, 23, 16, 49, 10, 25, 17, 28, 10, 20, 11],
  snare: [12, 5, 9, 8, 60, 6, 9, 12, 14, 9, 11, 8, 58, 8, 13, 14],
  tom: [10, 3, 7, 4, 8, 4, 8, 6, 10, 6, 9, 6, 13, 8, 14, 8],
  hat: [60, 13, 52, 17, 61, 15, 54, 17, 55, 16, 52, 14, 62, 13, 46, 13],
  cymbal: [37, 5, 19, 5, 28, 5, 22, 7, 29, 6, 19, 5, 26, 4, 19, 5],
};
/**
 * The same for the thirds of the beats in a bar that swings, on the 12 of them that do. Hats and
 * rides are lower on the middle third than measured there: most of those 12 play all three.
 */
const SWINGING = {
  kick: [91, 9, 41, 3, 2, 66, 79, 13, 44, 3, 8, 45],
  snare: [19, 7, 5, 107, 6, 10, 29, 12, 20, 95, 7, 22],
  tom: [8, 5, 6, 8, 5, 10, 8, 6, 12, 12, 9, 13],
  hat: [63, 30, 60, 80, 30, 67, 68, 30, 59, 81, 30, 58],
  cymbal: [43, 12, 26, 25, 12, 31, 24, 12, 23, 30, 12, 21],
};
const shares = (rows: Record<string, number[]>) =>
  Object.values(rows).map((row) => {
    const sum = row.reduce((a, b) => a + b, 0);
    return row.map((v) => v / sum);
  });

export const FOUR: Meter = { pulses: 4, quarters: 1, steps: 4, places: shares(COMMON) };
const FOUR_SWINGING: Meter = { ...FOUR, steps: 3, places: shares(SWINGING) };

/**
 * How much falls between the beats for every hit on one, averaged from the two tables: on the three
 * other sixteenths of a beat, and on the middle and the last third of one that swings.
 */
const BETWEEN = {
  kick: { straight: [0.17, 0.46, 0.39], swinging: [0.18, 1.1] },
  snare: { straight: [0.2, 0.29, 0.29], swinging: [0.13, 0.22] },
  tom: { straight: [0.5, 0.75, 0.6], swinging: [0.7, 1.1] },
  hat: { straight: [0.24, 0.87, 0.27], swinging: [0.41, 0.84] },
  cymbal: { straight: [0.16, 0.6, 0.18], swinging: [0.39, 0.82] },
};

/**
 * The bar of a time signature, counted in quarters or, where its lower number is 8 or 16, in those;
 * quarters can swing. No set of recorded drums holds enough of the others to measure them as 4/4
 * was, so only what they share is in here: the kick begins the bar, snares answer it, hats play on.
 */
export function meterOf([num, den]: readonly [number, number], swinging = false): Meter {
  const quarters = den <= 4 ? 1 : 4 / den;
  const steps = swinging && quarters === 1 ? 3 : 4 * quarters;
  const pulses = den < 4 ? (num * 4) / den : num;
  if (pulses === 4 && quarters === 1) return swinging ? FOUR_SWINGING : FOUR;
  // 6/8, 9/8 and 12/8 go in threes.
  const threes = den === 8 && num % 3 === 0;
  const places = (
    drum: keyof typeof BETWEEN,
    [start, answer, pulse, between]: [number, number, number, number],
  ) => {
    const mean = (start + (pulses - 1) * pulse) / pulses;
    const others = BETWEEN[drum][steps === 3 ? 'swinging' : 'straight'];
    return Array.from({ length: pulses * steps }, (_, i) => {
      if (i === 0) return start;
      if (i % steps !== 0) return quarters === 1 ? mean * others[(i % steps) - 1]! : between;
      return threes && (i / steps) % 3 === 0 ? answer : pulse;
    });
  };
  return {
    pulses,
    quarters,
    steps,
    places: shares({
      kick: places('kick', [60, 25, 14, 8]),
      snare: places('snare', [8, 50, 18, 8]),
      tom: places('tom', [8, 8, 8, 6]),
      hat: places('hat', [40, 40, 40, 16]),
      cymbal: places('cymbal', [40, 25, 20, 6]),
    }),
  };
}

/** How much of the hits falls on the thirds of a beat instead of its sixteenths, or on those of one that swings. */
const OTHERS = 0.12;

interface Space {
  /** Frames per pulse of each tempo. */
  periods: number[];
  /** Where the states of each tempo start: one per frame of the bar, then what fills up sixteen. */
  starts: number[];
  size: number;
}

function space(meter: Meter, bpm: number | undefined): Space {
  const frames = (tempo: number) => ((60 / tempo) * meter.quarters) / FRAME;
  const fastest = bpm ? bpm * ABOUT : meter.quarters < 1 ? FASTEST_IN_EIGHTHS : FASTEST_BPM;
  const slowest = bpm ? bpm / ABOUT : SLOWEST_BPM;
  const periods: number[] = [];
  for (let p = Math.floor(frames(fastest)); p <= Math.ceil(frames(slowest)); p++) periods.push(p);
  const rooms = new Rooms();
  const starts = periods.map((p) => rooms.take(p * meter.pulses));
  return { periods, starts, size: rooms.count };
}

/** Bytes that a search takes for its way back through the record, by far the most of its memory. */
export function roomForBeats(seconds: number, timeSig: readonly [number, number]): number {
  const meter = meterOf(timeSig);
  return Math.ceil(seconds / FRAME) * meter.pulses * space(meter, undefined).periods.length;
}

/** The log-likelihood of a hit in every state, for each curve; two bars, to read on past the end. */
function likelihoods(meter: Meter, { periods, starts, size }: Space): Float32Array[] {
  const { quarters, steps } = meter;
  const bell = (d: number) => Math.exp(-0.5 * (d / LOOSE) ** 2);
  // The other way to cut a quarter note.
  const cut = steps === 3 ? 4 : 3;
  const others = meter.pulses * quarters * (cut - 1);
  return meter.places.map((places) => {
    const out = new Float32Array(2 * size);
    for (const [k, period] of periods.entries()) {
      const step = (period * FRAME) / steps;
      const part = (period * FRAME) / quarters / cut;
      const bar = places.length;
      const long = period * meter.pulses;
      for (let i = 0; i < long; i++) {
        const t = i * FRAME;
        const near = Math.round(t / step);
        let sum = 0;
        for (let c = near - 1; c <= near + 1; c++)
          sum += (1 - OTHERS) * places[(c + bar) % bar]! * bell(t - c * step);
        const n = Math.round(t / part);
        if (n % cut !== 0) sum += (OTHERS / others) * bell(t - n * part);
        const score = Math.log(sum * bar * step + NOWHERE * LOOSE * 2.5);
        out[2 * starts[k]! + i] = score;
        out[2 * starts[k]! + long + i] = score;
      }
    }
    return out;
  });
}

/** A tempo that is given is searched this far around. */
const ABOUT = 1.07;
/** After so many frames the values are made small again, so that they stay exact. */
const LEVEL = 2000;

/**
 * The best way through the record for one meter, or null when there is nothing to go by. With `bpm`
 * only at about that many quarter notes a minute.
 */
export function trackBeats(
  hits: readonly HeardHit[],
  seconds: number,
  meter = FOUR,
  bpm?: number,
): Beats | null {
  if (hits.length < 8) return null;
  const all = space(meter, bpm);
  const { periods, starts, size } = all;
  const { pulses } = meter;
  const frames = Math.ceil(seconds / FRAME) + 1;
  const count = periods.length;
  const reach = periods.map((p) => Math.max(1, Math.round(p * WIDEST)));
  const widest = Math.max(...reach);
  const ways = 2 * widest + 1;
  const longest = Math.max(...periods) * pulses;

  const rooms = new Rooms();
  // A state that only moves on keeps its place in this list: place = position in the bar - frame.
  const values = rooms.take(size);
  const nowhere = rooms.take(longest + 16);
  const strength = rooms.take(1);
  const scoresAt = meter.places.map(() => rooms.take(2 * size + 16));
  // For each pulse of the bar what arrives there at every tempo, with nothing around it.
  const row = Math.ceil(count / 4) * 4;
  const arrived = meter.places[0]
    ? Array.from({ length: pulses }, () => rooms.take(row + ways))
    : [];
  const best = Array.from({ length: pulses }, () => rooms.take(row));
  const whence = Array.from({ length: pulses }, () => rooms.take(row));
  const cost = rooms.take(ways * row);
  const { memory, whole, climb, multiply } = vectorLoops(rooms);

  for (const [i, scores] of likelihoods(meter, all).entries()) memory.set(scores, scoresAt[i]!);
  for (const at of arrived) memory.fill(-Infinity, at, at + row + ways);
  memory.fill(Infinity, cost, cost + ways * row);
  for (const [k, period] of periods.entries())
    for (let n = -reach[k]!; n <= reach[k]!; n++) {
      const from = periods[k + n];
      if (from === undefined) continue;
      memory[cost + (n + widest) * row + k] =
        n === 0 ? 0 : ANY_CHANGE + PER_PERCENT * 100 * Math.abs(Math.log(from / period));
    }

  const byFrame = new Map<number, HeardHit[]>();
  for (const h of hits) {
    const f = Math.max(0, Math.min(frames - 1, Math.round(h.time / FRAME)));
    const list = byFrame.get(f);
    if (list) list.push(h);
    else byFrame.set(f, [h]);
  }
  /** Where the state at the start of each pulse lies now; one place further down every frame. */
  const at = new Int32Array(pulses * count);
  const low = new Int32Array(pulses * count);
  const long = new Int32Array(pulses * count);
  for (let b = 0; b < pulses; b++)
    for (const [k, period] of periods.entries()) {
      low[b * count + k] = values + starts[k]!;
      long[b * count + k] = period * pulses;
      at[b * count + k] = values + starts[k]! + b * period;
    }
  const came = new Uint8Array(frames * pulses * count);
  let gone = 0;
  for (let f = 0; f < frames; f++) {
    if (f > 0) {
      for (let i = 0; i < at.length; i++) {
        const next = at[i]! - 1;
        at[i] = next < low[i]! ? next + long[i]! : next;
      }
      for (let b = 0; b < pulses; b++) {
        const into = arrived[b]! + widest;
        for (let k = 0; k < count; k++) memory[into + k] = memory[at[b * count + k]!]!;
        climb(best[b]!, whence[b]!, arrived[b]!, cost, row, ways, row);
        const [from, way, kept] = [best[b]!, whence[b]!, (f * pulses + b) * count];
        for (let k = 0; k < count; k++) {
          memory[at[b * count + k]!] = memory[from + k]!;
          came[kept + k] = whole[way + k]!;
        }
      }
    }
    for (const h of byFrame.get(f) ?? []) {
      memory[strength] = h.strength;
      const scores = scoresAt[h.curve]!;
      for (let k = 0; k < count; k++) {
        const bar = periods[k]! * pulses;
        const [s, blocks] = [starts[k]!, Math.ceil(bar / 16)];
        // Position in the bar = place + frame. The second row that is always counted goes nowhere.
        const into = values + s;
        multiply(into, strength, scores + 2 * s + (f % bar), 2, 1, blocks, 0, nowhere - into);
      }
    }
    if (f % LEVEL === LEVEL - 1) {
      let top = -Infinity;
      for (const [k, s] of starts.entries())
        for (let i = values + s; i < values + s + periods[k]! * pulses; i++)
          if (memory[i]! > top) top = memory[i]!;
      for (let i = values; i < values + size; i++) memory[i]! -= top;
      gone += top;
    }
  }
  // Back from the best end, pulse by pulse.
  let [k, position] = [0, 0];
  let top = -Infinity;
  for (const [n, s] of starts.entries()) {
    const bar = periods[n]! * pulses;
    for (let i = 0; i < bar; i++) {
      if (memory[values + s + i]! <= top) continue;
      top = memory[values + s + i]!;
      [k, position] = [n, (i + frames - 1) % bar];
    }
  }
  let b = Math.floor(position / periods[k]!);
  let f = frames - 1 - (position - b * periods[k]!);
  const times: number[] = [];
  const places: number[] = [];
  while (f >= 0) {
    times.push(f * FRAME);
    places.push(b);
    if (f === 0) break;
    k += came[(f * pulses + b) * count + k]! - widest;
    f -= periods[k]!;
    b = (b + pulses - 1) % pulses;
  }
  // One beat has no tempo.
  if (times.length < 2) return null;
  const weight = hits.reduce((a, h) => a + h.strength, 0);
  return {
    meter,
    times: times.reverse(),
    places: places.reverse(),
    fit: (gone + top) / Math.max(weight, 1e-9),
  };
}

/** Two hits of a pattern that comes back lie this close (s). */
const SAME = 0.04;
/** So much of what is played has to come back half a bar later for a bar to be two. */
const ALIKE = 0.6;
/** Kick and snare: hats and rides go on evenly, whatever the bar, and toms come and go. */
const TELLING = [0, 1];
/** A drum that is hit less often than this tells nothing. */
const ENOUGH = 8;

/** Whether the two halves of a bar sound the same: maybe two bars were taken for one. */
function halvesAlike(hits: readonly HeardHit[], { times, meter }: Beats): boolean {
  const line = beatLine(times);
  let known = false;
  for (const sort of TELLING) {
    const own = hits.filter((h) => h.curve === sort).map((h) => h.time);
    let [all, back] = [0, 0];
    let next = 0;
    for (const time of own) {
      const later = line.moment(line.place(time) + meter.pulses / 2);
      while (next < own.length && own[next]! < later - SAME) next++;
      if (next === own.length) break;
      all++;
      if (own[next]! <= later + SAME) back++;
    }
    if (all < ENOUGH) continue;
    if (back < ALIKE * all) return false;
    known = true;
  }
  return known;
}

/**
 * A tempo the record does not have gives itself away: the hits lie worse on it by at least this much
 * than on the one that was found (65 performances of the Groove MIDI set, tried an eighth and a
 * fifth faster and slower).
 */
const WORSE = 0.6;

/** Whether a search at a tempo that was asked for found one that is there, given the free searches. */
export const isThere = (found: Beats, free: readonly Beats[]) =>
  free.every((search) => found.fit > search.fit - WORSE);

/** What the hits of a record are searched for. */
export interface Count {
  timeSig: readonly [number, number];
  /** About how many quarter notes a minute; any when left out. */
  bpm?: number;
  /** Only beats that swing, or only straight ones; both when left out. */
  swinging?: boolean;
}

/**
 * The beats of a record in the bars of a time signature, for readBars to choose from: the best
 * straight ones and the best ones that swing, and in other bars than 4/4 those at twice the tempo
 * too when the halves of a bar are alike. None when there are too few hits.
 */
export function findBeats(
  hits: readonly HeardHit[],
  seconds: number,
  { timeSig, bpm, swinging }: Count,
): Beats[] {
  if (swinging === undefined) {
    return [false, true].flatMap((swings) =>
      findBeats(hits, seconds, { timeSig, bpm, swinging: swings }),
    );
  }
  const meter = meterOf(timeSig, swinging);
  // The steps are sixteenths at the finest: a bar of 3/32 ends in the middle of one.
  if (!Number.isInteger(meter.pulses * meter.steps)) return [];
  // Eighths and sixteenths are counted one by one: whether they swing makes no difference.
  if (swinging && meter.quarters < 1) return [];
  const beats = trackBeats(hits, seconds, meter, bpm);
  if (!beats) return [];
  if (bpm !== undefined || meter.pulses === 4 || !halvesAlike(hits, beats)) return [beats];
  const twice = (2 * 60 * meter.quarters) / beatLine(beats.times).every;
  return [beats, trackBeats(hits, seconds, meter, twice)].filter((found) => found !== null);
}
