// A bass that plays the riff: every note the reader heard (dsp/riff.ts), an octave lower or as many
// as it takes. With `vary` the same line gets a small change where a bass player makes one: into the
// next phrase, and under a chord the guitar only holds. Pure: no file, no core.
import { SCALES } from '../audio/dsp/key.ts';
import type { ListenKey, ListenRiffNote } from '../audio/listen-types.ts';
import type { BassNote } from '../audio/parts-types.ts';
import type { Beats } from '../model/types.ts';

/** A beat a foot taps, in the time of the playing, and how long an eighth note lasts there. */
export interface Pulse {
  at: Beats;
  eighth: Beats;
}

export interface RiffBassOptions {
  /** Small changes on top of the riff (default false: the riff as it is). */
  vary?: boolean;
  /**
   * Semitones from the recording to the bass, kept wherever the bass has the notes. Left out: an
   * octave down, and a phrase high on the neck another one, to where a bass plays it.
   */
  transpose?: number;
  /** Where the bars begin (beats), in the time of the playing: phrases are counted from them. */
  bars: Beats[];
  /** The beats, in the time of the playing: what keeps going under a held chord. */
  pulses: Pulse[];
  key: Pick<ListenKey, 'tonic' | 'scale' | 'pitchClasses'>;
}

/** A0 to G4: every note the bass can be given (docs/api.md, `bass.write`). */
export const LOWEST = 21;
export const HIGHEST = 67;
/** G3: over this a bass line leaves the bass. */
export const RIFF_HIGHEST = 55;
/** A phrase whose middle lies over A2 goes down another octave. */
const PHRASE_MIDDLE = 45;
/** A rest this long (beats) ends a phrase. */
const REST = 1;
/** Notes closer than this (beats) are one. */
const LEAST = 1 / 16;
/** How hard a note of ordinary strength is played: well inside one layer of the samples. */
const VELOCITY = 106;
/** Bars after which a change may lead into the next phrase; every second one a fuller one. */
const PHRASE_BARS = 2;
/** A held chord gets some movement from this length (beats) on. */
const HELD = 1.75;
/** A chord that ends this close (beats) to the next one goes over into it. */
const GAP = 0.25;

const clean = (v: number) => Math.round(v * 1e6) / 1e6 || 0;
const median = (list: number[]) =>
  [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

/** The highest note of the line: of its own accord a bass stays low, asked for it goes higher. */
const topOf = (transpose: number | undefined) => (transpose === undefined ? RIFF_HIGHEST : HIGHEST);

/** Whole octaves back into what the bass plays, so the note keeps its name. */
export function inRange(midi: number, transpose: number | undefined): number {
  let m = midi;
  while (m < LOWEST) m += 12;
  while (m > topOf(transpose)) m -= 12;
  return m;
}

/** The riff in the bass's range, phrase by phrase, so a line never breaks in the middle. */
function pitched(riff: ListenRiffNote[], transpose: number | undefined): number[] {
  const out: number[] = [];
  for (let from = 0; from < riff.length;) {
    let to = from + 1;
    while (to < riff.length && riff[to]!.beat - (riff[to - 1]!.beat + riff[to - 1]!.length) < REST)
      to++;
    let phrase = riff.slice(from, to).map((n) => n.midi + (transpose ?? -12));
    if (transpose === undefined)
      while (median(phrase) > PHRASE_MIDDLE) phrase = phrase.map((m) => m - 12);
    while (Math.min(...phrase) < LOWEST) phrase = phrase.map((m) => m + 12);
    out.push(...phrase.map((m) => inRange(m, transpose)));
    from = to;
  }
  return out;
}

/**
 * How hard each note is played: by its level against the loud notes of the recording. The strength
 * of its stroke only adds a small accent, as the finder is not sure enough of it.
 */
function velocities(riff: ListenRiffNote[]): number[] {
  const levels = riff.map((n) => n.db).sort((a, b) => a - b);
  const loud = levels[Math.floor(0.8 * (levels.length - 1))] ?? 0;
  return riff.map(({ db, strength }) => {
    const accent = strength > 0 ? 8 * (strength - 0.6) : 0;
    return Math.round(
      Math.max(45, Math.min(122, VELOCITY + 2.2 * Math.min(4, db - loud) + accent)),
    );
  });
}

/** One voice: each note ends where the next begins. */
function fitted(notes: BassNote[]): BassNote[] {
  const list = [...notes].sort((a, b) => a.beat - b.beat);
  return list
    .map((n, i) => {
      const next = list[i + 1]?.beat ?? Infinity;
      return { ...n, beat: clean(n.beat), length: clean(Math.min(n.length, next - n.beat)) };
    })
    .filter((n) => n.length >= LEAST / 2);
}

/** The notes of the key around a pitch, as a test: does this MIDI note belong? */
function inKey(key: RiffBassOptions['key']): (midi: number) => boolean {
  const steps = SCALES.find((s) => s.name === key.scale)?.steps;
  const set = new Set(steps ? steps.map((s) => (key.tonic + s) % 12) : key.pitchClasses);
  return (midi) => set.has(((midi % 12) + 12) % 12);
}

type Figure = 'walk' | 'chord' | 'drop';

/**
 * The notes that lead from `root` to `target`, a sixteenth each. walk: by the steps that lie
 * between them. chord: up the fifth and the octave of the held root. drop: from the octave of the
 * next note down to it, over the seventh and the fifth.
 */
function leading(
  figure: Figure,
  root: number,
  target: number,
  count: number,
  fits: (m: number) => boolean,
): number[] {
  const seventh = fits(target + 10) || !fits(target + 11) ? 10 : 11;
  if (figure === 'drop') return [12, seventh, 7].slice(-count).map((s) => target + s);
  if (figure === 'chord') return [7, 12].slice(0, count).map((s) => root + s);
  if (target === root) return [seventh - 12, 7].slice(0, count).map((s) => root + s);
  const side = target < root ? 1 : -1;
  const between: number[] = [];
  for (let m = target + side; m !== root; m += side) between.unshift(m);
  // Steps of the key when there are enough of them, else half steps, else the root again.
  const steps = between.filter(fits);
  const list = steps.length >= count ? steps : between;
  return Array.from({ length: count }, (_, i) => list[list.length - count + i] ?? root);
}

/** The figures in turn, so two phrases in a row never end alike. */
const FULL: Figure[] = ['walk', 'drop', 'chord'];
const SMALL: Figure[] = ['walk', 'chord'];

const softer = (v: number | undefined, by: number) => Math.max(40, (v ?? VELOCITY) - by);

/**
 * What the bass plays under a chord the guitar only holds: the root again on every beat, and its
 * octave (or fifth) on the last eighth before the next chord. A chord that comes in just ahead of a
 * beat rings over it. Where no beat was heard it is held too.
 */
function pulsed(n: BassNote, next: Beats, o: RiffBassOptions): BassNote[] {
  const end = n.beat + n.length;
  const into = next - end < GAP;
  const to = into ? next : end;
  const inside = o.pulses.filter(
    (p) => p.at > n.beat + 1.4 * p.eighth && p.at < to - 0.6 * p.eighth,
  );
  const [first] = inside;
  if (!first) return [{ ...n }];
  /** How early or late it is played; null when it is no eighth at all but a place between two. */
  const lean = (at: Beats): number | null => {
    const steps = (at - first.at) / first.eighth;
    const off = steps - Math.round(steps);
    return Math.abs(off) < 0.3 ? off * first.eighth : null;
  };
  const from = lean(n.beat) ?? 0;
  const till = lean(to);
  const starts = inside.map(
    (p) => p.at + from + (((till ?? from) - from) * (p.at - n.beat)) / (to - n.beat),
  );
  const { eighth } = inside[inside.length - 1]!;
  const tail = into && till !== null ? to - eighth : Infinity;
  const beats = [n.beat, ...starts.filter((at) => at < tail - 0.6 * eighth)];
  const out = beats.map((beat, k): BassNote => {
    const length = Math.min(beats[k + 1] ?? end, tail) - beat;
    return { ...n, beat, length, velocity: softer(n.velocity, k ? 6 : 0) };
  });
  if (tail < Infinity) {
    const top = topOf(o.transpose);
    const up = [12, 7].find((s) => n.midi + s <= (s === 12 ? top - 7 : top)) ?? 0;
    const velocity = softer(n.velocity, 10);
    out.push({ midi: n.midi + up, beat: tail, length: end - tail, velocity });
  }
  return out;
}

/** The changes a bass player makes; everything else stays the riff. */
function varied(notes: BassNote[], o: RiffBassOptions): BassNote[] {
  const fits = inKey(o.key);
  const out: BassNote[] = [];
  notes.forEach((n, i) => {
    const next = notes[i + 1]?.beat ?? Infinity;
    // The last chord before a rest rings out, and the bass with it.
    const goesOn = next - (n.beat + n.length) < REST;
    out.push(...(n.length >= HELD && goesOn ? pulsed(n, next, o) : [{ ...n }]));
  });
  const start = notes[0]?.beat ?? 0;
  const last = notes[notes.length - 1]?.beat ?? 0;
  // A pickup of up to a quarter of a bar belongs to the bar it leads into.
  const first = o.bars.findIndex((b, i) => {
    const next = o.bars[i + 1];
    return next === undefined || start < next - (next - b) / 4;
  });
  for (let k = PHRASE_BARS; ; k += PHRASE_BARS) {
    const line = first < 0 ? undefined : o.bars[first + k];
    if (line === undefined || line > last + 0.2) break;
    const target = out.find((n) => Math.abs(n.beat - line) < 0.2);
    const before = out.filter((n) => n.beat < line - 0.2 && n.beat >= line - 1.6);
    const held = before[before.length - 1];
    if (!target || !held || target.beat - (held.beat + held.length) > 0.25) continue;
    // The guitar already runs into the next phrase: the bass goes with it.
    if (new Set(before.map((n) => n.midi)).size > 2) continue;
    const turn = k / PHRASE_BARS;
    const room = target.beat - held.beat;
    const full = turn % 2 === 0;
    // Between fuller changes only where the guitar leaves room.
    if (room < 0.45 || (!full && room < 0.9)) continue;
    const figure = full
      ? FULL[(turn / 2 - 1) % FULL.length]!
      : SMALL[((turn - 1) / 2) % SMALL.length]!;
    const count = !full || room < 0.7 ? 1 : figure === 'drop' && room > 0.95 ? 3 : 2;
    const pitches = leading(figure, held.midi, target.midi, count, fits).map((m) =>
      inRange(m, o.transpose),
    );
    held.length = room - count * 0.25;
    pitches.forEach((midi, i) => {
      const beat = target.beat - (count - i) * 0.25;
      out.push({ midi, beat, length: 0.25, velocity: softer(held.velocity, 8 - 3 * i) });
    });
  }
  return out;
}

export function bassFromRiff(riff: ListenRiffNote[], o: RiffBassOptions) {
  const midis = pitched(riff, o.transpose);
  const hard = velocities(riff);
  const notes = riff.map((n, i): BassNote => {
    return { beat: n.beat, length: n.length, midi: midis[i]!, velocity: hard[i]! };
  });
  const { transpose } = o;
  const folded =
    transpose === undefined ? 0 : riff.filter((n, i) => midis[i] !== n.midi + transpose).length;
  return { notes: fitted(o.vary ? varied(fitted(notes), o) : notes), folded };
}
