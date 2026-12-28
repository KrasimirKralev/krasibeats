// The bass line bass.fromTrack writes, from what the hearing heard. Three styles read the playing
// note by note (riff-bass.ts), two only its roots and its rhythm (bass-writer.ts). Pure.
import type { ListenData, ListenRiffNote } from '../audio/listen-types.ts';
import type { BassNote } from '../audio/parts-types.ts';
import type { Beats } from '../model/types.ts';
import { bassFromListen } from './bass-writer.ts';
import type { BassLine } from './bass-writer.ts';
import { placed, regionAt, timingOf, TOL } from './listen-time.ts';
import type { Feel, Span, Timing } from './listen-time.ts';
import { bassFromRiff, inRange, LOWEST } from './riff-bass.ts';
import type { Pulse } from './riff-bass.ts';

/**
 * bassist (default): the riff an octave lower with a small change where a bass player makes one.
 * riff: note for note. roots: one long note on each chord. follow: the roots on every played note.
 * eighths: the roots in straight eighth notes.
 */
export const BASS_STYLES = ['bassist', 'riff', 'roots', 'follow', 'eighths'] as const;
export type BassStyle = (typeof BASS_STYLES)[number];

/** An octave under the recording: where a bass sounds the same note as a guitar's. */
export const OCTAVE_DOWN = -12;

export interface BassLineOptions {
  style?: BassStyle;
  /** Semitones from the recording to the bass (default -12, a high phrase lower still). */
  transpose?: number;
  /** player (default): where the guitar plays. grid: on the song's sixteenths or triplets. */
  feel?: Feel;
}

/** The styles that need the playing read note by note (ListenRequest.riff). */
export const readsNotes = (style: BassStyle) => style !== 'follow' && style !== 'eighths';

export interface Line extends BassLine {
  /** How many notes went to another octave because the bass does not have the one asked for. */
  folded: number;
}

export function bassLine(data: ListenData, options: BassLineOptions = {}): Line {
  const style = options.style ?? 'bassist';
  const { transpose } = options;
  const timing = timingOf(data);
  const riff = readsNotes(style) ? inSpan(data.riff ?? [], data) : [];
  const heard = style === 'roots' ? rootsOf(riff, timing, data.tempo) : riff;
  if (heard.length === 0) {
    // The two old styles, and roots where no note was clear enough to read.
    if (style === 'bassist' || style === 'riff') return { ...empty(data, timing), notes: [] };
    const line = bassFromListen(data, { style, transpose });
    // They are on the beats already, whatever the feel.
    const notes = line.notes.map((n) => ({ ...n, midi: inRange(n.midi, transpose) }));
    return {
      ...line,
      notes,
      folded: notes.filter((n, i) => n.midi !== line.notes[i]!.midi).length,
    };
  }
  const bars = timing.bars.map((b) => b.start + timing.regions[b.region]!.shift);
  const pulses = pulsesOf(timing);
  const vary = style === 'bassist';
  const made = bassFromRiff(heard, { transpose, bars, pulses, key: data.key, vary });
  const notes = within(options.feel === 'grid' ? onGrid(made.notes, timing) : made.notes, data);
  const rests = silentBars(notes, data, timing.meter.perBar);
  return { ...empty(data, timing), notes, rests, folded: made.folded };
}

const empty = (data: ListenData, timing: Timing) => ({
  start: data.start,
  end: data.end,
  floor: LOWEST,
  rests: timing.rests,
  regions: timing.regions.map((r) => ({ start: r.start, end: r.end, mode: r.mode })),
  folded: 0,
});

/** The beats in the time of the playing: quarters, or dotted ones where the meter counts them. */
function pulsesOf(timing: Timing): Pulse[] {
  const { pulse } = timing.meter;
  // In 5/8 and 7/8 the meter counts eighths: every second one is a beat.
  const every = Math.max(1, Math.round(1 / pulse));
  return timing.bars.flatMap((bar) => {
    const { start, end, shift } = timing.regions[bar.region]!;
    return bar.pulses.flatMap((beat, i) => {
      const at = beat + shift;
      if (i % every !== 0 || at < start - TOL || at >= end - TOL) return [];
      return [{ at, eighth: ((bar.pulses[i + 1] ?? bar.end) - beat) / (2 * pulse) }];
    });
  });
}

const inSpan = (riff: ListenRiffNote[], data: ListenData) =>
  riff.filter((n) => n.beat >= data.start - TOL && n.beat < data.end - TOL);

/** The notes cut to what was heard: a step of the grid may lie before its start or after its end. */
function within(notes: BassNote[], data: ListenData): BassNote[] {
  return notes
    .map((n) => {
      const beat = Math.max(n.beat, data.start);
      return { ...n, beat, length: Math.min(n.beat + n.length, data.end) - beat };
    })
    .filter((n) => n.length > TOL);
}

/**
 * The bars of the song the bass leaves empty (a rest of the summary is one it can be heard in),
 * also those no recording lies over.
 */
function silentBars(notes: BassNote[], data: ListenData, perBar: Beats): Span[] {
  const out: Span[] = [];
  const first = Math.floor((data.start + TOL) / perBar) * perBar;
  for (let start = first; start < data.end - TOL; start += perBar) {
    const end = start + perBar;
    if (notes.some((n) => n.beat < end - 0.1 && n.beat + n.length > start + 0.1)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.end - start) < TOL) last.end = end;
    else out.push({ start, end });
  }
  return out;
}

// ---- roots -------------------------------------------------------------------------------

/** A stretch needs this much sounding guitar (beats) to have a root. */
const SOUNDING = 0.25;
/** A recorded bass note is over by then (seconds): a root is struck again before. */
const RINGS_S = 4;
/** The note that opens a stretch counts as if it rang this much longer (beats). */
const OPENS = 0.5;
/** How far from the line (beats) the note that opens a stretch may be played. */
const NEAR = 0.3;
/** The guitar rests this long (beats): the bass rests with it. */
const PAUSE = 1;

/**
 * One long note on each chord: the root that sounds longest in each half of a bar (in the whole bar
 * where the meter has no halves), struck again on every bar line and after a pause. Where no beat
 * was heard the notes stay as they were played.
 */
function rootsOf(riff: ListenRiffNote[], timing: Timing, tempo: number): ListenRiffNote[] {
  const loose = (n: ListenRiffNote) => timing.regions[regionAt(timing, n.beat)]?.mode === 'sparse';
  const out: ListenRiffNote[] = riff.filter(loose);
  const played = riff.filter((n) => !loose(n));
  const { pulse } = timing.meter;
  /** As many whole beats as a note rings. */
  const rings = Math.max(1, Math.floor((RINGS_S * tempo) / 60 / pulse)) * pulse;
  for (const bar of timing.bars) {
    // A bar that two recordings share is there twice, each time for the one it belongs to.
    const { shift, start, end } = timing.regions[bar.region]!;
    const halves = bar.pulses.length === timing.meter.pulses && timing.meter.pulses % 2 === 0;
    const middle = halves ? bar.pulses[timing.meter.pulses / 2]! : bar.end;
    let last: ListenRiffNote | undefined;
    for (const [from, to] of [
      [bar.start + shift, middle + shift],
      [middle + shift, bar.end + shift],
    ].map(([a, b]) => [Math.max(a!, start), Math.min(b!, end)] as const)) {
      if (to - from < TOL) continue;
      const roots = rootsIn(played, from, to);
      if (roots.length === 0) last = undefined;
      for (const root of roots) {
        const joined = last ? root.beat + root.length - last.beat : Infinity;
        if (last?.midi === root.midi && joined <= rings + TOL && gapTo(root, last) < PAUSE)
          last.length = joined;
        else out.push((last = root));
      }
    }
  }
  return out.flatMap((n) => struckAgain(n, rings)).sort((a, b) => a.beat - b.beat);
}

const gapTo = (next: ListenRiffNote, last: ListenRiffNote) => next.beat - (last.beat + last.length);

/** A note that would have rung out, as several. */
function struckAgain(note: ListenRiffNote, rings: Beats): ListenRiffNote[] {
  const times = Math.max(1, Math.ceil(note.length / rings - 0.1));
  return Array.from({ length: times }, (_, i) => ({
    ...note,
    beat: note.beat + i * rings,
    length: i === times - 1 ? note.length - i * rings : rings,
  }));
}

/** The roots of a stretch: one for all of the playing in it, or for each side of a pause. */
function rootsIn(riff: ListenRiffNote[], from: Beats, to: Beats): ListenRiffNote[] {
  const parts: Span[] = [];
  for (const n of riff) {
    const [start, end] = [Math.max(n.beat, from), Math.min(n.beat + n.length, to)];
    if (end <= start) continue;
    const last = parts.at(-1);
    if (last && start - last.end < PAUSE) last.end = Math.max(last.end, end);
    else parts.push({ start: last ? start : from, end });
  }
  return parts.flatMap((part) => rootIn(riff, part.start, part.end) ?? []);
}

/** The root of a stretch as one note over all of the playing in it. */
function rootIn(riff: ListenRiffNote[], from: Beats, to: Beats): ListenRiffNote | undefined {
  const here = riff
    .map((n) => ({
      n,
      sounds: Math.min(n.beat + n.length, to) - Math.max(n.beat, from),
      opens: Math.abs(n.beat - from) < NEAR,
    }))
    .filter((h) => h.sounds > 0);
  if (here.reduce((sum, h) => sum + h.sounds, 0) < SOUNDING) return undefined;
  const weight = new Map<number, number>();
  for (const { n, sounds, opens } of here) {
    const pitch = n.midi % 12;
    weight.set(pitch, (weight.get(pitch) ?? 0) + sounds + (opens ? OPENS : 0));
  }
  const [pitch] = [...weight].sort((a, b) => b[1] - a[1])[0]!;
  const own = here.filter((h) => h.n.midi % 12 === pitch).map((h) => h.n);
  const first = here[0]!.n;
  const beat = here.find((h) => h.opens)?.n.beat ?? Math.max(from, first.beat);
  const end = Math.max(...here.map((h) => Math.min(h.n.beat + h.n.length, to)));
  return {
    beat,
    length: end - beat,
    midi: Math.min(...own.map((n) => n.midi)),
    strength: Math.max(...own.map((n) => n.strength)),
    db: Math.max(...own.map((n) => n.db)),
  };
}

// ---- on the grid ---------------------------------------------------------------------------

/** Notes closer than this (beats) are one. */
const LEAST = 1 / 16;

/** The finest step of the song's grid the notes sit on: sixteenths, or thirds of a beat. */
function stepOf(beats: Beats[]): number {
  const off = (step: number) =>
    beats.reduce((sum, b) => sum + Math.abs(b / step - Math.round(b / step)), 0);
  return off(1 / 3) < 0.6 * off(1 / 4) ? 1 / 3 : 1 / 4;
}

/**
 * Every note on the beats its stretch plays to: the song's (a lean of the whole stretch is taken off
 * first), the player's own ones where the take does not follow the song, or untouched where no beat
 * was heard.
 */
function onGrid(notes: BassNote[], timing: Timing): BassNote[] {
  const steps = timing.regions.map((r, i) =>
    stepOf(notes.filter((n) => regionAt(timing, n.beat) === i).map((n) => n.beat - r.shift)),
  );
  const snap = (beat: Beats): Beats => {
    const i = regionAt(timing, beat);
    const region = timing.regions[i];
    if (!region) return beat;
    if (region.mode !== 'grid' && region.mode !== 'shifted') return placed(timing, beat);
    return Math.round((beat - region.shift) / steps[i]!) * steps[i]!;
  };
  const out: BassNote[] = [];
  for (const n of notes) {
    const beat = snap(n.beat);
    const last = out[out.length - 1];
    // Two notes on one step: the later one is what the first was sliding into.
    if (last && beat - last.beat < LEAST) out.pop();
    out.push({ ...n, beat, length: Math.max(1 / 8, snap(n.beat + n.length) - beat) });
  }
  return out.map((n, i) => ({
    ...n,
    length: Math.min(n.length, (out[i + 1]?.beat ?? Infinity) - n.beat),
  }));
}
