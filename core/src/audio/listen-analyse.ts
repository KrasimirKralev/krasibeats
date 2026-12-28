// The hearing's number work: from the rendered span to ListenData. Runs in the worker thread.
import type { Beats } from '../model/types.ts';
import { estimateKey } from './dsp/key.ts';
import { levels, silences, toDb } from './dsp/level.ts';
import type { LevelInfo } from './dsp/level.ts';
import { detectOnsets, novelty } from './dsp/onsets.ts';
import type { Onset } from './dsp/onsets.ts';
import { trackPitch } from './dsp/pitch.ts';
import type { PitchTrack } from './dsp/pitch.ts';
import { readRiff } from './dsp/riff.ts';
import { judgeGrid } from './dsp/tempo.ts';
import type { TimedOnset } from './dsp/tempo.ts';
import { ANALYSIS_RATE, BLOCKS_PER_SECOND, renderSpan } from './listen-render.ts';
import type { RenderSource, Rendered } from './listen-render.ts';
import type { ListenBar, ListenData, ListenNote, ListenRegion, Loudness } from './listen-types.ts';

export interface AnalyseJob {
  sources: RenderSource[];
  start: Beats;
  end: Beats;
  tempo: number;
  timeSig: [number, number];
  /** Stretches that hold audio, judged each by itself (song beats, in order). */
  regions: { start: Beats; end: Beats }[];
  /** Also read the playing note by note (ListenData.riff). */
  riff?: boolean;
}

/** Pitch frames every 32 ms: root changes on eighth notes at 180 bpm still get 5 frames. */
const PITCH_HOP = 0.032;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

export async function analyseJob(job: AnalyseJob): Promise<ListenData> {
  const spanSec = ((job.end - job.start) * 60) / job.tempo;
  return analyse(await renderSpan(job.sources, spanSec), job);
}

function midiOf(f: number, tuningCents: number): number {
  return Math.round(69 + 12 * Math.log2(f / 440) - tuningCents / 100);
}

/** Circular mean of the roots' distance from A440 tuning, weighted by strength. */
function tuning(track: PitchTrack): number {
  let c = 0;
  let s = 0;
  for (const f of track.frames) {
    if (f.root === null) continue;
    const cents = 1200 * Math.log2(f.root / 440);
    const a = (2 * Math.PI * cents) / 100;
    c += f.salience * Math.cos(a);
    s += f.salience * Math.sin(a);
  }
  if (c === 0 && s === 0) return 0;
  return (Math.atan2(s, c) / (2 * Math.PI)) * 100;
}

interface Segment {
  startSec: number;
  endSec: number;
  midi: number;
  confidence: number;
}

/** Frame roots → held notes: a 5-frame mode filter, short runs folded in, starts on the attacks. */
function rootSegments(track: PitchTrack, tuningCents: number, onsets: Onset[]): Segment[] {
  const raw = track.frames.map((f) => (f.root === null ? null : midiOf(f.root, tuningCents)));
  const smooth = raw.map((_, i) => {
    const counts = new Map<number | null, number>();
    for (let k = i - 2; k <= i + 2; k++) {
      if (k < 0 || k >= raw.length) continue;
      const v = raw[k]!;
      counts.set(v, (counts.get(v) ?? 0) + (k === i ? 1.5 : 1));
    }
    let best: number | null = raw[i]!;
    let bestN = -1;
    for (const [v, n] of counts) {
      if (n > bestN) {
        best = v;
        bestN = n;
      }
    }
    return best;
  });
  const hop = track.hop;
  const segs: Segment[] = [];
  let i = 0;
  while (i < smooth.length) {
    const v = smooth[i];
    let e = i;
    while (e < smooth.length && smooth[e] === v) e++;
    if (v !== null && v !== undefined) {
      let agree = 0;
      for (let k = i; k < e; k++) if (raw[k] === v) agree++;
      segs.push({
        startSec: track.frames[i]!.t - hop / 2,
        endSec: track.frames[e - 1]!.t + hop / 2,
        midi: v,
        confidence: agree / (e - i),
      });
    }
    i = e;
  }
  // Runs under 70 ms are a pick's noise or a slide: they join the neighbour they touch.
  const kept: Segment[] = [];
  for (const s of segs) {
    const prev = kept[kept.length - 1];
    if (s.endSec - s.startSec < 0.07) {
      if (prev && Math.abs(prev.endSec - s.startSec) < 1e-6) prev.endSec = s.endSec;
      continue;
    }
    if (prev && prev.midi === s.midi && s.startSec - prev.endSec < 0.07) {
      prev.endSec = s.endSec;
      continue;
    }
    kept.push({ ...s });
  }
  // A new note starts on its attack: snap the start to an onset within 80 ms.
  for (let k = 0; k < kept.length; k++) {
    const s = kept[k]!;
    let best = s.startSec;
    let d = 0.08;
    for (const o of onsets) {
      if (Math.abs(o.t - s.startSec) < d) {
        d = Math.abs(o.t - s.startSec);
        best = o.t;
      }
    }
    const prev = kept[k - 1];
    if (prev && best < prev.startSec + 0.03) continue;
    if (prev && Math.abs(prev.endSec - s.startSec) < 0.05) prev.endSec = best;
    s.startSec = best;
  }
  return kept.filter((s) => s.endSec - s.startSec >= 0.05);
}

function loudness(levelDb: number, silentShare: number, info: LevelInfo): Loudness {
  if (silentShare > 0.95) return 'silent';
  if (levelDb >= info.playingDb - 6) return 'loud';
  if (levelDb >= info.playingDb - 14) return 'medium';
  return 'quiet';
}

export function analyse(r: Rendered, job: AnalyseJob): ListenData {
  const { tempo, timeSig } = job;
  const spb = 60 / tempo;
  const startSec = job.start * spb;
  const toBeat = (sec: number): Beats => job.start + sec / spb;
  const info = levels(r.blockPower, r.covered);
  const blocks = info.silent.length;
  const isSilent = (t: number) => {
    const b = Math.floor(t * BLOCKS_PER_SECOND);
    return b < 0 || b >= blocks || info.silent[b] === 1;
  };
  // Where sound begins after nothing (a clip start): not an onset unless there is an attack.
  const edges = job.sources
    .filter(
      (s) =>
        !job.sources.some((p) => Math.abs(p.outStartSec + p.durationSec - s.outStartSec) < 1e-3),
    )
    .map((s) => s.outStartSec);
  const change = novelty(r.x, ANALYSIS_RATE);
  const onsets = detectOnsets(r.x, ANALYSIS_RATE, change, isSilent, edges);
  const clamp = (b: Beats) => Math.min(job.end, Math.max(job.start, b));

  // Pauses: a beat of silence, less an eighth for the note's release and the next attack.
  const pauses = silences(
    info,
    (1 - 1 / 8) * spb,
    BLOCKS_PER_SECOND,
    onsets.map((o) => o.t),
  ).map((s) => ({ start: r3(clamp(toBeat(s.start))), end: r3(clamp(toBeat(s.end))) }));

  // Pitch.
  const track = trackPitch(r.x, ANALYSIS_RATE, PITCH_HOP, isSilent);
  const tuningCents = tuning(track);
  const segments = rootSegments(track, tuningCents, onsets);
  const notes: ListenNote[] = segments.map((s) => ({
    beat: r3(toBeat(s.startSec)),
    length: r3((s.endSec - s.startSec) / spb),
    midi: s.midi,
    confidence: r2(s.confidence),
  }));

  // Grid, per region and for the whole span (song seconds: the grid starts at song time 0).
  const songOnsets: TimedOnset[] = onsets.map((o) => ({ t: o.t + startSec, strength: o.strength }));
  const whole = judgeGrid(songOnsets, startSec, job.end * spb, tempo);
  const regions: ListenRegion[] = [];
  const beatSet: number[] = [];
  for (const reg of job.regions) {
    const from = reg.start * spb;
    const to = reg.end * spb;
    const inside = songOnsets.filter((o) => o.t >= from - 0.02 && o.t < to);
    const read = judgeGrid(inside, from, to, tempo);
    regions.push({ start: r3(reg.start), end: r3(reg.end), grid: read.grid });
    for (const b of read.beatsSec) {
      const beat = b / spb;
      if (beat >= reg.start - 0.02 && beat < reg.end) beatSet.push(r3(beat));
    }
  }
  const beats = [...new Set(beatSet)].sort((a, b) => a - b);

  // Bars.
  const bpb = (timeSig[0] * 4) / timeSig[1];
  const firstBar = Math.floor(job.start / bpb + 1e-9);
  const lastBar = Math.max(firstBar, Math.ceil(job.end / bpb - 1e-9) - 1);
  const bars: ListenBar[] = [];
  for (let k = firstBar; k <= lastBar; k++) {
    const bs = k * bpb;
    const from = Math.max(bs, job.start);
    const to = Math.min(bs + bpb, job.end);
    const b0 = Math.max(0, Math.floor((from - job.start) * spb * BLOCKS_PER_SECOND));
    const b1 = Math.min(blocks, Math.ceil((to - job.start) * spb * BLOCKS_PER_SECOND));
    let power = 0;
    let silentCount = 0;
    for (let b = b0; b < b1; b++) {
      power += r.blockPower[b]!;
      if (info.silent[b]) silentCount++;
    }
    const n = Math.max(1, b1 - b0);
    const levelDb = r1(toDb(power / n));
    const level = loudness(levelDb, silentCount / n, info);
    // An onset belongs to the bar of its nearest sixteenth (one a hair early on the downbeat is
    // the downbeat's).
    const barOnsets = onsets
      .map((o) => toBeat(o.t))
      .filter((b) => {
        const q = Math.round(b * 4) / 4;
        return q >= bs - 1e-9 && q < bs + bpb - 1e-9 && b >= job.start - 1e-9 && b < job.end;
      })
      .map(r3);
    // Roots: each held note's share of the bar.
    const held: { beat: Beats; midi: number; len: number }[] = [];
    for (const s of segments) {
      const a = Math.max(from, toBeat(s.startSec));
      const e = Math.min(to, toBeat(s.endSec));
      if (e - a <= 0) continue;
      const last = held[held.length - 1];
      if (last && last.midi === s.midi) last.len += e - a;
      else held.push({ beat: a, midi: s.midi, len: e - a });
    }
    const totals = new Map<number, number>();
    for (const h of held) totals.set(h.midi, (totals.get(h.midi) ?? 0) + h.len);
    let root: number | null = null;
    let most = 0.25;
    for (const h of held) {
      const t = totals.get(h.midi)!;
      if (t > most) {
        most = t;
        root = h.midi;
      }
    }
    if (level === 'silent') root = null;
    const changes = held.filter((h) => h.len >= 0.45);
    const merged: { beat: Beats; midi: number }[] = [];
    for (const h of changes) {
      if (merged.length > 0 && merged[merged.length - 1]!.midi === h.midi) continue;
      merged.push({
        beat: r3(merged.length === 0 ? Math.max(from, h.beat) : h.beat),
        midi: h.midi,
      });
    }
    bars.push({
      bar: k + 1,
      start: r3(bs),
      level,
      levelDb,
      root,
      roots: root !== null && merged.length > 1 ? merged : [],
      onsets: barOnsets,
    });
  }

  // Key from the pitches found (fundamentals), the bass line deciding the tonic.
  const profile = new Array<number>(12).fill(0);
  const rootWeight = new Array<number>(12).fill(0);
  // Only frames inside a held note count: a pitch that never holds (noise, a pick) is not played.
  const held = (t: number, midi: number) =>
    segments.some((s) => s.midi === midi && t >= s.startSec - 0.02 && t <= s.endSec + 0.02);
  for (const f of track.frames) {
    if (f.root === null) continue;
    if (!held(f.t, midiOf(f.root, tuningCents))) continue;
    const pc = ((midiOf(f.root, tuningCents) % 12) + 12) % 12;
    rootWeight[pc] = rootWeight[pc]! + f.salience;
    for (const p of f.pitches) {
      const q = ((midiOf(p.f, tuningCents) % 12) + 12) % 12;
      profile[q] = profile[q]! + p.salience;
    }
  }
  const key = estimateKey(profile, rootWeight);

  const riff = job.riff
    ? readRiff({ x: r.x, rate: ANALYSIS_RATE, novelty: change, tuningCents, isSilent, edges })
    : null;

  return {
    start: r3(job.start),
    end: r3(job.end),
    tempo,
    timeSig,
    noiseFloorDb: r1(info.floorDb),
    grid: whole.grid,
    regions,
    beats,
    tuningCents: r1(segments.length > 0 ? tuningCents : 0),
    key,
    bars,
    pauses,
    sections: sections(bars, job, bpb),
    onsets: onsets.map((o) => ({ beat: r3(toBeat(o.t)), strength: r2(o.strength) })),
    notes,
    ...(riff
      ? {
          riff: riff.map((n) => ({
            beat: r3(clamp(toBeat(n.t))),
            length: r3((n.end - n.t) / spb),
            midi: n.midi,
            strength: r2(n.strength),
            db: r1(n.db),
          })),
        }
      : {}),
  };
}

/** Stretches where the playing stays alike; a new one where silence, level or density changes. */
function sections(bars: ListenBar[], job: AnalyseJob, bpb: number): ListenData['sections'] {
  if (bars.length === 0) return [];
  const density = bars.map((b) => b.onsets.length / bpb);
  const cuts: number[] = [0];
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  for (let i = 1; i < bars.length; i++) {
    const a = bars[i - 1]!;
    const b = bars[i]!;
    if ((a.level === 'silent') !== (b.level === 'silent')) {
      cuts.push(i);
      continue;
    }
    if (b.level === 'silent') continue;
    const before = bars.slice(Math.max(0, i - 2), i).filter((x) => x.level !== 'silent');
    const after = bars.slice(i, i + 2).filter((x) => x.level !== 'silent');
    if (before.length === 0 || after.length === 0) continue;
    const dl = med(after.map((x) => x.levelDb)) - med(before.map((x) => x.levelDb));
    const d0 = med(before.map((x) => density[bars.indexOf(x)]!));
    const d1 = med(after.map((x) => density[bars.indexOf(x)]!));
    const dense =
      Math.max(d0, d1) >= 0.5 && Math.max(d0, d1) >= 2 * Math.max(0.01, Math.min(d0, d1));
    if (Math.abs(dl) >= 6 || dense) cuts.push(i);
  }
  // Playing stretches under two bars join the one before (a fill is not a section).
  const kept: number[] = [];
  for (let k = 0; k < cuts.length; k++) {
    const from = cuts[k]!;
    const to = cuts[k + 1] ?? bars.length;
    const silent = bars[from]!.level === 'silent';
    if (
      kept.length > 0 &&
      !silent &&
      to - from < 2 &&
      bars[kept[kept.length - 1]!]!.level !== 'silent'
    )
      continue;
    kept.push(from);
  }
  return kept.map((from, k) => {
    const to = kept[k + 1] ?? bars.length;
    const counts = new Map<Loudness, number>();
    for (let i = from; i < to; i++)
      counts.set(bars[i]!.level, (counts.get(bars[i]!.level) ?? 0) + 1);
    const level = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    return {
      start: r3(Math.max(job.start, bars[from]!.start)),
      end: r3(Math.min(job.end, bars[to - 1]!.start + bpb)),
      level,
    };
  });
}
