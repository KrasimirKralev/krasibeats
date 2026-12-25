// A drum part from what the hearing heard (ListenData): the kick with the accents, the snare on
// the backbeat, hats or ride for the pulse, nothing in a rest, a crash where the playing returns,
// a fill before a section changes. Pure: no file, no core.
import type { ListenData, Loudness } from '../audio/listen-types.ts';
import type { Beats, DrumId } from '../model/types.ts';
import {
  entriesOf,
  inSpans,
  leanAt,
  levelAt,
  overlapsSpans,
  placed,
  regionAt,
  timingOf,
  TOL,
} from './listen-time.ts';
import type { Feel, RegionMode, Span, Timing, TimingBar } from './listen-time.ts';

/**
 * follow (default): the kick doubles the accents; the safest for heavy riffs, it cannot fight
 * the guitar. half-time: the snare on the middle of the bar, sparser cymbals, heavier.
 * driving: a kick on every beat as well, busier cymbals.
 */
export const DRUM_STYLES = ['follow', 'half-time', 'driving'] as const;
export type DrumStyle = (typeof DRUM_STYLES)[number];

export interface DrumWriterOptions {
  style?: DrumStyle;
  /** 1..3, default 2. */
  intensity?: number;
  /** Default true. */
  fills?: boolean;
  /** grid (default): song beats. player: kicks and crashes on the attacks, the rest on the lean. */
  feel?: Feel;
}

export interface DrumHit {
  /** Song beats. */
  beat: Beats;
  drum: DrumId;
  velocity: number;
}

export interface DrumPart {
  start: Beats;
  end: Beats;
  hits: DrumHit[];
  /** Song beat where each fill starts. */
  fills: Beats[];
  /** Where the player rests and the drums stay out. */
  rests: Span[];
  regions: { start: Beats; end: Beats; mode: RegionMode }[];
}

/** An onset at least this strong (0..1) is an accent the kick plays, by intensity. */
const ACCENT = { 1: 0.75, 2: 0.6, 3: 0.45 } as const;
const LEVEL_INDEX: Record<Loudness, number> = { silent: -1, quiet: 0, medium: 1, loud: 2 };
const LEVEL_GAIN: Record<Loudness, number> = { silent: 0, quiet: 0.65, medium: 0.85, loud: 1 };
const INTENSITY_GAIN = { 1: 0.85, 2: 1, 3: 1.12 } as const;
/** Closest two kicks may be, in beats, by density 0..3. */
const KICK_GAP = [1, 0.5, 0.5, 0.25];
const CYMBALS: DrumId[] = ['hatClosed', 'hatOpen', 'ride'];

export function drumsFromListen(data: ListenData, options: DrumWriterOptions = {}): DrumPart {
  const style = options.style ?? 'follow';
  const feel: Feel = options.feel === 'player' ? 'player' : 'grid';
  const intensity = Math.min(3, Math.max(1, Math.round(options.intensity ?? 2))) as 1 | 2 | 3;
  const timing = timingOf(data);
  const { meter } = timing;
  const hits: DrumHit[] = [];
  const styleDensity = style === 'half-time' ? -1 : style === 'driving' ? 1 : 0;
  const density = (level: Loudness) =>
    Math.min(3, Math.max(0, LEVEL_INDEX[level] + intensity - 2 + styleDensity));
  const velocity = (base: number, level: Loudness) =>
    Math.min(127, Math.max(1, Math.round(base * LEVEL_GAIN[level] * INTENSITY_GAIN[intensity])));
  const add = (beat: Beats, drum: DrumId, base: number) => {
    const level = levelAt(data, beat);
    if (level !== 'silent') hits.push({ beat, drum, velocity: velocity(base, level) });
  };

  // The kick with the accents, strongest first so a busy riff keeps its strongest hits.
  const threshold = ACCENT[intensity] + (style === 'half-time' ? 0.1 : 0);
  const kicks: Beats[] = [];
  const accents = timing.onsets
    .filter((o) => o.strength >= threshold - TOL)
    .sort((a, b) => b.strength - a.strength || a.beat - b.beat);
  for (const o of accents) {
    const level = levelAt(data, o.beat);
    if (level === 'silent' || inSpans(o.beat, timing.rests)) continue;
    const beat = placed(timing, o.beat, feel);
    const gap = KICK_GAP[density(level)]!;
    if (kicks.some((k) => Math.abs(k - beat) < gap - TOL)) continue;
    kicks.push(beat);
    add(beat, 'kick', 90 + 25 * o.strength);
  }
  const kickNear = (beat: Beats, within: Beats) => kicks.some((k) => Math.abs(k - beat) <= within);

  // The groove on the beats of each region that has them (none in a `sparse` one). In the player
  // feel each hit moves with the lean there, never before the start of what is written.
  const middle = meter.pulses >= 2 ? Math.floor(meter.pulses / 2) : 0;
  for (const slot of timing.slots) {
    const level = levelAt(data, slot.beat);
    if (level === 'silent') continue;
    const d = density(level);
    const onPulse = slot.sub === 0;
    const at =
      feel === 'player' ? Math.max(data.start, slot.beat + leanAt(timing, slot.beat)) : slot.beat;
    const backbeat =
      onPulse && (style === 'half-time' ? slot.pulse === middle : slot.pulse % 2 === 1);
    if (backbeat) add(at, 'snare', 105);
    if (d >= 1 || onPulse) {
      const cymbal: DrumId = d >= 2 ? 'ride' : 'hatClosed';
      add(at, cymbal, (cymbal === 'ride' ? 90 : 80) - (onPulse ? 0 : 18));
    }
    if (style === 'driving' && onPulse && !kickNear(at, 0.125)) {
      add(at, 'kick', 100);
    } else if (onPulse && slot.pulse === 0 && !kickNear(at, 0.25)) {
      // Played in this bar but with no accent on its downbeat: the kick still marks it.
      const bar = timing.bars[slot.bar]!;
      const heard = timing.onsets.some((o) => o.beat >= bar.start - TOL && o.beat < bar.end);
      if (heard) add(at, 'kick', 95);
    }
  }

  // A crash and a kick where the playing comes in: the start, and after every rest.
  const crashes: Beats[] = [];
  const crash = (beat: Beats) => {
    crashes.push(beat);
    add(beat, 'crash', 112);
    if (!kickNear(beat, 0.01)) add(beat, 'kick', 105);
  };
  for (const entry of entriesOf(timing)) {
    // A soft pickup leads in: the crash waits for the first accent in the next bar's time.
    const accent = timing.onsets.find(
      (o) =>
        o.beat >= entry.beat - TOL &&
        o.beat < entry.beat + meter.perBar &&
        o.strength >= threshold - TOL &&
        !overlapsSpans(entry.beat, o.beat, timing.rests),
    );
    crash(placed(timing, (accent ?? entry).beat, feel));
  }

  const fills = options.fills === false ? [] : writeFills(data, timing, intensity, hits, feel);
  for (const change of sectionChanges(data, timing)) {
    // Player feel: the bar line is where the lean puts it, and the crash goes with the accent.
    const bar = feel === 'player' ? change + leanAt(timing, change) : change;
    const strongNear = timing.onsets.find(
      (o) => o.strength >= threshold && Math.abs(placed(timing, o.beat, feel) - bar) <= 0.15,
    );
    const at = strongNear ? placed(timing, strongNear.beat, feel) : bar;
    if (!crashes.some((c) => Math.abs(c - at) < 0.5)) crash(at);
  }

  const same = feel === 'player' ? 0.1 : 0.02;
  const kept = hits.filter(
    (h) =>
      h.beat >= data.start - TOL &&
      h.beat < data.end - TOL &&
      !inSpans(h.beat, timing.rests) &&
      // One hand: a crash takes the place of the hat or ride on its beat (in player feel the crash
      // is on the attack and the hat on the lean: a few tens of ms apart is still the same beat).
      !(CYMBALS.includes(h.drum) && crashes.some((c) => Math.abs(c - h.beat) < same)),
  );
  return {
    start: data.start,
    end: data.end,
    hits: dedupe(kept),
    fills,
    rests: timing.rests,
    regions: timing.regions.map((r) => ({ start: r.start, end: r.end, mode: r.mode })),
  };
}

/** Bar lines where a new section starts while the playing goes on (a break is not a change). */
function sectionChanges(data: ListenData, timing: Timing): Beats[] {
  const sections = [...(data.sections ?? [])].sort((a, b) => a.start - b.start);
  const out: Beats[] = [];
  for (let i = 1; i < sections.length; i++) {
    const before = sections[i - 1]!;
    const after = sections[i]!;
    if (before.level === 'silent' || after.level === 'silent') continue;
    const at = after.start;
    if (timing.rests.some((r) => Math.abs(r.start - at) < 0.5 || Math.abs(r.end - at) < 0.5)) {
      continue;
    }
    const bar = barStartingNear(timing, at);
    if (bar) out.push(bar.start);
  }
  return out;
}

function barStartingNear(timing: Timing, beat: Beats): TimingBar | undefined {
  let best: TimingBar | undefined;
  for (const bar of timing.bars) {
    const span = bar.end - bar.start;
    const off = Math.abs(bar.start - beat);
    if (bar.lead !== 0 || off > span / 2 + TOL) continue;
    if (!best || off < Math.abs(best.start - beat)) best = bar;
  }
  return best;
}

const RUN_ONE: DrumId[] = ['snare', 'tomHigh', 'tomMid', 'tomFloor'];
const RUN_TWO: DrumId[] = [
  'snare',
  'snare',
  'tomHigh',
  'tomHigh',
  'tomMid',
  'tomMid',
  'tomFloor',
  'tomFloor',
];

/** Sixteenths down the toms in the last pulse (two at intensity 3) before each section change. */
function writeFills(
  data: ListenData,
  timing: Timing,
  intensity: 1 | 2 | 3,
  hits: DrumHit[],
  feel: Feel,
): Beats[] {
  const fills: Beats[] = [];
  for (const change of sectionChanges(data, timing)) {
    const index = timing.bars.findIndex((b) => Math.abs(b.start - change) < TOL);
    const bar = timing.bars[index - 1];
    if (!bar || bar.region !== timing.bars[index]!.region) continue;
    if (Math.abs(bar.end - change) > TOL || regionAt(timing, bar.start) !== bar.region) continue;
    const count = Math.min(intensity === 3 ? 2 : 1, bar.pulses.length);
    const pulses = bar.pulses.slice(-count);
    const from = pulses[0]!;
    if (from < data.start - TOL || overlapsSpans(from, change, timing.rests)) continue;
    // The fill takes the place of the cymbals and the backbeat; the kicks stay. In player feel the
    // groove and the fill both sit on the lean, so the stretch it takes over moves with it.
    const lean = feel === 'player' ? leanAt(timing, from) : 0;
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i]!;
      const inFill = h.beat >= from + lean - TOL && h.beat < change + lean - TOL;
      if (inFill && (h.drum === 'snare' || CYMBALS.includes(h.drum))) hits.splice(i, 1);
    }
    const run = count === 2 ? RUN_TWO : RUN_ONE;
    const level = levelAt(data, from);
    const gain = LEVEL_GAIN[level === 'silent' ? 'medium' : level] * INTENSITY_GAIN[intensity];
    let k = 0;
    pulses.forEach((p, j) => {
      const next = pulses[j + 1] ?? change;
      for (let q = 0; q < 4; q++, k++) {
        const base = 80 + (32 * k) / (run.length - 1);
        hits.push({
          beat: Math.max(data.start, p + lean + ((next - p) * q) / 4),
          drum: run[k]!,
          velocity: Math.min(127, Math.max(1, Math.round(base * gain))),
        });
      }
    });
    fills.push(from);
  }
  return fills;
}

/** One hit per drum and beat (the louder stays), in time order. */
function dedupe(hits: DrumHit[]): DrumHit[] {
  const byKey = new Map<string, DrumHit>();
  for (const h of hits) {
    const key = `${h.drum}@${Math.round(h.beat * 1e6)}`;
    const old = byKey.get(key);
    if (!old || h.velocity > old.velocity) byKey.set(key, h);
  }
  return [...byKey.values()].sort((a, b) => a.beat - b.beat || a.drum.localeCompare(b.drum));
}
