// Hand-made ListenData for the drum and bass writers: what the hearing would report for a riff
// whose notes, pauses, sections and grid the test itself decides (ground truth is made).
import type {
  ListenBar,
  ListenData,
  ListenGrid,
  ListenNote,
  ListenRegion,
  ListenRiffNote,
  Loudness,
} from '../src/audio/listen-types.ts';

export interface BarSpec {
  /** 'pause' = a silent bar inside a pause (no onsets, no root). */
  level: Loudness | 'pause';
  /** MIDI root of the bar as the guitar plays it; null = unclear. */
  root: number | null;
  /** Root changes inside the bar: [beat within the bar, midi]. */
  changes?: [number, number][];
  /** Onsets within the bar: [beat within the bar, strength]; default the riff. */
  onsets?: [number, number][];
}

/** One bar of an eighth-note riff: accents on 1, the "and" of 2 and on 4 (strength ≥ 0.85). */
export const RIFF: [number, number][] = [
  [0, 1],
  [0.5, 0.35],
  [1, 0.4],
  [1.5, 0.85],
  [2, 0.4],
  [2.5, 0.35],
  [3, 0.9],
  [3.5, 0.4],
];

const LEVEL_DB: Record<Loudness, number> = { silent: -90, quiet: -32, medium: -22, loud: -14 };

export interface RegionSpec {
  start: number;
  end: number;
  grid: Partial<ListenGrid>;
  /** Heard beats inside the region (default: the song's beats; [] = no pulse found). */
  beats?: number[];
  /** Moves the onsets, root changes and notes of this region by this many beats. */
  shift?: number;
}

export interface BuildOptions {
  tempo?: number;
  timeSig?: [number, number];
  /** Song beat where the first bar spec starts (a span that does not start at the song start). */
  firstBeat?: number;
  /** Default: one on-grid region over the whole span. */
  regions?: RegionSpec[];
  sections?: ListenData['sections'];
  tuningCents?: number;
}

const grid = (g: Partial<ListenGrid>, tempo: number): ListenGrid => ({
  heardTempo: tempo,
  offsetMs: 0,
  fit: 0.9,
  verdict: 'on-grid',
  ...g,
});

/** ListenData built from per-bar specs. */
export function buildListen(specs: BarSpec[], opts: BuildOptions = {}): ListenData {
  const tempo = opts.tempo ?? 120;
  const timeSig = opts.timeSig ?? [4, 4];
  const perBar = (timeSig[0] * 4) / timeSig[1];
  const first = opts.firstBeat ?? 0;
  const end = first + specs.length * perBar;
  const regionSpecs: RegionSpec[] = opts.regions ?? [{ start: first, end, grid: {} }];
  const shiftAt = (beat: number) =>
    regionSpecs.find((r) => beat >= r.start - 1e-9 && beat < r.end - 1e-9)?.shift ?? 0;
  const bars: ListenBar[] = [];
  const onsets: ListenData['onsets'] = [];
  const notes: ListenNote[] = [];
  const riff: ListenRiffNote[] = [];
  const pauses: ListenData['pauses'] = [];
  specs.forEach((spec, i) => {
    const start = first + i * perBar;
    const shift = shiftAt(start);
    const silent = spec.level === 'pause' || spec.level === 'silent';
    const own = silent ? [] : (spec.onsets ?? RIFF);
    for (const [b, strength] of own) onsets.push({ beat: start + b + shift, strength });
    const level: Loudness = spec.level === 'pause' ? 'silent' : spec.level;
    const roots = (spec.changes ?? []).map(([b, midi]) => ({ beat: start + b + shift, midi }));
    bars.push({
      bar: Math.round(start / perBar) + 1,
      start,
      level,
      levelDb: LEVEL_DB[level],
      root: silent ? null : spec.root,
      roots,
      onsets: own.map(([b]) => start + b + shift),
    });
    if (spec.level === 'pause') {
      const last = pauses[pauses.length - 1];
      if (last && Math.abs(last.end - start) < 1e-9) last.end = start + perBar;
      else pauses.push({ start, end: start + perBar });
    }
    if (!silent && spec.root !== null) {
      own.forEach(([b, strength], k) => {
        const change = [...(spec.changes ?? [])].reverse().find(([at]) => at <= b + 1e-9);
        riff.push({
          beat: start + b + shift,
          length: (own[k + 1]?.[0] ?? perBar) - b,
          midi: change?.[1] ?? spec.root!,
          strength,
          db: LEVEL_DB[level],
        });
      });
      const points: [number, number][] = [[start + shift, spec.root]];
      for (const r of roots) points.push([r.beat, r.midi]);
      points.forEach(([beat, midi], k) => {
        const to = k + 1 < points.length ? points[k + 1]![0] : start + perBar + shift;
        notes.push({ beat, length: to - beat, midi, confidence: 0.9 });
      });
    }
  });
  const regions: ListenRegion[] = regionSpecs.map((r) => ({
    start: r.start,
    end: r.end,
    grid: grid(r.grid, tempo),
  }));
  const beats: number[] = [];
  for (const r of regionSpecs) {
    if (r.beats) {
      beats.push(...r.beats);
      continue;
    }
    const offset = r.grid.verdict === 'shifted' ? ((r.grid.offsetMs ?? 0) / 60000) * tempo : 0;
    for (let b = Math.ceil(r.start - 1e-9); b < r.end - 1e-9; b++) beats.push(b + offset);
  }
  return {
    start: first,
    end,
    tempo,
    timeSig,
    noiseFloorDb: -70,
    grid: grid(regionSpecs[0]?.grid ?? {}, tempo),
    regions,
    beats,
    tuningCents: opts.tuningCents ?? 0,
    key: { tonic: 4, scale: 'minor', confidence: 0.8, pitchClasses: [4, 7, 9, 2, 11, 0, 5] },
    bars,
    pauses,
    sections: opts.sections ?? [{ start: first, end, level: 'medium' }],
    onsets: onsets.filter((o) => o.beat >= first && o.beat < end),
    notes,
    riff: riff.filter((n) => n.length > 0),
  };
}

/** Deterministic pseudo-random numbers (mulberry32) for the invariant sweeps. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random but well-formed ListenData: pauses, null roots, changes, regions of every kind. */
export function randomListen(rand: () => number): ListenData {
  const levels: BarSpec['level'][] = ['quiet', 'medium', 'loud', 'pause', 'medium', 'loud'];
  const count = 2 + Math.floor(rand() * 14);
  const specs: BarSpec[] = [];
  for (let i = 0; i < count; i++) {
    const level = levels[Math.floor(rand() * levels.length)]!;
    const onsets: [number, number][] = [];
    const n = Math.floor(rand() * 9);
    for (let k = 0; k < n; k++) onsets.push([Math.floor(rand() * 16) / 4, rand()]);
    onsets.sort((a, b) => a[0] - b[0]);
    const root = rand() < 0.2 ? null : 28 + Math.floor(rand() * 30);
    const changes: [number, number][] =
      rand() < 0.3 ? [[1 + Math.floor(rand() * 3), 28 + Math.floor(rand() * 30)]] : [];
    specs.push({ level, root, changes, onsets });
  }
  const firstBeat = Math.floor(rand() * 4) * 4;
  const tempo = 80 + Math.floor(rand() * 100);
  const end = firstBeat + count * 4;
  // Cut the span into regions at random beats, each with its own reading.
  const cuts = [firstBeat];
  for (let b = firstBeat + 3; b < end - 1; b += 3) if (rand() < 0.25) cuts.push(b + rand());
  cuts.push(end);
  const regions: RegionSpec[] = cuts.slice(0, -1).map((start, i) => {
    const stop = cuts[i + 1]!;
    const pick = rand();
    if (pick < 0.35) return { start, end: stop, grid: { verdict: 'on-grid' } };
    if (pick < 0.6) {
      const offsetMs = (rand() - 0.5) * 120;
      return {
        start,
        end: stop,
        grid: { verdict: 'shifted', offsetMs },
        shift: (offsetMs / 60000) * tempo,
      };
    }
    const beats: number[] = [];
    const step = 0.8 + rand() * 0.5;
    if (pick < 0.85) for (let b = start + rand() * 0.5; b < stop; b += step) beats.push(b);
    return {
      start,
      end: stop,
      grid: { verdict: 'free', heardTempo: beats.length ? tempo / step : null, fit: 0.1 },
      beats,
    };
  });
  const data = buildListen(specs, { firstBeat, tempo, regions });
  const sectionCuts = [data.start];
  for (let b = data.start + 4; b < data.end; b += 4) if (rand() < 0.3) sectionCuts.push(b);
  sectionCuts.push(data.end);
  data.sections = sectionCuts.slice(0, -1).map((start, i) => ({
    start,
    end: sectionCuts[i + 1]!,
    level: data.bars.find((bar) => bar.start >= start - 1e-9)?.level ?? 'medium',
  }));
  return data;
}

/**
 * A player's timing as the real hearing reports it: every onset, root change and root-line note
 * moved by up to `amount` beats either way (real takes sit ±24-70 ms around the beat). The beat
 * list and the bar starts stay where they are.
 */
export function jittered(data: ListenData, rand: () => number, amount: number): ListenData {
  const moved = new Map<number, number>();
  const move = (beat: number) => {
    if (!moved.has(beat)) moved.set(beat, Math.max(data.start, beat + (rand() * 2 - 1) * amount));
    return moved.get(beat)!;
  };
  const onsets = data.onsets.map((o) => ({ ...o, beat: move(o.beat) }));
  return {
    ...data,
    onsets,
    bars: data.bars.map((b) => ({
      ...b,
      onsets: b.onsets.map(move),
      roots: b.roots.map((r) => ({ ...r, beat: move(r.beat) })),
    })),
    notes: data.notes.map((n) => ({ ...n, beat: move(n.beat) })),
  };
}
