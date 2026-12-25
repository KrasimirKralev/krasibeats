// Time as the drum and bass writers see it, from what the hearing heard (ListenData): which beats
// to play on in each region, where the player rests, how loud each stretch is. Pure functions of
// the data.
import type { ListenData, ListenGrid, Loudness } from '../audio/listen-types.ts';
import { beatsPerBar } from '../model/time.ts';
import type { Beats } from '../model/types.ts';

/** Positions closer than this are the same place. */
export const TOL = 1e-6;

export interface Span {
  start: Beats;
  end: Beats;
}

/**
 * grid: the song's beats (on-grid). shifted: the song's beats too, onsets read as if the take
 * sat on the grid (sync.fix moves recordings, the writers do not follow a lean). own: the
 * beats the player plays to (free, a pulse was heard). sparse: free, no pulse: only accents.
 */
export type RegionMode = 'grid' | 'shifted' | 'own' | 'sparse';

export interface Region extends Span {
  mode: RegionMode;
  grid: ListenGrid;
  /** Beats to take off the onset times to read them on the song's grid (shifted only). */
  shift: Beats;
  /** The heard beats inside the region (own only). */
  beats: Beats[];
}

export interface Meter {
  /** Quarter-note beats per bar. */
  perBar: Beats;
  /** Pulses per bar and the length of one, in beats: 4 of 1 in 4/4, 2 of 1.5 in 6/8. */
  pulses: number;
  pulse: Beats;
}

/** One place a hand can play: a pulse (sub 0) or the eighth between two pulses (sub 1). */
export interface Slot {
  beat: Beats;
  /** The bar it belongs to (index into `Timing.bars`). */
  bar: number;
  pulse: number;
  sub: 0 | 1;
  region: number;
}

export interface TimingBar {
  /** Beat of its first pulse (a song bar line, or the player's own downbeat in an `own` region). */
  start: Beats;
  end: Beats;
  region: number;
  /** Beats of its pulses, in order. */
  pulses: Beats[];
  /** Pulse of the meter its first pulse is (0 unless a pickup bar of the player's own beats). */
  lead: number;
  /** Holds every pulse of the meter (a bar cut by a region edge does not). */
  whole: boolean;
}

export interface Timing {
  meter: Meter;
  regions: Region[];
  slots: Slot[];
  bars: TimingBar[];
  /** Where nothing is played: pauses, bars with no onset (silence or a ringing chord), gaps. */
  rests: Span[];
  onsets: { beat: Beats; strength: number }[];
}

export function meterOf(timeSig: [number, number]): Meter {
  const perBar = beatsPerBar(timeSig);
  const [num, den] = timeSig;
  // 6/8, 9/8, 12/8 swing in dotted quarters.
  if (den === 8 && num % 3 === 0 && num > 3) return { perBar, pulses: num / 3, pulse: 1.5 };
  return { perBar, pulses: num, pulse: 4 / den };
}

const finite = (n: number) => Number.isFinite(n);

export function inSpans(beat: Beats, spans: Span[]): boolean {
  return spans.some((s) => beat >= s.start - TOL && beat < s.end - TOL);
}

export function overlapsSpans(start: Beats, end: Beats, spans: Span[]): boolean {
  return spans.some((s) => s.start < end - TOL && s.end > start + TOL);
}

export function mergeSpans(spans: Span[]): Span[] {
  const sorted = spans.filter((s) => s.end > s.start + TOL).sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + TOL) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** A free region needs this many heard beats before parts may sit on them. */
const MIN_OWN_BEATS = 4;

export function regionsOf(data: ListenData): Region[] {
  const raw =
    Array.isArray(data.regions) && data.regions.length > 0
      ? data.regions
      : [{ start: data.start, end: data.end, grid: data.grid }];
  const beats = (data.beats ?? []).filter(finite).sort((a, b) => a - b);
  return raw
    .map((r) => ({ ...r, start: Math.max(r.start, data.start), end: Math.min(r.end, data.end) }))
    .filter((r) => r.end > r.start + TOL)
    .sort((a, b) => a.start - b.start)
    .map((r): Region => {
      const own = beats.filter((b) => b >= r.start - TOL && b < r.end - TOL);
      const verdict = r.grid.verdict;
      if (verdict === 'free') {
        const pulse = r.grid.heardTempo !== null && own.length >= MIN_OWN_BEATS;
        return { ...r, mode: pulse ? 'own' : 'sparse', shift: 0, beats: pulse ? own : [] };
      }
      const shift = verdict === 'shifted' ? ((r.grid.offsetMs || 0) / 60000) * data.tempo : 0;
      return { ...r, mode: verdict === 'shifted' ? 'shifted' : 'grid', shift, beats: [] };
    });
}

/** Rotation of the player's beats that puts the strongest onsets on the downbeats. */
function downbeatPhase(beats: Beats[], onsets: Timing['onsets'], pulses: number): number {
  if (pulses <= 1) return 0;
  const gaps = beats.slice(1).map((b, i) => b - beats[i]!);
  const near = Math.max(0.05, (gaps.sort((a, b) => a - b)[gaps.length >> 1] ?? 1) * 0.15);
  let best = 0;
  let bestScore = -1;
  for (let k = 0; k < pulses; k++) {
    let score = 0;
    beats.forEach((b, i) => {
      if ((((i - k) % pulses) + pulses) % pulses !== 0) return;
      for (const o of onsets) if (Math.abs(o.beat - b) <= near) score += o.strength;
    });
    if (score > bestScore + TOL) {
      best = k;
      bestScore = score;
    }
  }
  return best;
}

function gridBars(region: Region, index: number, meter: Meter): TimingBar[] {
  const bars: TimingBar[] = [];
  const first = Math.floor((region.start + TOL) / meter.perBar) * meter.perBar;
  for (let start = first; start < region.end - TOL; start += meter.perBar) {
    const pulses: Beats[] = [];
    for (let p = 0; p < meter.pulses; p++) pulses.push(start + p * meter.pulse);
    bars.push({
      start,
      end: start + meter.perBar,
      region: index,
      pulses,
      lead: 0,
      whole: start >= region.start - TOL && start + meter.perBar <= region.end + TOL,
    });
  }
  return bars;
}

function ownBars(
  region: Region,
  index: number,
  meter: Meter,
  onsets: Timing['onsets'],
): TimingBar[] {
  const beats = region.beats;
  const k = downbeatPhase(beats, onsets, meter.pulses);
  const pulseOf = (i: number) => (((i - k) % meter.pulses) + meter.pulses) % meter.pulses;
  const bars: TimingBar[] = [];
  // Beats before the first downbeat make a pickup bar.
  let first = 0;
  beats.forEach((b, i) => {
    const last = i === beats.length - 1;
    if (!last && pulseOf(i + 1) !== 0) return;
    const pulses = beats.slice(first, i + 1);
    const step = i > 0 ? b - beats[i - 1]! : meter.pulse;
    const end = last ? Math.min(region.end, b + step) : beats[i + 1]!;
    const lead = pulseOf(first);
    bars.push({
      start: pulses[0]!,
      end,
      region: index,
      pulses,
      lead,
      whole: lead === 0 && pulses.length === meter.pulses,
    });
    first = i + 1;
  });
  return bars;
}

/** Everything the writers need about time, read once from the data. */
export function timingOf(data: ListenData): Timing {
  const meter = meterOf(data.timeSig);
  const regions = regionsOf(data);
  const onsets = (data.onsets ?? [])
    .filter((o) => finite(o.beat) && finite(o.strength))
    .filter((o) => o.beat >= data.start - TOL && o.beat < data.end - TOL)
    .sort((a, b) => a.beat - b.beat);
  const bars: TimingBar[] = [];
  regions.forEach((region, index) => {
    if (region.mode === 'grid' || region.mode === 'shifted') {
      bars.push(...gridBars(region, index, meter));
    } else if (region.mode === 'own') {
      const own = onsets.filter((o) => o.beat >= region.start - TOL && o.beat < region.end - TOL);
      bars.push(...ownBars(region, index, meter, own));
    }
  });
  const slots: Slot[] = [];
  bars.forEach((bar, b) => {
    const region = regions[bar.region]!;
    bar.pulses.forEach((beat, p) => {
      const next = bar.pulses[p + 1] ?? bar.end;
      const pulse = bar.lead + p;
      for (const [sub, at] of [
        [0, beat],
        [1, (beat + next) / 2],
      ] as const) {
        if (at >= region.start - TOL && at < region.end - TOL) {
          slots.push({ beat: at, bar: b, pulse, sub, region: bar.region });
        }
      }
    });
  });
  slots.sort((a, b) => a.beat - b.beat);
  return { meter, regions, slots, bars, rests: restsOf(data, regions, onsets, meter), onsets };
}

/**
 * Pauses, every bar that holds no onset (silence, or a chord left ringing: a drummer stops there
 * too) and the stretches no region covers.
 */
function restsOf(data: ListenData, regions: Region[], onsets: Timing['onsets'], meter: Meter) {
  const spans: Span[] = (data.pauses ?? []).filter((p) => finite(p.start) && finite(p.end));
  for (const bar of data.bars ?? []) {
    const start = Math.max(bar.start, data.start);
    const end = Math.min(bar.start + meter.perBar, data.end);
    if (end <= start + TOL) continue;
    const heard = bar.onsets.length > 0 || onsets.some((o) => o.beat >= start && o.beat < end);
    if (!heard) spans.push({ start, end });
  }
  let at = data.start;
  for (const r of regions) {
    if (r.start > at + TOL) spans.push({ start: at, end: r.start });
    at = Math.max(at, r.end);
  }
  if (data.end > at + TOL) spans.push({ start: at, end: data.end });
  return mergeSpans(spans);
}

export function regionAt(timing: Timing, beat: Beats): number {
  return timing.regions.findIndex((r) => beat >= r.start - TOL && beat < r.end - TOL);
}

/** The level of the section (else the bar) at a beat. */
export function levelAt(data: ListenData, beat: Beats): Loudness {
  const section = (data.sections ?? []).find((s) => beat >= s.start - TOL && beat < s.end - TOL);
  if (section) return section.level;
  const perBar = beatsPerBar(data.timeSig);
  const bar = (data.bars ?? []).find((b) => beat >= b.start - TOL && beat < b.start + perBar);
  return bar?.level ?? 'medium';
}

/** Onsets where the playing comes in: the first of the span and the first after each rest. */
export function entriesOf(timing: Timing): Timing['onsets'] {
  const out: Timing['onsets'] = [];
  let prev: Beats | null = null;
  for (const o of timing.onsets) {
    if (inSpans(o.beat, timing.rests)) continue;
    const after = prev;
    // The gaps between regions are rests too, so one test covers coming back after either.
    const rested =
      after === null || timing.rests.some((r) => r.start >= after - TOL && r.end <= o.beat + TOL);
    if (rested) out.push(o);
    prev = o.beat;
  }
  return out;
}

/**
 * grid (default): the part sits on the song's grid, onsets snapped to the nearest sixteenth.
 * player: it sits on the playing: a kick or a crash lands on the attack as heard, the snare and
 * the cymbals on the lean around that beat (`leanAt`). Only where the player follows the song's
 * beats (grid, shifted): own beats and bare accents are followed in both feels.
 */
export const DRUM_FEELS = ['grid', 'player'] as const;
export type Feel = (typeof DRUM_FEELS)[number];

/**
 * An onset as the parts write it. grid: on the nearest sixteenth of the beats its region plays
 * to. The real hearing hears notes 24-70 ms either side of the beat, and a part that copied
 * that would flam against a click or a bass on the grid; a lean of a whole stretch (shifted) is
 * taken off first, the rest of the timing is not followed. player: where it was played, because the
 * drums are meant to sit with the guitar (a take with no click, or one that leans). In a sparse
 * region there is no beat, so it stays where it was played in both.
 */
export function placed(timing: Timing, beat: Beats, feel: Feel = 'grid'): Beats {
  const r = timing.regions[regionAt(timing, beat)];
  if (!r || r.mode === 'sparse') return beat;
  if (r.mode === 'own') return onOwnSixteenth(r.beats, beat);
  if (feel === 'player') return beat;
  const onGrid = r.mode === 'shifted' ? beat - r.shift : beat;
  return Math.round(onGrid * 4) / 4;
}

/** How far either side of a beat the onsets are read to find the lean there. */
const LEAN_REACH: Beats = 8;
/** Fewer onsets than this say nothing about the lean: the region's own lean stands. */
const LEAN_MIN_ONSETS = 6;
/** A softer onset is a ghost note whose attack time is noise. */
const LEAN_MIN_STRENGTH = 0.3;
/** Past this a reading has wrapped onto the next sixteenth: the local part of the lean stops here. */
const LEAN_LOCAL_MAX: Beats = 0.12;

/**
 * Where the playing sits against the song's beats around a beat, in beats (negative = ahead of
 * the beat): the region's own lean when the hearing found one, plus the median of how far the
 * onsets fall from the nearest sixteenth over the two bars either side. The median follows a lean
 * that drifts and ignores a stray note. 0 in the player's own beats, in a sparse region, and with
 * too few onsets to say (then only the region's lean stands).
 */
export function leanAt(timing: Timing, beat: Beats): Beats {
  const index = regionAt(timing, beat);
  const region = timing.regions[index];
  if (!region || (region.mode !== 'grid' && region.mode !== 'shifted')) return 0;
  const residues: number[] = [];
  for (const o of timing.onsets) {
    if (o.beat < beat - LEAN_REACH) continue;
    if (o.beat > beat + LEAN_REACH) break;
    if (o.strength < LEAN_MIN_STRENGTH || regionAt(timing, o.beat) !== index) continue;
    const onGrid = o.beat - region.shift;
    residues.push(onGrid - Math.round(onGrid * 4) / 4);
  }
  if (residues.length < LEAN_MIN_ONSETS) return region.shift;
  residues.sort((a, b) => a - b);
  const mid = residues.length >> 1;
  const median = residues.length % 2 ? residues[mid]! : (residues[mid - 1]! + residues[mid]!) / 2;
  return region.shift + Math.max(-LEAN_LOCAL_MAX, Math.min(LEAN_LOCAL_MAX, median));
}

/** The nearest quarter of the way between two of the player's beats (first or last gap past them). */
function onOwnSixteenth(beats: Beats[], beat: Beats): Beats {
  if (beats.length < 2) return beat;
  let k = 0;
  while (k < beats.length - 2 && beats[k + 1]! <= beat) k++;
  const from = beats[k]!;
  const step = (beats[k + 1]! - from) / 4;
  return step > TOL ? from + Math.round((beat - from) / step) * step : beat;
}

/** Plain words for the stretches off the song's grid ("on the player's own beats in bars 9-16"). */
export function freeStretches(timing: Timing, timeSig: [number, number]): string[] {
  const perBar = beatsPerBar(timeSig);
  const words: string[] = [];
  for (const r of timing.regions) {
    if (r.mode !== 'own' && r.mode !== 'sparse') continue;
    const a = Math.floor(r.start / perBar + TOL) + 1;
    const b = Math.max(a, Math.ceil(r.end / perBar - TOL));
    const bars = a === b ? `bar ${a}` : `bars ${a}-${b}`;
    words.push(
      r.mode === 'own' ? `on the player's own beats in ${bars}` : `only the accents in ${bars}`,
    );
  }
  return words;
}
