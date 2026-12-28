// A bass line from the roots the hearing heard (ListenData), folded into bass range, in the rhythm
// of the playing, resting where the player rests. The styles that read the playing note by note are
// in riff-bass.ts; bass-line.ts picks. Pure: no file, no core.
import type { ListenData, Loudness } from '../audio/listen-types.ts';
import type { BassNote } from '../audio/parts-types.ts';
import type { Beats } from '../model/types.ts';
import { entriesOf, inSpans, levelAt, placed, timingOf, TOL } from './listen-time.ts';
import type { Region, RegionMode, Span, Timing } from './listen-time.ts';

/**
 * follow (default): a note on each picked note, held to the next. roots: one long note per
 * bar and at each root change. eighths: straight eighth notes. Where no pulse was heard every
 * style plays the heard notes at their own times.
 */
export type RootStyle = 'follow' | 'roots' | 'eighths';

export interface BassWriterOptions {
  style?: RootStyle;
  /** Semitones from the roots as heard; left out, they are folded into the bass's own octave. */
  transpose?: number;
}

export interface BassLine {
  start: Beats;
  end: Beats;
  /** `beat` in song beats here (the command makes them clip beats). */
  notes: BassNote[];
  /** Lowest MIDI note of the octave the roots are folded into. */
  floor: number;
  rests: Span[];
  regions: { start: Beats; end: Beats; mode: RegionMode }[];
}

/** E1: the open low string of a four-string bass in standard tuning. */
export const BASS_FLOOR = 28;
/** C1: the lowest note this writer gives. */
export const BASS_LOWEST = 24;
/** E2: a guitar in standard tuning plays nothing lower. */
const GUITAR_LOW_E = 40;
/** A heard onset at least this strong (0..1) is a picked note the bass follows. */
const PICKED = 0.3;
/** A heard root-line note at least this sure (0..1) is used. */
const SURE = 0.3;
/** Notes closer than this (beats) are one note. */
const MIN_STEP = 0.25;
const VELOCITY: Record<Loudness, number> = { silent: 0, quiet: 75, medium: 95, loud: 110 };

interface Segment {
  start: Beats;
  end: Beats;
  midi: number | null;
}

/** Bass range: one octave from E1, from lower when the lowest root is below a guitar's low E. */
export function bassFloor(data: ListenData): number {
  const heard = [
    ...(data.bars ?? []).flatMap((b) => [b.root, ...b.roots.map((r) => r.midi)]),
    ...(data.notes ?? []).filter((n) => n.confidence >= SURE).map((n) => n.midi),
  ].filter((m): m is number => typeof m === 'number' && Number.isFinite(m));
  const lowest = Math.min(...heard);
  if (!Number.isFinite(lowest) || lowest >= GUITAR_LOW_E) return BASS_FLOOR;
  return Math.max(BASS_LOWEST, Math.round(lowest) - 12);
}

const fold = (midi: number, floor: number) =>
  floor + ((((Math.round(midi) - floor) % 12) + 12) % 12);

/** The roots the bars report, each change from its beat on. */
function barSegments(data: ListenData, perBar: Beats): Segment[] {
  const out: Segment[] = [];
  for (const bar of [...(data.bars ?? [])].sort((a, b) => a.start - b.start)) {
    const end = bar.start + perBar;
    let at = bar.start;
    let midi = bar.root;
    for (const r of [...bar.roots].sort((a, b) => a.beat - b.beat)) {
      if (r.beat > at + TOL) out.push({ start: at, end: Math.min(r.beat, end), midi });
      at = Math.max(at, r.beat);
      midi = r.midi;
    }
    if (end > at + TOL) out.push({ start: at, end, midi });
  }
  return out;
}

/** The root line the hearing traced (the player's own times, not the song's bars). */
function noteSegments(data: ListenData): Segment[] {
  return (data.notes ?? [])
    .filter((n) => n.confidence >= SURE && Number.isFinite(n.beat) && n.length > 0)
    .map((n) => ({ start: n.beat, end: n.beat + n.length, midi: n.midi }))
    .sort((a, b) => a.start - b.start);
}

/**
 * The root at a beat; an unclear one keeps the last clear root while the playing goes on (not
 * across a rest: after a break nothing tells which root the player came back on).
 */
function rootAt(segments: Segment[], timing: Timing, beat: Beats): number | null {
  if (inSpans(beat, timing.rests)) return null;
  const here = segments.find((s) => beat >= s.start - TOL && beat < s.end - TOL);
  if (here && here.midi !== null) return here.midi;
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i]!;
    if (s.start > beat || s.midi === null) continue;
    const from = s.end;
    if (timing.rests.some((r) => r.end > from - TOL && r.start < beat + TOL)) return null;
    return s.midi;
  }
  return null;
}

interface Start {
  /** Where it was played (song beats, the player's time). */
  beat: Beats;
  strength: number;
  /** Notes heard where no pulse was found keep their own length. */
  length?: Beats;
  midi?: number;
  /** A slot of the beats the part plays to: already where it is written, not the player's time. */
  slot?: boolean;
}

export function bassFromListen(data: ListenData, options: BassWriterOptions = {}): BassLine {
  const { style = 'follow', transpose } = options;
  const timing = timingOf(data);
  const floor = bassFloor(data);
  const bySong = barSegments(data, timing.meter.perBar);
  const byLine = noteSegments(data);
  const entries = entriesOf(timing);
  const raw: BassNote[] = [];
  const ends: Beats[] = [];

  timing.regions.forEach((region, index) => {
    const inRegion = (b: Beats) => b >= region.start - TOL && b < region.end - TOL;
    // Off the song's grid the bars' roots sit on the wrong beats; the root line does not.
    const segments =
      (region.mode === 'own' || region.mode === 'sparse') && byLine.length ? byLine : bySong;
    const starts = startsIn(region, index, style, timing, entries, byLine, segments).filter((s) =>
      inRegion(s.beat),
    );
    for (const s of starts) {
      if (inSpans(s.beat, timing.rests)) continue;
      // The root that sounds just after the strike, and just after where the note is written:
      // played early (a lean), a downbeat comes before the bar line and its bar's root.
      const look = Math.min(0.125, MIN_STEP / 2);
      const beat = s.slot ? s.beat : placed(timing, s.beat);
      const root = s.midi ?? rootAt(segments, timing, Math.max(s.beat, beat) + look);
      if (root === null) continue;
      const level = levelAt(data, s.beat);
      if (level === 'silent') continue;
      const accent = style === 'follow' ? Math.round((s.strength - 0.5) * 20) : 0;
      raw.push({
        beat,
        length: s.length ?? Infinity,
        midi: transpose === undefined ? fold(root, floor) : Math.round(root) + transpose,
        velocity: Math.min(127, Math.max(1, VELOCITY[level] + accent)),
      });
      ends.push(region.mode === 'shifted' ? region.end - region.shift : region.end);
    }
  });

  return {
    start: data.start,
    end: data.end,
    notes: tidy(raw, ends, timing.rests, data),
    floor,
    rests: timing.rests,
    regions: timing.regions.map((r) => ({ start: r.start, end: r.end, mode: r.mode })),
  };
}

/** Where notes start in one region, in the player's time. */
function startsIn(
  region: Region,
  index: number,
  style: RootStyle,
  timing: Timing,
  entries: Timing['onsets'],
  line: Segment[],
  segments: Segment[],
): Start[] {
  const onsets = timing.onsets.filter(
    (o) => o.beat >= region.start - TOL && o.beat < region.end - TOL,
  );
  if (region.mode === 'sparse') {
    // No pulse to play on: the played notes, where and as long as they were played.
    const own = line.filter((s) => s.start >= region.start - TOL && s.start < region.end - TOL);
    if (own.length) {
      return own.map((s) => ({
        beat: s.start,
        strength: 0.5,
        length: s.end - s.start,
        midi: s.midi ?? undefined,
      }));
    }
    return picked(onsets);
  }
  const first = onsets[0]?.beat;
  if (first === undefined) return [];
  // Where the root changes during playing, the bass changes with it, onset or not.
  const changes: Start[] = [];
  segments.forEach((seg, i) => {
    const before = segments[i - 1];
    if (!before || seg.midi === null || before.midi === null || seg.midi === before.midi) return;
    if (Math.abs(before.end - seg.start) > TOL || seg.start < first - TOL) return;
    if (seg.start >= region.start - TOL && seg.start < region.end - TOL) {
      changes.push({ beat: seg.start, strength: 0.5 });
    }
  });
  const near = (list: Start[], beat: Beats) =>
    list.some((s) => Math.abs(s.beat - beat) < MIN_STEP - TOL);
  if (style === 'follow') {
    const own = picked(onsets);
    return [...own, ...changes.filter((c) => !near(own, c.beat))];
  }
  const slots = timing.slots.filter((s) => s.region === index && s.beat >= first - TOL);
  const grid = style === 'roots' ? slots.filter((s) => s.sub === 0 && s.pulse === 0) : slots;
  const out: Start[] = grid.map((s) => ({ beat: s.beat, strength: 0.5, slot: true }));
  // Coming back in after a rest, the bass comes in with the player even off the bar line.
  for (const e of entries) {
    if (e.beat >= region.start - TOL && e.beat < region.end - TOL && !near(out, e.beat)) {
      out.push({ beat: e.beat, strength: e.strength });
    }
  }
  if (style === 'roots') out.push(...changes.filter((c) => !near(out, c.beat)));
  return out;
}

/** The picked notes, one per MIN_STEP (the stronger stays). */
function picked(onsets: Timing['onsets']): Start[] {
  const out: Start[] = [];
  for (const o of onsets) {
    if (o.strength < PICKED - TOL) continue;
    const last = out[out.length - 1];
    if (last && o.beat - last.beat < MIN_STEP - TOL) {
      if (o.strength > last.strength) out[out.length - 1] = { beat: o.beat, strength: o.strength };
      continue;
    }
    out.push({ beat: o.beat, strength: o.strength });
  }
  return out;
}

/**
 * Sorted, one note per place, root changes inside a held note split it, and every note ends
 * before the next one, a rest, its region's end or the span's end, with a breath before it.
 */
function tidy(raw: BassNote[], regionEnds: Beats[], rests: Span[], data: ListenData): BassNote[] {
  const order = raw.map((n, i) => ({ n, end: regionEnds[i]! })).sort((a, b) => a.n.beat - b.n.beat);
  const kept: { n: BassNote; end: Beats }[] = [];
  for (const item of order) {
    const last = kept[kept.length - 1];
    if (last && item.n.beat - last.n.beat < MIN_STEP / 4) continue;
    if (inSpans(item.n.beat, rests)) continue;
    if (item.n.beat < data.start - TOL || item.n.beat >= data.end - TOL) continue;
    kept.push(item);
  }
  const out: BassNote[] = [];
  kept.forEach(({ n, end }, i) => {
    const next = kept[i + 1]?.n.beat ?? Infinity;
    const rest = rests.find((r) => r.start > n.beat + TOL)?.start ?? Infinity;
    const stop = Math.min(n.beat + n.length, next, rest, end, data.end);
    const room = stop - n.beat;
    const length = room - Math.min(1 / 16, room * 0.1);
    if (length < 1 / 32) return;
    out.push({ ...n, beat: clean(n.beat), length: clean(length) });
  });
  return out;
}

const clean = (v: number) => Math.round(v * 1e9) / 1e9 || 0;
