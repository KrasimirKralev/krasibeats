// From the hits heard on a record and its beats to notes on the lines of a song: a bar of the
// record becomes a bar of the song, whatever the tempo of either. Pure.
import type { DrumId } from '../model/types.ts';
import { beatLine } from './drum-beats.ts';

export interface RecordHit {
  /** Seconds from the start of the record. */
  time: number;
  drum: DrumId;
  /** How loud the hit is on the record, in dB; only the differences count. */
  loud: number;
}

/** Where the beats of a record lie. Places on it are counted in beats, 0 being `times[0]`. */
export interface RecordBeats {
  /** Seconds of every beat, in order; at least two. */
  times: readonly number[];
  /** Index of a beat that starts a bar. */
  first: number;
  /** Beats in a bar. */
  perBar: number;
  /** Quarter notes in a beat: 1, or 0.5 when it is an eighth (as in 7/8). */
  quarters: number;
  /** The cut of a beat that swings: thirds for its eighths, sixths for its sixteenths; else 0. */
  swing?: Swing;
}
export type Swing = 0 | 3 | 6;

/**
 * Below this much certainty of the tempo and the start of the bar, the player is told to check: of
 * the 13 songs of MDB Drums above it none was counted wrong, of the 10 below it four were.
 */
export const UNSURE = 0.9;

export interface RecordNote {
  /** Quarter notes from the start of the first bar with drums. */
  beat: number;
  drum: DrumId;
  velocity: number;
}

export interface DrumsOfRecord {
  notes: RecordNote[];
  /** Whole bars, in quarter notes. */
  length: number;
  /** Quarter notes a minute: exact for a record made to a click, the usual one for others. */
  tempo: number;
  /** Whether one tempo fits the whole record. */
  steady: boolean;
  /** Where the first bar with drums starts on the record, in seconds; below 0 when before it. */
  start: number;
}

/** record: every place of the bar as early or late as it usually is there; grid: on the lines. */
export const RECORD_FEELS = ['record', 'grid'] as const;
export type RecordFeel = (typeof RECORD_FEELS)[number];

/** How far from its line a hit lies when a good drummer plays it and the reader hears it (s). */
const LOOSE = 0.012;

// ---- the beats, exactly ------------------------------------------------------------------

/** The nearest sixteenth, or the nearest third of a beat, or sixth, when that is nearer. */
function nearLine(place: number, quarters: number, swing: Swing): number {
  const straight = Math.round(place * 4 * quarters) / (4 * quarters);
  const thirds = swing || 3;
  const third = Math.round(place * thirds) / thirds;
  return Math.abs(place - straight) <= Math.abs(place - third) ? straight : third;
}

interface Pair {
  place: number;
  time: number;
}

const median = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.toSorted((a, b) => a - b)[values.length >> 1]!;

/** The first and the last of many numbers: a long record has more than a call takes arguments. */
function ends(values: readonly number[]) {
  let [least, most] = [Infinity, -Infinity];
  for (const v of values) {
    least = Math.min(least, v);
    most = Math.max(most, v);
  }
  return { least, most };
}

/** The line `time = at + every × place` through weighted pairs; null when they say too little. */
function lineThrough(pairs: readonly Pair[], weight: (p: Pair) => number) {
  let [sum, x, y, xx, xy] = [0, 0, 0, 0, 0];
  for (const p of pairs) {
    const w = weight(p);
    sum += w;
    x += w * p.place;
    y += w * p.time;
    xx += w * p.place * p.place;
    xy += w * p.place * p.time;
  }
  const spread = sum * xx - x * x;
  if (!(spread > 1e-6 * sum * sum)) return null;
  const every = (sum * xy - x * y) / spread;
  return { at: (y - every * x) / sum, every };
}

/** A record made to a click never strays further from one tempo than this (seconds). */
const STEADY = 0.012;

/** The one tempo of the whole record, or null when it moves. */
function oneTempo(pairs: readonly Pair[]) {
  let kept = pairs;
  let line = lineThrough(kept, () => 1);
  for (let round = 0; line && round < 6; round++) {
    const { at, every } = line;
    const off = (p: Pair) => Math.abs(p.time - at - every * p.place);
    const limit = Math.max(1.2 * STEADY, 3 * median(kept.map(off)));
    kept = pairs.filter((p) => off(p) <= limit);
    line = lineThrough(kept, () => 1);
  }
  if (!line) return null;
  // Eight beats at a time: their middle must lie on the line, all the way through.
  const groups = new Map<number, number[]>();
  for (const p of pairs) {
    const group = Math.floor(p.place / 8);
    const list = groups.get(group) ?? [];
    list.push(p.time - line.at - line.every * p.place);
    groups.set(group, list);
  }
  const full = [...groups.values()].filter((list) => list.length >= 4).map(median);
  const strays = full.filter((m) => Math.abs(m) > STEADY).length;
  return full.length > 0 && strays <= full.length * 0.05 ? line : null;
}

/** The beats moved onto what is played: the search that found them works in steps of 5 ms. */
export function exactBeats(
  times: readonly number[],
  hits: readonly RecordHit[],
  quarters = 1,
  swing: Swing = 0,
) {
  let exact = [...times];
  for (let round = 0; round < 2; round++) {
    const beats = beatLine(exact);
    const pairs = hits.flatMap(({ time }): Pair[] => {
      const place = nearLine(beats.place(time), quarters, swing);
      return Math.abs(beats.moment(place) - time) < 3 * LOOSE ? [{ place, time }] : [];
    });
    const line = oneTempo(pairs);
    if (line) {
      return { times: exact.map((_, k) => line.at + k * line.every), steady: true };
    }
    pairs.sort((a, b) => a.place - b.place);
    let [from, to] = [0, 0];
    exact = exact.map((time, k) => {
      while (from < pairs.length && pairs[from]!.place < k - 6) from++;
      while (to < pairs.length && pairs[to]!.place <= k + 6) to++;
      const near = pairs.slice(from, to);
      if (near.length < 4) return time;
      const here = lineThrough(near, (p) => Math.exp(-0.5 * ((p.place - k) / 2.5) ** 2));
      const moved = here && here.at + here.every * k;
      return moved !== null && Math.abs(moved - time) < 0.04 ? moved : time;
    });
  }
  return { times: exact, steady: false };
}

// ---- the lines ---------------------------------------------------------------------------

interface Division {
  parts: number;
  /** How much better than the first of its list it has to fit. */
  costs: number;
}
/** The ways to divide a quarter note, the usual one of the record first, then its rival. */
const DIVISIONS: Record<Swing, [Division, Division, ...Division[]]> = {
  0: [
    { parts: 4, costs: 0 },
    { parts: 3, costs: 2.5 },
    { parts: 8, costs: 6 },
    { parts: 6, costs: 6.5 },
  ],
  3: [
    { parts: 3, costs: 0 },
    { parts: 4, costs: 2.5 },
    { parts: 6, costs: 4 },
    { parts: 8, costs: 8.5 },
  ],
  6: [
    { parts: 6, costs: 0 },
    { parts: 4, costs: 2.5 },
    { parts: 8, costs: 8.5 },
  ],
};
/** A hit further than three times LOOSE from every line tells nothing more. */
const WORST = -4.5;

/** How well the hits of one beat lie on the lines of a division, 0 being perfectly. */
function fitOf(offsets: readonly number[], parts: number, seconds: number): number {
  let sum = 0;
  for (const offset of offsets) {
    const away = (offset - Math.round(offset * parts) / parts) * seconds;
    sum += Math.max(WORST, -0.5 * (away / LOOSE) ** 2);
  }
  return sum;
}

/**
 * How each beat is divided. As usual on the record unless the hits say otherwise; when many beats
 * say its rival, a beat that says little follows them.
 */
function divisions(
  places: readonly number[],
  line: ReturnType<typeof beatLine>,
  quarters: number,
  swing: Swing,
): Map<number, number> {
  const [usual, rival] = DIVISIONS[swing];
  const ways = DIVISIONS[swing].filter((d) => Number.isInteger(d.parts * quarters));
  const beats = new Map<number, number[]>();
  for (const place of places) {
    // What lies just before a beat belongs to it.
    const beat = Math.floor(place + 0.1);
    const list = beats.get(beat) ?? [];
    list.push(place - beat);
    beats.set(beat, list);
  }
  const chosen = new Map<number, number>();
  let rivals = rival.costs;
  for (let round = 0; round < 3; round++) {
    let [first, second] = [1, 1];
    for (const [beat, offsets] of beats) {
      const seconds = line.moment(beat + 1) - line.moment(beat);
      const fit = ({ parts }: Division) => fitOf(offsets, parts * quarters, seconds);
      const fits = ways.map((d) => ({
        parts: d.parts * quarters,
        fit: fit(d) - (d === rival ? rivals : d.costs),
      }));
      const best = fits.reduce((a, b) => (b.fit > a.fit ? b : a));
      chosen.set(beat, best.parts);
      // Only a beat with something between its two halves can tell the two apart.
      const more = fit(usual) - fit(rival);
      if (quarters !== 1 || Math.abs(more) < 2) continue;
      if (more > 0) first++;
      else second++;
    }
    rivals = Math.max(-4, Math.min(4, Math.log(first / second)));
  }
  return chosen;
}

// ---- notes -------------------------------------------------------------------------------

/** The softest and the loudest hit of a drum, as velocities. */
const [SOFTEST, LOUDEST] = [35, 118];
/** Places of the bar that have been played this often show how the drummer places them. */
const OFTEN = 6;

/** The loudness of a drum's hits against its own loud ones; the kit plays 40 dB over 1 to 127. */
function velocities(hits: readonly RecordHit[]): number[] {
  const loud = new Map<DrumId, number>();
  for (const drum of new Set(hits.map((h) => h.drum))) {
    const levels = hits.filter((h) => h.drum === drum).map((h) => h.loud);
    loud.set(drum, levels.toSorted((a, b) => a - b)[Math.floor(levels.length * 0.85)]!);
  }
  return hits.map(({ drum, loud: level }) =>
    Math.round(Math.max(SOFTEST, Math.min(LOUDEST, 108 * 10 ** ((level - loud.get(drum)!) / 40)))),
  );
}

/** The drums of the record as notes, or null when there is not one hit. */
export function drumsOfRecord(
  hits: readonly RecordHit[],
  beats: RecordBeats,
  feel: RecordFeel = 'record',
): DrumsOfRecord | null {
  if (hits.length === 0) return null;
  const { first, perBar, quarters, swing = 0 } = beats;
  const { times, steady } = exactBeats(beats.times, hits, quarters, swing);
  const clock = beatLine(times);
  const places = hits.map((h) => clock.place(h.time));
  const divided = divisions(places, clock, quarters, swing);
  const lines = places.map((place) => {
    const beat = Math.floor(place + 0.1);
    const parts = divided.get(beat)!;
    return beat + Math.round((place - beat) * parts) / parts;
  });
  const startBar = Math.floor((ends(lines).least - first) / perBar + 1e-6);
  const zero = first + startBar * perBar;
  const hard = velocities(hits);

  // How early or late each drum usually is at each place of the bar.
  const inBar = (line: number) => {
    const place = (((line - first) % perBar) + perBar) % perBar;
    return Math.round(place * 24) % (24 * perBar);
  };
  const habits = new Map<string, number[]>();
  for (const [i, { drum }] of hits.entries()) {
    const key = `${drum} ${inBar(lines[i]!)}`;
    const list = habits.get(key) ?? [];
    list.push(places[i]! - lines[i]!);
    habits.set(key, list);
  }
  // Counted once for all hits of a line: a long record has thousands of them.
  const usual = new Map<string, number>();
  for (const [key, list] of habits) {
    const late = feel === 'grid' || list.length < OFTEN ? 0 : median(list);
    // Under 4 ms nobody hears it, and the notes stay easy to edit on their lines.
    usual.set(key, Math.abs(late) * clock.every < 0.004 ? 0 : late);
  }
  const habit = (drum: DrumId, line: number) => usual.get(`${drum} ${inBar(line)}`)!;

  const notes = new Map<string, RecordNote>();
  for (const [i, { drum }] of hits.entries()) {
    const line = lines[i]!;
    const key = `${drum} ${Math.round(line * 48)}`;
    const beat = Math.max(0, line - zero + habit(drum, line)) * quarters;
    const velocity = Math.max(hard[i]!, notes.get(key)?.velocity ?? 0);
    notes.set(key, { beat: Math.round(beat * 1e4) / 1e4, drum, velocity });
  }
  // A hi-hat is open or closed, never both at once.
  for (const key of [...notes.keys()]) {
    if (key.startsWith('hatOpen ')) notes.delete(key.replace('hatOpen', 'hatClosed'));
  }
  const last = ends(lines).most - zero;
  return {
    notes: [...notes.values()].sort((a, b) => a.beat - b.beat),
    length: (Math.floor(last / perBar + 1e-6) + 1) * perBar * quarters,
    tempo: tempoOf((60 * quarters) / clock.every, steady),
    steady,
    start: clock.moment(zero),
  };
}

/** A click runs at a whole number when it is this close to one. */
function tempoOf(bpm: number, steady: boolean): number {
  if (!steady) return Math.round(bpm * 10) / 10;
  const whole = Math.round(bpm);
  return Math.abs(bpm - whole) < 0.03 ? whole : Math.round(bpm * 100) / 100;
}
