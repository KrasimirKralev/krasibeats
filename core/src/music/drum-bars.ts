// Which reading of the found beats is right. The search of drum-beats.ts puts its beats on the hits,
// but now and then it counts at half or twice the tempo, and often it takes the wrong beat for the
// first one of the bar. Here 44 readings of the same beats, 36 of beats that swing, are weighed by
// where in the bar the hits would fall, and by what was heard in the rest of the music
// (beat-hints.ts). The weights were fitted to 393 performances of the Groove MIDI set (Gillick,
// Roberts, Engel, Eck and Bamman 2019, CC BY 4.0) with the reader's mistakes imitated. Pure.
import { agreementWith } from './beat-hints.ts';
import type { Agreement, BeatHints } from './beat-hints.ts';
import { beatLine } from './drum-beats.ts';
import type { Beats, HeardHit } from './drum-beats.ts';
import type { RecordBeats, Swing } from './drums-of-record.ts';

export interface Bars extends RecordBeats {
  /** Quarter notes a minute, as counted here. */
  bpm: number;
  /** 0 to 1: how sure it is that neither the tempo nor the start of the bar is another one. */
  sure: number;
}

/** What a hit on each sixteenth of a 4/4 bar says for a reading, for the five sorts of hits. */
// prettier-ignore
const PLACES = [
  [4.29, -5.28, -1.78, 3.4, 0.32, -2.49, 0.7, -0.43, 0.28, 0.04, -0.36, 0.63, 1.95, -0.84, -0.77, -1.36],
  [-1.78, -5.17, -0.35, 3.29, 1.83, -1.12, -0.59, 2.09, 1.94, 3.02, -0.07, 2.96, 4.07, 1.53, 3.17, 2.97],
  [0.48, -4.99, -3.7, -4.13, -4.22, -8.25, 0.64, 2.21, 0.25, 1.32, -2.05, 2.26, 3.33, 3.18, 3.36, 4.61],
  [1.77, -1.99, 1.44, 0.72, 1.64, -0.62, -0.13, 1.08, -0.52, 0.21, 0.9, -1.15, 0.94, -0.22, -0.17, -1.61],
  [2.18, -2.78, 1.46, -4.48, 0.47, -1.46, 0.19, 0.02, 0.17, -0.76, -1.99, -0.76, 0.92, -1.19, -0.19, 1.3],
];
/** The same for a cymbal struck after a while without one, together with a kick: a new part begins. */
// prettier-ignore
const NEW_PART = [
  3.68, 3.47, -3.08, -0.15, 0.11, -5.48, -0.06, 3.2, 1.14, -2.48, -0.77, -2.84, -1.6, -1.88, -0.09, -0.15,
];
/** For the hits that fall on no sixteenth. */
const BESIDE = [-0.78, -1.26, -2.66, -1.07, -1.17];
/** For the tempo, in octaves from 115 bpm: itself, its square, far above and far below. */
const TEMPO = [0.05, -1.8, -0.65, -1.7];
/** For how many kicks, snares and hats there are in a beat, as a logarithm, and for its square. */
const MANY: [curve: number, much: number, square: number][] = [
  [0, 0.01, -0.48],
  [1, -0.13, -0.68],
  [3, -0.1, -0.33],
];
const [KICK, CYMBAL] = [0, 4];
/** Hits this far from their sixteenth (s) still count as on it. */
const LOOSE = 0.02;

/** Beats of the search in one beat, and which of its places starts a bar. */
type Reading = readonly [beats: number, start: number];
const steps = (beats: number, count: number, step: number) =>
  Array.from({ length: count }, (_, i): Reading => [beats, i * step]);
const READINGS: Reading[] = [
  ...steps(1, 8, 1 / 2),
  ...steps(2, 8, 1),
  ...steps(1 / 2, 8, 1 / 4),
  ...steps(3 / 2, 12, 1 / 2),
  ...steps(2 / 3, 8, 1 / 3),
];
/** In beats that swing it is the eighths that do or, at half the tempo, the sixteenths. */
const SWINGING: Reading[] = [...steps(1, 12, 1 / 3), ...steps(2, 24, 1 / 3)];

/** Where a hit would lie if the beat were straight: its last third is the second half of it. */
function straightened(place: number): number {
  const beat = Math.floor(place);
  const third = (place - beat) * 3;
  return beat + (third < 2 ? third / 4 : (third - 1) / 2);
}

const mod = (a: number, b: number) => ((a % b) + b) % b;

/** The nearest of some moments in order, in seconds from `t`. */
function nearest(moments: readonly number[], t: number): number {
  let [low, high] = [0, moments.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (moments[middle]! < t) low = middle + 1;
    else high = middle;
  }
  return Math.min(
    Math.abs((moments[low] ?? Infinity) - t),
    Math.abs((moments[low - 1] ?? -Infinity) - t),
  );
}

/** The hits as the weights want them: each sort's strength against its own strong ones. */
function weighed(hits: readonly HeardHit[]) {
  const strong = PLACES.map((_, curve) => {
    const all = hits.filter((h) => h.curve === curve).map((h) => h.strength);
    all.sort((a, b) => a - b);
    return all[Math.floor(0.9 * (all.length - 1))] ?? 1;
  });
  return hits.map((h) => ({ ...h, weight: Math.min(1, h.strength / strong[h.curve]!) }));
}

/** Readings of 4/4 beats and how likely each of them is, the likeliest first. */
function readings(
  hits: readonly HeardHit[],
  beats: Beats,
  seconds: number,
  agrees: Agreement | null,
) {
  const line = beatLine(beats.times);
  const swings = beats.meter.steps === 3;
  const all = weighed(hits).map((h) => ({ ...h, place: line.place(h.time) }));
  const cymbals = all.filter((h) => h.curve === CYMBAL);
  const kicks = all.filter((h) => h.curve === KICK).map((h) => h.time);
  const scored = (swings ? SWINGING : READINGS).map(([size, start]) => {
    const beat = line.every * size;
    const bars = Math.max(1, seconds / beat / 4);
    const sixteenth = (place: number) =>
      ((swings ? straightened(place - start) : place - start) / size) * 4;
    const on = PLACES.map((row) => row.map(() => 0));
    const beside = PLACES.map(() => 0);
    const many = PLACES.map(() => 0);
    for (const { curve, weight, place } of all) {
      const at = sixteenth(place);
      const slot = Math.round(at);
      const near = Math.exp(-0.5 * (((at - slot) * beat) / 4 / LOOSE) ** 2);
      on[curve]![mod(slot, 16)]! += weight * near;
      beside[curve]! += weight * (1 - near);
      many[curve]! += weight;
    }
    let score = 0;
    const part = (sum: number) => Math.min(1, sum / bars);
    PLACES.forEach((row, c) => row.forEach((w, slot) => (score += w * part(on[c]![slot]!))));
    BESIDE.forEach((w, c) => (score += (w * beside[c]!) / bars / 4));
    let alone = cymbals.filter((h, i) => h.time - (cymbals[i - 1]?.time ?? -9) > 1.5 * beat);
    if (kicks.length > 0) alone = alone.filter((h) => nearest(kicks, h.time) < 0.03);
    const parts = NEW_PART.map(() => 0);
    for (const h of alone) parts[mod(Math.round(sixteenth(h.place)), 16)]! += 0.5 / alone.length;
    NEW_PART.forEach((w, slot) => (score += w * parts[slot]!));
    const bpm = 60 / beat;
    const octaves = Math.log2(bpm / 115);
    const far = [octaves, octaves ** 2, Math.max(0, octaves - 0.6) ** 2];
    far.push(Math.max(0, -0.6 - octaves) ** 2);
    TEMPO.forEach((w, i) => (score += w * far[i]!));
    for (const [curve, much, square] of MANY) {
      const density = Math.log2(0.2 + many[curve]! / bars / 4);
      score += much * density + square * density ** 2;
    }
    if (agrees) {
      const counted = countedAt(line, size, start, seconds);
      score += agrees(counted.times, counted.firsts);
    }
    return { size, start, bpm, score };
  });
  const best = Math.max(...scored.map((r) => r.score));
  const sum = scored.reduce((a, r) => a + Math.exp(r.score - best), 0);
  return scored
    .map((r) => ({ ...r, chance: Math.exp(r.score - best) / sum }))
    .sort((a, b) => b.chance - a.chance);
}

/** The beats of a reading in the whole record, and those that begin a bar. */
function countedAt(
  line: ReturnType<typeof beatLine>,
  size: number,
  start: number,
  seconds: number,
) {
  const times: number[] = [];
  const firsts: number[] = [];
  const from = Math.ceil((line.place(-0.05) - start) / size);
  const to = Math.floor((line.place(seconds + 0.05) - start) / size);
  for (let beat = from; beat <= to; beat++) {
    const time = line.moment(start + beat * size);
    times.push(time);
    if (mod(beat, 4) === 0) firsts.push(time);
  }
  return { times, firsts };
}

/** How many hits fall on the middle third of a beat for every one on its last third. */
function middleThirds(hits: readonly HeardHit[], line: ReturnType<typeof beatLine>): number {
  const on = [0, 0, 0];
  for (const { time } of hits) on[mod(Math.round(line.place(time) * 3), 3)]!++;
  return on[1]! / Math.max(1, on[2]!);
}

/** A tempo that was asked for is met within this much. */
const NEAR = 0.08;

/** How well one search did, to compare it with the others. */
interface Found extends Bars {
  swing: Swing;
  worth: number;
  /** How well it goes together with what was heard in the rest of the music. */
  heard: number;
  /** In other bars than 4/4 that swing: hits on the middle third of a beat for one on the last. */
  middle?: number;
}

/** The likeliest reading of what one search found; null when none has the tempo asked for. */
function barsOf(
  hits: readonly HeardHit[],
  beats: Beats,
  seconds: number,
  near: (bpm: number) => boolean,
  agrees: Agreement | null,
): Found | null {
  const { meter, fit } = beats;
  const { quarters } = meter;
  const swings = meter.steps === 3;
  const line = beatLine(beats.times);
  if (meter.pulses !== 4 || quarters !== 1) {
    const bpm = (60 * quarters) / line.every;
    if (!near(bpm)) return null;
    const { times, places } = beats;
    const counted = {
      times,
      first: Math.max(0, places.indexOf(0)),
      perBar: meter.pulses,
      quarters,
    };
    const firsts = times.filter((_, i) => places[i] === 0);
    // Where eighths are counted one by one, nobody else hears a beat on each of them.
    const heard = (quarters === 1 && agrees?.(times, firsts)) || 0;
    const worth = fit + POINT * heard - (swings ? CLEARLY : 0);
    const middle = swings ? middleThirds(hits, line) : undefined;
    return { ...counted, swing: swings ? 3 : 0, bpm, sure: 0.5, worth, heard, middle };
  }
  const best = readings(hits, beats, seconds, agrees).find((r) => near(r.bpm));
  if (!best) return null;
  const { size, start, bpm, chance, score } = best;
  const { times, firsts } = countedAt(line, size, start, seconds);
  if (times.length < 2) return null;
  return {
    ...{ times, first: Math.max(0, times.indexOf(firsts[0]!)), perBar: 4, quarters: 1 },
    swing: !swings ? 0 : size === 2 ? 6 : 3,
    bpm,
    sure: chance,
    worth: fit + POINT * score + (swings ? ROLLING : 0),
    heard: agrees?.(times, firsts) ?? 0,
  };
}

/**
 * Straight beats or ones that swing? How well the hits lie on them tells most, then where in the bar
 * they fall: POINT is what one point of `readings` is worth. Beats that swing get a little more,
 * and where the two are DOUBT apart, the better one is right three times out of four. Chosen on the
 * same performances as the weights.
 */
const POINT = 0.02;
const ROLLING = 0.04;
const DOUBT = 0.04;
/** In other bars than 4/4 one that swings has to be better by this much. */
const CLEARLY = 0.05;
/** And in 4/4 by this much when it is a mistake that `isThirds` knows. */
const BY_FAR = 0.05;

/** So many hits on the middle third for one on the last are too many for a beat that swings. */
const ROLLS = 0.7;
const SAME_TEMPO = 0.05;

/**
 * Whether beats that swing are more likely straight eighths, three of them taken for the thirds of
 * one beat: they lie on such thirds even better than on their own beat, so the fit cannot tell.
 * They give themselves away by the straight tempo, of which they have two thirds or one, and in
 * other bars than 4/4 by a middle third as full as the last. What was heard in the rest of the music
 * can speak for them.
 */
function isThirds(swinging: Found, straight: Found): boolean {
  const ratio = swinging.bpm / straight.bpm;
  const thirds = [2 / 3, 1 / 3].some((r) => Math.abs(Math.log(ratio / r)) < SAME_TEMPO);
  if (swinging.middle === undefined) return thirds && swinging.worth - straight.worth < BY_FAR;
  return (thirds || swinging.middle > ROLLS) && swinging.heard <= straight.heard;
}

/** Below this tempo a bar whose halves are alike is more likely two (quarter notes a minute). */
const SLOW = 81;

/**
 * Of a count and the one twice as fast that findBeats adds when the halves of its bar are alike, the
 * likelier one: the one that was heard, if anything was.
 */
function oneOrTwo(one: Found, two: Found): Found {
  if (one.heard !== two.heard) return one.heard > two.heard ? one : two;
  // Three, five and seven have no halves: it was two bars. In 6/8 the second half answers the
  // first, in 12/8 it repeats it. In 6/4 and 2/4 it may do either.
  if (one.perBar % 2 === 1 || (one.quarters < 1 && one.perBar === 6)) return two;
  return one.quarters === 1 && one.bpm < SLOW ? two : one;
}

/**
 * The likeliest bars of a record, from the beats that a straight search and one for beats that swing
 * have found; with `bpm` the likeliest ones at about that tempo, or null when none can be counted
 * like that. Only 4/4 is weighed: other bars stay as they were found.
 */
export function readBars(
  hits: readonly HeardHit[],
  searches: readonly Beats[],
  seconds: number,
  { bpm, hints = [] }: { bpm?: number; hints?: readonly BeatHints[] } = {},
): Bars | null {
  const near = (tempo: number) => bpm === undefined || Math.abs(Math.log(tempo / bpm)) < NEAR;
  const agrees = agreementWith(hints);
  const all = searches.flatMap((beats) => barsOf(hits, beats, seconds, near, agrees) ?? []);
  const [straight, swinging] = [false, true].map((swings) => {
    const [one, two] = all.filter((f) => f.swing > 0 === swings);
    return one && two ? oneOrTwo(one, two) : one;
  });
  let [best, other] = [straight, swinging];
  if (straight && swinging && swinging.worth > straight.worth && !isThirds(swinging, straight))
    [best, other] = [swinging, straight];
  best ??= other;
  if (!best) return null;
  const { times, first, perBar, quarters, swing } = best;
  const clear =
    straight && swinging
      ? 1 / (1 + Math.exp(-Math.abs(straight.worth - swinging.worth) / DOUBT))
      : 1;
  return { times, first, perBar, quarters, swing, bpm: best.bpm, sure: best.sure * clear };
}
