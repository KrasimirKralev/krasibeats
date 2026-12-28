// The riff, note by note: one note for every pick stroke, with the pitch that sounds after it, and
// one more where the pitch changes without a clear stroke (a hammer-on, a pull-off, a slide, a run
// too fast for the stroke finder). The root line of the hearing (listen-analyse.ts) answers "which
// root holds here"; this answers "what was played", so a bass can double it.
import { RealFFT, hann } from './fft.ts';
import { fineEnvelope, refine } from './onsets.ts';
import type { Novelty, Onset } from './onsets.ts';
import { findPeaks, framePitches } from './pitch.ts';

export interface RiffNote {
  /** Seconds from the start of the signal. */
  t: number;
  end: number;
  /** MIDI number of the lowest strong pitch. */
  midi: number;
  /** 0..1: the stroke against the strong strokes of the same signal; 0 for a change without one. */
  strength: number;
  /** RMS of its first LEVEL_S in dBFS: how hard it was played. */
  db: number;
  /** 0..1: how far the readings of this note agree. */
  sure: number;
}

const FFT_SIZE = 8192;
/** The pick's own noise at the start of a note tells nothing about its pitch. */
const PICK_NOISE_S = 0.018;
const LEVEL_S = 0.12;
/** The longest and the shortest stretch one reading looks at. */
const LOOK_S = 0.34;
const SHORTEST_LOOK_S = 0.05;
/**
 * Two pitch lines, a frame every 10 ms. The long window tells the root of a power chord from its
 * fifth and still parts the sixteenths of a run; the short one helps with notes under SHORT_NOTE_S,
 * where the long one also hears the notes beside them.
 */
const HOP_S = 0.01;
const LONG_S = 0.128;
const SHORT_S = 0.084;
const SHORT_NOTE_S = 0.17;
/** A pitch must hold this long to be a note of its own without a stroke. */
const HOLD_S = 0.045;
/**
 * A stroke is where the sound changes most within ±STROKE_REACH_S, by this much more than on the
 * average around it. The hearing's onset finder asks more (it must never call noise a note) and
 * loses the strokes of a fast run, which stand close together.
 */
const STROKE_REACH_S = 0.03;
const STROKE_AROUND_S = 0.11;
const STROKE_OVER = 1.5;
/** Strokes weaker than this are the wobble of a held chord. */
const WEAKEST = 0.12;
const SHORTEST_NOTE_S = 0.04;
/** A stroke under this strength must also lift the level or change the pitch. */
const DOUBTFUL = 0.3;
/** Semitones from a root to what sounds with it in a power chord: fifth, octave, and above. */
const CHORD_TONES = new Set([5, 7, 12, 19, 24, 28, 31]);
/** Of two readings a chord tone apart the lower is the root when it has this share of the other. */
const ROOT_SHARE = 0.4;
/** Under an open chord an amp hums a fourth below its root: D2, which nobody plays, under a G. */
const FOURTH = 5;
/** A second reading of a short note counts from this share of the first. */
const TRACE = 0.2;
/** How many semitones nearer to its neighbours the second reading must lie. */
const IN_LINE = 6;
/** How far an attack stands out from what is around it: enough to move a note there, or to believe it. */
const SOME_ATTACK = 1.6;
const CLEAR_ATTACK = 4;
/** One swing of a vibrato is shorter than this. */
const VIBRATO_S = 0.2;
/** How late after its stroke a pitch may come clear. */
const LATE_S = 0.2;
/** How far a change of pitch is moved to the attack that made it. */
const SNAP_S = 0.06;
/** A harmonic this far under the strong ones is not there (-30 dB). */
const NOTHING = 10 ** (-30 / 20);

interface Heard {
  midi: number;
  sure: number;
  /** A second reading of a short note, a chord tone above `midi`. */
  over?: number;
}

interface Root extends Heard {
  /** What it is if `midi`, a fourth under the clearest reading, is only the hum of the amp. */
  orElse?: Heard;
}

export interface RiffInput {
  x: Float32Array;
  rate: number;
  novelty: Novelty;
  tuningCents: number;
  isSilent: (t: number) => boolean;
  /** Seconds where sound begins after nothing (a clip start). */
  edges?: number[];
}

/** The pitch every HOP_S as a whole MIDI number, or null: worked out where it is asked for. */
type Line = (frame: number) => number | null;

const midiOf = (f: number, tuningCents: number) =>
  Math.round(69 + 12 * Math.log2(f / 440) - tuningCents / 100);

/** The pitch of a stretch of the sound: seconds it begins at, samples it is long. */
type Look = (from: number, samples: number) => number | null;

function lookerOf({ x, rate, tuningCents }: RiffInput): Look {
  const fft = new RealFFT(FFT_SIZE);
  const mag = new Float32Array(FFT_SIZE / 2 + 1);
  const windows = new Map<number, Float32Array>();
  /** The strongest bin within 3 % of a frequency. */
  const at = (f: number) => {
    let top = 0;
    const to = Math.min(mag.length - 1, Math.ceil((f * 1.03 * FFT_SIZE) / rate));
    for (let k = Math.floor((f * 0.97 * FFT_SIZE) / rate); k <= to; k++)
      top = Math.max(top, mag[k]!);
    return top;
  };
  return (from, samples) => {
    // Lengths in steps of 64 samples: a handful of windows serves every note.
    const length = Math.min(FFT_SIZE, Math.floor(samples / 64) * 64);
    let win = windows.get(length);
    if (!win) windows.set(length, (win = hann(length)));
    fft.magnitude(x, Math.round(from * rate), win, mag);
    const { root } = framePitches(findPeaks(mag, rate));
    if (root === null) return null;
    // The strings of an open major chord are the harmonics 2 to 6 of a note an octave below it that
    // nobody plays: it has neither a fundamental of its own nor the seventh harmonic.
    const least = NOTHING * Math.max(at(2 * root), at(3 * root));
    const unplayed = at(root) < least && at(7 * root) < least;
    return midiOf(unplayed ? 2 * root : root, tuningCents);
  };
}

/**
 * A pitch line through a window of `windowS`. Every second frame is looked at; the one between two
 * that agree is theirs, so a held chord costs half. A frame that disagrees with what is around it
 * (one frame of a pick or a slide) takes the pitch most of them have.
 */
function lineOf(look: Look, { x, rate, isSilent }: RiffInput, windowS: number): Line {
  const samples = windowS * rate;
  const frames = Math.ceil(x.length / rate / HOP_S);
  const raw = new Map<number, number | null>();
  const calm = new Map<number, number | null>();
  const readAt = (i: number): number | null => {
    if (i < 0 || i >= frames || isSilent(i * HOP_S)) return null;
    return look(i * HOP_S - windowS / 2, samples);
  };
  const rawAt = (i: number): number | null => {
    let m = raw.get(i);
    if (m !== undefined) return m;
    if (i % 2 === 0) m = readAt(i);
    else {
      const before = rawAt(i - 1);
      m = before === rawAt(i + 1) ? before : readAt(i);
    }
    raw.set(i, m);
    return m;
  };
  return (i) => {
    let m = calm.get(i);
    if (m !== undefined) return m;
    const count = new Map<number | null, number>();
    for (let k = i - 2; k <= i + 2; k++) {
      const v = rawAt(k);
      count.set(v, (count.get(v) ?? 0) + (k === i ? 1.5 : 1));
    }
    m = rawAt(i);
    let most = -1;
    for (const [v, n] of count) if (n > most) [m, most] = [v, n];
    calm.set(i, m);
    return m;
  };
}

/** The pick strokes: the peaks of the change in the sound, each placed on its attack. */
function strokesOf({ x, rate, novelty, isSilent, edges = [] }: RiffInput): Onset[] {
  const { flux, hop, t0 } = novelty;
  const sorted = Float32Array.from(flux).sort();
  const floor = 0.05 * (sorted[Math.floor(0.99 * (sorted.length - 1))] ?? 0) + 1e-3;
  const reach = Math.round(STROKE_REACH_S / hop);
  const around = Math.round(STROKE_AROUND_S / hop);
  const sums = new Float64Array(flux.length + 1);
  for (let j = 0; j < flux.length; j++) sums[j + 1] = sums[j]! + flux[j]!;
  const env = fineEnvelope(x, rate);
  const picks: { t: number; f: number }[] = [];
  for (let j = 0; j < flux.length; j++) {
    const f = flux[j]!;
    const a = Math.max(0, j - around);
    const b = Math.min(flux.length, j + around + 1);
    if (f < floor + (STROKE_OVER * (sums[b]! - sums[a]!)) / (b - a)) continue;
    let top = true;
    for (let k = Math.max(0, j - reach); top && k <= Math.min(flux.length - 1, j + reach); k++)
      top = flux[k]! < f || k === j || (flux[k] === f && k > j);
    const t = t0 + j * hop;
    if (top && !(isSilent(t) && isSilent(t + 0.02))) picks.push({ t: refine(env, rate, t), f });
  }
  const strong = picks.map((p) => p.f).sort((p, q) => p - q);
  const full = strong[Math.floor(0.9 * (strong.length - 1))] ?? 1;
  const strokes: Onset[] = [];
  for (const { t, f } of picks.sort((p, q) => p.t - q.t)) {
    const strength = Math.min(1, f / full);
    if (strength < WEAKEST) continue;
    const last = strokes[strokes.length - 1];
    // Two peaks placed on one attack are one stroke.
    if (!last || t - last.t >= SHORTEST_NOTE_S) strokes.push({ t, strength });
    else if (strength > last.strength) strokes[strokes.length - 1] = { t, strength };
  }
  // Sound that begins without a stroke (a clip cut into a held note) is a note as well.
  const begins = edges.filter((e) => !isSilent(e + 0.03) && !strokes.some((o) => near(o.t, e)));
  return [...strokes, ...begins.map((t) => ({ t, strength: 0 }))].sort((p, q) => p.t - q.t);
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.05;

function levelDb(x: Float32Array, rate: number, from: number, to: number): number {
  const a = Math.max(0, Math.round(from * rate));
  const b = Math.min(x.length, Math.round(to * rate));
  let sum = 0;
  for (let i = a; i < b; i++) sum += x[i]! * x[i]!;
  return b > a ? 10 * Math.log10(sum / (b - a) + 1e-12) : -120;
}

/**
 * Where the sound changes most within SNAP_S of `t`: the attack a change of pitch belongs to, and
 * how far it stands out from what is around it (1 = not at all: the pitch slid there).
 */
function attackNear(
  { flux, hop, t0 }: Novelty,
  t: number,
  after: number,
  before: number,
): { t: number; stands: number } {
  let best = t;
  let most = 0;
  let sum = 0;
  let n = 0;
  const from = Math.max(0, Math.ceil((Math.max(after, t - SNAP_S) - t0) / hop));
  const to = Math.min(flux.length - 1, Math.floor((Math.min(before, t + SNAP_S) - t0) / hop));
  for (let j = from; j <= to; j++) {
    sum += flux[j]!;
    n++;
    if (flux[j]! > most) [most, best] = [flux[j]!, t0 + j * hop];
  }
  return { t: best, stands: n > 0 && sum > 0 ? (most * n) / sum : 0 };
}

const framesOf = (from: number, to: number): [number, number] => [
  Math.max(0, Math.ceil(from / HOP_S)),
  Math.floor(to / HOP_S),
];

interface Run {
  from: number;
  to: number;
  midi: number;
}

/** Stretches of one pitch in a line between two times (seconds), short ones dropped. */
function runsOf(line: Line, from: number, to: number): Run[] {
  const [a, b] = framesOf(from, to);
  const runs: Run[] = [];
  let i = a;
  while (i < b) {
    const midi = line(i);
    let e = i;
    while (e < b && line(e) === midi) e++;
    if (midi !== null && (e - i) * HOP_S >= HOLD_S - 1e-9) {
      const last = runs[runs.length - 1];
      // An octave away is the same string heard through another harmonic, not a new note.
      if (last && (midi - last.midi) % 12 === 0) last.to = e * HOP_S;
      else runs.push({ from: i * HOP_S, to: e * HOP_S, midi });
    }
    i = e;
  }
  return runs;
}

/** The share of a line's frames between two times that each pitch has. */
function sharesOf(line: Line, from: number, to: number): Map<number, number> {
  const [a, b] = framesOf(from, to);
  const out = new Map<number, number>();
  for (let i = a; i < b; i++) {
    const m = line(i);
    if (m !== null) out.set(m, (out.get(m) ?? 0) + 1 / (b - a));
  }
  return out;
}

export function readRiff(input: RiffInput): RiffNote[] {
  const { x, rate, isSilent, novelty } = input;
  const look = lookerOf(input);
  const long = lineOf(look, input, LONG_S);
  const short = lineOf(look, input, SHORT_S);
  const total = x.length / rate;
  const strokes = strokesOf(input);

  /** The root of one piece: what the two lines and one look at the whole piece agree on. */
  const rootOf = (from: number, to: number): Root | null => {
    const brief = to - from < SHORT_NOTE_S;
    const score = new Map<number, number>();
    const add = (m: number, v: number) => score.set(m, (score.get(m) ?? 0) + v);
    const length = Math.min(LOOK_S, to - from - PICK_NOISE_S - 0.004);
    const whole = length < SHORTEST_LOOK_S ? null : look(from + PICK_NOISE_S, length * rate);
    if (whole !== null) add(whole, 1);
    // The middle of the piece: at its edges a window still sees the notes beside it.
    for (const [m, v] of sharesOf(long, from + 0.035, to - 0.03)) add(m, 1.4 * v);
    if (brief) for (const [m, v] of sharesOf(short, from + 0.025, to - 0.02)) add(m, 0.8 * v);
    const ranked = [...score].sort((a, b) => b[1] - a[1]);
    const best = ranked[0];
    if (!best) return null;
    const all = ranked.reduce((sum, [, v]) => sum + v, 0);
    const heard = (under?: [midi: number, share: number]): Heard => {
      const midi = under?.[0] ?? best[0];
      const over =
        brief && ranked.find(([m, v]) => CHORD_TONES.has(m - midi) && v >= TRACE * best[1]);
      const sure = ((under?.[1] ?? 0) + best[1]) / Math.max(1.5, all);
      return { midi, sure, ...(over ? { over: over[0] } : {}) };
    };
    const below = ranked.filter(
      ([m, v]) => CHORD_TONES.has(best[0] - m) && v >= ROOT_SHARE * best[1],
    );
    const hum = below[0] !== undefined && best[0] - below[0][0] === FOURTH;
    return {
      ...heard(below[0]),
      ...(hum ? { orElse: heard(below.find(([m]) => best[0] - m !== FOURTH)) } : {}),
    };
  };

  const notes: (RiffNote & Root)[] = [];
  /** A stroke whose own piece had no pitch yet. */
  let open: Onset | null = null;
  for (const [i, o] of strokes.entries()) {
    const next = strokes[i + 1]?.t ?? total;
    // The note is over where the playing goes silent.
    let end = next;
    for (let t = o.t + 0.05; t < next; t += 0.01) {
      if (isSilent(t) && isSilent(t + 0.02)) {
        end = t;
        break;
      }
    }
    if (end - o.t < SHORTEST_NOTE_S) continue;
    // Where the pitch moves on without a stroke, a piece of its own begins.
    const runs = runsOf(long, o.t + 0.02, end);
    const cuts = [o.t];
    let held: number | null = null;
    for (const [k, run] of runs.entries()) {
      if (held === null) {
        held = run.midi;
        continue;
      }
      if (run.midi === held) continue;
      // The window sees the new pitch late and the old one long: the change lies between them.
      const change = (runs[k - 1]!.to + run.from) / 2;
      const after = cuts[cuts.length - 1]! + 0.05;
      const attack = attackNear(novelty, change, after, end);
      // As a chord dies down, its fifth or an overtone may outlast its root, and a slow low root
      // may come up under its fifth: no new note.
      const rings = CHORD_TONES.has(Math.abs(run.midi - held));
      // A bent string that comes back at once is vibrato.
      const bent =
        Math.abs(run.midi - held) === 1 &&
        runs[k + 1]?.midi === held &&
        run.to - run.from < VIBRATO_S;
      if ((rings || bent) && attack.stands < CLEAR_ATTACK) continue;
      cuts.push(Math.max(attack.stands >= SOME_ATTACK ? attack.t : change, after));
      held = run.midi;
    }
    for (const [k, from] of cuts.entries()) {
      const to = cuts[k + 1] ?? end;
      const root = to - from >= SHORTEST_NOTE_S ? rootOf(from, to) : null;
      const stroke = { t: from, strength: k === 0 ? o.strength : 0 };
      if (!root) {
        open ??= stroke;
        continue;
      }
      // The pitch of a hard stroke may come clear only after the first wobble behind it.
      const late = open && stroke.strength < DOUBTFUL && from - open.t < LATE_S;
      const struck = late ? open! : stroke;
      const db = levelDb(x, rate, struck.t, Math.min(to, struck.t + LEVEL_S));
      notes.push({ ...struck, end: to, db, ...root });
      open = null;
    }
  }
  return withoutWobble(inLine(withoutHum(notes)), x, rate);
}

/**
 * The lower of two notes a fourth apart is a string that was struck when the guitar also plays it
 * by itself, more often than it is heard under the other: else it is the hum of the amp.
 */
function withoutHum(notes: (RiffNote & Root)[]): (RiffNote & Heard)[] {
  const alone = new Map<number, number>();
  for (const { midi, orElse } of notes) alone.set(midi, (alone.get(midi) ?? 0) + (orElse ? -1 : 1));
  return notes.map(({ orElse, over, ...n }) => {
    if (orElse && alone.get(n.midi)! <= 0) return { ...n, ...orElse };
    return over === undefined ? n : { ...n, over };
  });
}

/**
 * In a run over a low string that still rings, the ringing string reads as the root of a short
 * note. The note above it is what was played when it lies in line with the notes beside it.
 */
function inLine(notes: (RiffNote & Heard)[]): RiffNote[] {
  return notes.map(({ over, ...n }, i) => {
    if (over === undefined) return n;
    const beside = [notes[i - 1], notes[i + 1]].filter(
      (b) => b && (Math.abs(b.t - n.end) < 0.05 || Math.abs(b.end - n.t) < 0.05),
    );
    if (!beside.length) return n;
    const jump = (m: number) => beside.reduce((sum, b) => sum + Math.abs(b!.midi - m), 0);
    return jump(over) <= jump(n.midi) - IN_LINE ? { ...n, midi: over } : n;
  });
}

/**
 * A weak stroke, or a change without one, that brings no new pitch and does not lift the level is
 * the note before, still ringing. So is one that brings another string of the same chord: under a
 * short piece it is the root, which comes up slower than its fifth.
 */
function withoutWobble(notes: RiffNote[], x: Float32Array, rate: number): RiffNote[] {
  const out: RiffNote[] = [];
  for (const n of notes) {
    const last = out[out.length - 1];
    if (last && n.t - last.end < 0.02 && n.strength < DOUBTFUL) {
      const root = last.end - last.t < SHORT_NOTE_S && CHORD_TONES.has(last.midi - n.midi);
      const lift = levelDb(x, rate, n.t, n.t + 0.04) - levelDb(x, rate, n.t - 0.045, n.t - 0.005);
      if ((n.midi === last.midi || (root && last.strength > n.strength)) && lift < 1.5) {
        last.end = n.end;
        last.midi = n.midi;
        continue;
      }
    }
    out.push({ ...n });
  }
  return out;
}
