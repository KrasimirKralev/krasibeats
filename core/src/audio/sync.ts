// Sync: how far each recording sits from the song's grid, from another track's audio, or from a
// drum track's notes (contract: docs/api.md). Read-only.
// Every number is a measurement of onsets (note starts); nothing here is heard.
import { log } from '../log.ts';
import { clipEnd, findClip, findTrack } from '../model/lookup.ts';
import { takePath } from '../model/paths.ts';
import { beatToBar, beatsToSeconds, secondsPerBeat } from '../model/time.ts';
import type { AudioClip, Song, Track } from '../model/types.ts';
import { UserError } from '../errors.ts';
import { addOnsetBump, onsetEnvelope, strongOnsets, yieldToLoop } from './onsets.ts';
import type { Pause } from './onsets.ts';
import type { SyncReading, SyncVerdict } from './parts-types.ts';
import { readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

/**
 * inSyncMs: below this a clip is in sync (about the spread of a tight player's own notes, and
 * 3.4 m of sound travel). minConfidence: below this the reading is "cannot tell". driftMs: start
 * and end apart by this much cannot both land within inSyncMs with one move. maxLagMs: how far
 * the search against a track reaches either way.
 */
export const SYNC_LIMITS = { inSyncMs: 10, minConfidence: 0.5, driftMs: 20, maxLagMs: 200 };

/** A clip shorter than this has too few notes to read. */
const MIN_CLIP_MS = 2000;
/** Fewer note starts than this and the grid reading is not tried. */
const MIN_ONSETS = 8;
/** Peaks closer than this to the best lag belong to its own bump. */
const RIVAL_GAP_MS = 20;
/** The segments that measure drift search this far around the clip's own offset. */
const SEGMENT_REACH_MS = 60;
/** Past the ±maxLagMs window the search looks this many times further for a better match. */
const WIDE_FACTOR = 2.5;
/** Drift is measured in pieces of about this length (2 to 8 of them). */
const SEGMENT_MS = 5000;

export interface SyncRequest {
  song: Song;
  songDir: string;
  /** Default (neither given): every audio clip of the song. */
  clipIds?: string[];
  trackIds?: string[];
  /** 'grid' (default) or a track id. */
  reference?: string;
  /** Called between blocks of work; default yields to the event loop. */
  pause?: Pause;
}

export interface SyncCheck {
  reference: string;
  clips: SyncReading[];
  text: string;
}

export interface SyncTarget {
  track: Track;
  clip: AudioClip;
}

interface Measure {
  offsetMs: number;
  confidence: number;
  driftMs: number;
  /** Drift stands out from the scatter of the pieces (3 standard errors). */
  driftSure: boolean;
  /** Why it could not be read, in plain words (a reading of confidence 0). */
  why?: string;
  /** The grid fold that fits best ("eighths"). */
  fold?: string;
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const round1 = (x: number) => Math.round(x * 10) / 10 || 0;

const nothing = (why: string): Measure => ({
  offsetMs: 0,
  confidence: 0,
  driftMs: 0,
  driftSure: false,
  why,
});

/** One clip's reading with the words behind it (what `sync.fix` says when it skips the clip). */
export interface SyncMeasured {
  reading: SyncReading;
  /** Why it cannot be moved, in plain words; absent when it is late or early. */
  hold?: string;
}

export interface SyncMeasurement {
  reference: string;
  refTrack: Track | null;
  measured: SyncMeasured[];
  text: string;
}

/** `sync.check`: the contract's shape. */
export async function checkSync(request: SyncRequest): Promise<SyncCheck> {
  const { reference, measured, text } = await measureSync(request);
  return { reference, clips: measured.map((m) => m.reading), text };
}

export async function measureSync(request: SyncRequest): Promise<SyncMeasurement> {
  const { song, songDir } = request;
  const pause = request.pause ?? yieldToLoop;
  const reference = request.reference ?? 'grid';
  const refTrack = reference === 'grid' ? null : findTrack(song, reference);
  const asked = pickTargets(song, request);
  const targets = asked.filter((t) => t.track !== refTrack);
  const skippedRef = asked.length > targets.length;
  const ref = refTrack ? await referenceEnvelope(song, songDir, refTrack, pause) : null;

  const measured: SyncMeasured[] = [];
  const lines: string[] = [];
  for (const target of targets) {
    const m = ref
      ? await measureAgainstTrack(song, songDir, target, ref, pause)
      : await measureAgainstGrid(song, songDir, target, pause);
    const verdict = verdictOf(m);
    const reading: SyncReading = {
      clipId: target.clip.id,
      trackId: target.track.id,
      name: target.clip.name,
      offsetMs: round1(m.offsetMs),
      confidence: Math.round(clamp01(m.confidence) * 100) / 100,
      driftMs: round1(m.driftMs),
      verdict,
    };
    const hold = holdReason(reading, m, refTrack);
    measured.push(hold === undefined ? { reading } : { reading, hold });
    lines.push(describe(song, target, reading, m, refTrack));
  }
  const text = header(song, refTrack, skippedRef, targets.length, lines);
  return { reference, refTrack, measured, text };
}

export function verdictOf(m: Pick<Measure, 'offsetMs' | 'confidence' | 'driftMs' | 'driftSure'>) {
  const { inSyncMs, minConfidence, driftMs } = SYNC_LIMITS;
  let verdict: SyncVerdict;
  if (!(m.confidence >= minConfidence)) verdict = 'unsure';
  else if (m.driftSure && Math.abs(m.driftMs) >= driftMs) verdict = 'drifts';
  else if (Math.abs(m.offsetMs) < inSyncMs) verdict = 'in-sync';
  else verdict = m.offsetMs > 0 ? 'late' : 'early';
  return verdict;
}

/** The audio clips asked for, once each, in song order. */
export function pickTargets(
  song: Song,
  request: Pick<SyncRequest, 'clipIds' | 'trackIds'>,
): SyncTarget[] {
  const wanted = new Set<string>();
  const all = !request.clipIds && !request.trackIds;
  for (const id of request.clipIds ?? []) {
    const { clip } = findClip(song, id);
    if (clip.kind !== 'audio') {
      throw new UserError(
        `Clip ${clip.name} is a drum clip: sync measures recordings (audio clips)`,
      );
    }
    wanted.add(id);
  }
  for (const id of request.trackIds ?? []) {
    const track = findTrack(song, id);
    if (track.kind !== 'audio') {
      throw new UserError(
        `${track.name} is a drum track: sync measures recordings on audio tracks`,
      );
    }
    for (const clip of track.clips) wanted.add(clip.id);
  }
  const targets: SyncTarget[] = [];
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      if (clip.kind === 'audio' && (all || wanted.has(clip.id))) targets.push({ track, clip });
    }
  }
  return targets;
}

// ---- the clip's own onsets ------------------------------------------------------------------

interface ClipAudio {
  /** Song millisecond of env[0]. */
  firstMs: number;
  env: Float32Array;
}

/** The clip's onset strength on the song's millisecond grid, or why it cannot be had. */
async function clipEnvelope(
  song: Song,
  songDir: string,
  clip: AudioClip,
  pause: Pause,
): Promise<ClipAudio | string> {
  const startMs = beatsToSeconds(clip.start, song.tempo) * 1000;
  const endMs = beatsToSeconds(clipEnd(clip), song.tempo) * 1000;
  if (endMs - startMs < MIN_CLIP_MS) return 'too short to measure (under 2 s)';
  const take = clip.takes[clip.activeTake];
  if (!take) return 'it has no take';
  let info: WavInfo;
  const path = takePath(songDir, take.file);
  try {
    info = await readWavInfo(path);
  } catch (error) {
    log.warn(`Sync: ${take.file} cannot be read`, error);
    return `its recording ${take.file} cannot be read`;
  }
  const firstMs = Math.ceil(startMs);
  const frames = Math.floor(endMs) - firstMs;
  const firstSecond = take.offset + (firstMs - startMs) / 1000;
  return { firstMs, env: await onsetEnvelope(path, info, firstSecond, frames, pause) };
}

// ---- against the grid -----------------------------------------------------------------------

interface Fold {
  name: string;
  /** Beats per step. */
  step: number;
}

/** Coarse first: on a tie the coarser fold wins, it sees offsets twice as far. */
const FOLDS: Fold[] = [
  { name: 'beats', step: 1 },
  { name: 'eighths', step: 1 / 2 },
  { name: 'eighth triplets', step: 1 / 3 },
  { name: 'sixteenths', step: 1 / 4 },
];

interface Circular {
  /** Mean phase -0.5..0.5 of a step (+ = late). */
  phase: number;
  /** 0..1, how tightly the onsets gather (1 = all at one phase). */
  r: number;
  /** Effective count of onsets (weights equalised). */
  n: number;
  /** Weighted mean time in ms. */
  at: number;
}

function circular(onsets: { ms: number; w: number }[], periodMs: number): Circular {
  let c = 0;
  let s = 0;
  let sw = 0;
  let sw2 = 0;
  let st = 0;
  for (const o of onsets) {
    const angle = (2 * Math.PI * o.ms) / periodMs;
    c += o.w * Math.cos(angle);
    s += o.w * Math.sin(angle);
    sw += o.w;
    sw2 += o.w * o.w;
    st += o.w * o.ms;
  }
  if (sw <= 0) return { phase: 0, r: 0, n: 0, at: 0 };
  return {
    phase: Math.atan2(s, c) / (2 * Math.PI),
    r: Math.hypot(c, s) / sw,
    n: (sw * sw) / sw2,
    at: st / sw,
  };
}

/** Standard error of a circular mean, in ms. */
function circularSe(m: Circular, periodMs: number): number {
  if (m.n <= 0 || m.r <= 0) return Infinity;
  const spread = Math.sqrt(-2 * Math.log(Math.min(1 - 1e-9, m.r)));
  return ((spread / Math.sqrt(m.n)) * periodMs) / (2 * Math.PI);
}

async function measureAgainstGrid(
  song: Song,
  songDir: string,
  { clip }: SyncTarget,
  pause: Pause,
): Promise<Measure> {
  const audio = await clipEnvelope(song, songDir, clip, pause);
  if (typeof audio === 'string') return nothing(audio);
  const onsets = strongOnsets(audio.env).map((o) => ({ ms: audio.firstMs + o.at, w: o.strength }));
  if (onsets.length < MIN_ONSETS) return nothing('no clear notes to measure');
  const beatMs = secondsPerBeat(song.tempo) * 1000;
  let best: { fold: Fold; m: Circular } | null = null;
  for (const fold of FOLDS) {
    const m = circular(onsets, fold.step * beatMs);
    if (!best || m.r > best.m.r + 0.02) best = { fold, m };
  }
  const { fold, m } = best!;
  const periodMs = fold.step * beatMs;
  const offsetMs = m.phase * periodMs;
  // Rayleigh's z: around 1 for notes at random phases; 6 is chance less than 1 in 400.
  const z = m.n * m.r * m.r;
  const se = circularSe(m, periodMs);
  // Half a step off cannot be told early from late; the last fifth before that loses certainty.
  const halfway = clamp01((0.5 - Math.abs(m.phase)) / 0.1);
  const confidence = Math.min(clamp01((z - 6) / 14), clamp01(1 - (se - 2) / 8)) * halfway;
  const drift = driftFromPieces(clip, song, (from, to) => {
    const part = onsets.filter((o) => o.ms >= from && o.ms < to);
    if (part.length < 4) return null;
    const pm = circular(part, periodMs);
    if (pm.n * pm.r * pm.r < 4) return null;
    // Unwrapped around the whole clip's phase, so a piece never jumps a whole step.
    let d = pm.phase - m.phase;
    d -= Math.round(d);
    return { offsetMs: (m.phase + d) * periodMs, at: pm.at, se: circularSe(pm, periodMs) };
  });
  return { offsetMs, confidence, ...drift, fold: fold.name };
}

// ---- against a track ------------------------------------------------------------------------

interface Reference {
  track: Track;
  kind: 'audio' | 'notes';
  /** Onset strength per song millisecond. */
  env: Float32Array;
  /** 1 where the reference has audio or notes. */
  mask: Uint8Array;
}

async function referenceEnvelope(
  song: Song,
  songDir: string,
  track: Track,
  pause: Pause,
): Promise<Reference> {
  const ends = song.tracks.flatMap((t) => t.clips.map((c) => clipEnd(c)));
  const totalMs =
    Math.ceil(beatsToSeconds(Math.max(0, ...ends), song.tempo) * 1000) +
    Math.round(WIDE_FACTOR * SYNC_LIMITS.maxLagMs) +
    SEGMENT_REACH_MS +
    8;
  const env = new Float32Array(totalMs);
  const mask = new Uint8Array(totalMs);
  const msOf = (beat: number) => beatsToSeconds(beat, song.tempo) * 1000;
  if (track.kind === 'drums') {
    let notes = 0;
    for (const clip of track.clips) {
      if (clip.kind !== 'drums') continue;
      for (let k = Math.ceil(msOf(clip.start)); k < msOf(clipEnd(clip)) && k < totalMs; k++) {
        mask[k] = 1;
      }
      for (const note of clip.notes) {
        addOnsetBump(env, msOf(clip.start + note.beat), note.velocity / 127);
        notes++;
      }
    }
    if (notes === 0) throw new UserError(`${track.name} has no notes to measure against`);
    return { track, kind: 'notes', env, mask };
  }
  const clips = track.clips.filter((c): c is AudioClip => c.kind === 'audio');
  if (clips.length === 0) throw new UserError(`${track.name} has no audio to measure against`);
  for (const clip of clips) {
    const audio = await clipEnvelope(song, songDir, clip, pause);
    if (typeof audio === 'string') continue;
    for (let i = 0; i < audio.env.length; i++) {
      const k = audio.firstMs + i;
      if (k < 0 || k >= totalMs) continue;
      env[k] = env[k]! + audio.env[i]!;
      mask[k] = 1;
    }
  }
  return { track, kind: 'audio', env, mask };
}

/**
 * Normalised cross-correlation at lags lagLo, lagLo+stride, … lagHi (+ = the clip plays late):
 * the clip's frames [from, to) (song ms, every `stride`-th) against the reference `lag` ms
 * earlier, only where the reference has audio.
 */
async function correlate(
  audio: ClipAudio,
  ref: Reference,
  from: number,
  to: number,
  lagLo: number,
  lagHi: number,
  stride: number,
  pause: Pause,
): Promise<Float64Array> {
  const { env: b, mask } = ref;
  const a = audio.env;
  const base = audio.firstMs;
  // Means over the region the lags reach, so a constant level counts for nothing.
  let sa = 0;
  for (let k = from; k < to; k++) sa += a[k - base]!;
  const meanA = sa / Math.max(1, to - from);
  let sb = 0;
  let nb = 0;
  for (let k = from - lagHi; k < to - lagLo; k++) {
    if (k >= 0 && k < b.length && mask[k]) {
      sb += b[k]!;
      nb++;
    }
  }
  const meanB = nb ? sb / nb : 0;
  const count = Math.floor((lagHi - lagLo) / stride) + 1;
  const r = new Float64Array(count);
  let work = 0;
  for (let i = 0; i < count; i++) {
    const lag = lagLo + i * stride;
    let num = 0;
    let na = 0;
    let nbb = 0;
    for (let k = from; k < to; k += stride) {
      const j = k - lag;
      if (j < 0 || j >= b.length || !mask[j]) continue;
      const x = a[k - base]! - meanA;
      const y = b[j]! - meanB;
      num += x * y;
      na += x * x;
      nbb += y * y;
    }
    r[i] = na > 0 && nbb > 0 ? num / Math.sqrt(na * nbb) : 0;
    // About a million products between pauses keeps every stall to a few ms.
    work += (to - from) / stride;
    if (work > 1e6) {
      work = 0;
      await pause();
    }
  }
  return r;
}

interface Peak {
  /** Lag in ms, refined below one ms. */
  lag: number;
  value: number;
  /** The best other peak inside the window, further than RIVAL_GAP_MS away (0 when none). */
  rival: number;
  /** The best lag inside the window lies on its edge. */
  atEdge: boolean;
  /** A clearly better match outside the window (its lag), when there is one. */
  outside?: number;
}

/** Coarse steps of the search; the bump of a note is 32 ms wide, so 4 ms steps miss nothing. */
const COARSE_MS = 4;

/**
 * Best lag in [lo, hi]: a coarse scan over [wideLo, wideHi] (4 ms steps, every 4th frame), then
 * every lag and frame within ±6 ms of the coarse best, refined below one ms by a parabola.
 */
async function search(
  audio: ClipAudio,
  ref: Reference,
  from: number,
  to: number,
  lo: number,
  hi: number,
  wideLo: number,
  wideHi: number,
  pause: Pause,
): Promise<Peak> {
  const coarse = await correlate(audio, ref, from, to, wideLo, wideHi, COARSE_MS, pause);
  const lagAt = (i: number) => wideLo + i * COARSE_MS;
  let bestIn = -1;
  let bestAll = 0;
  for (let i = 0; i < coarse.length; i++) {
    if (coarse[i]! > coarse[bestAll]!) bestAll = i;
    const lag = lagAt(i);
    if (lag >= lo && lag <= hi && (bestIn < 0 || coarse[i]! > coarse[bestIn]!)) bestIn = i;
  }
  let rival = 0;
  for (let i = 1; i < coarse.length - 1; i++) {
    const lag = lagAt(i);
    if (lag < lo || lag > hi || Math.abs(i - bestIn) * COARSE_MS <= RIVAL_GAP_MS) continue;
    if (coarse[i]! >= coarse[i - 1]! && coarse[i]! >= coarse[i + 1]!) {
      rival = Math.max(rival, coarse[i]!);
    }
  }
  const centre = lagAt(bestIn);
  const atEdge = centre - COARSE_MS < lo || centre + COARSE_MS > hi;
  const fine = await correlate(audio, ref, from, to, centre - 6, centre + 6, 1, pause);
  let best = 0;
  for (let i = 1; i < fine.length; i++) if (fine[i]! > fine[best]!) best = i;
  let shift = 0;
  if (best > 0 && best < fine.length - 1) {
    const l = fine[best - 1]!;
    const c = fine[best]!;
    const rr = fine[best + 1]!;
    const den = l - 2 * c + rr;
    if (den < 0) shift = Math.max(-0.5, Math.min(0.5, (0.5 * (l - rr)) / den));
  }
  const allLag = lagAt(bestAll);
  const outside =
    (allLag < lo || allLag > hi) && coarse[bestAll]! > 1.05 * coarse[bestIn]! ? allLag : undefined;
  return {
    lag: centre - 6 + best + shift,
    value: fine[best]!,
    rival,
    atEdge,
    ...(outside === undefined ? {} : { outside }),
  };
}

/** How clearly one lag wins: a strong match (0.3 is a fair one between two instruments) with no
 * rival peak above 60 % of it. */
function peakConfidence(p: Peak): number {
  if (p.atEdge || p.outside !== undefined || p.value <= 0) return 0;
  return clamp01(p.value / 0.3) * clamp01((1 - Math.max(0, p.rival) / p.value) / 0.4);
}

async function measureAgainstTrack(
  song: Song,
  songDir: string,
  { clip }: SyncTarget,
  ref: Reference,
  pause: Pause,
): Promise<Measure> {
  const own = await clipEnvelope(song, songDir, clip, pause);
  if (typeof own === 'string') return nothing(own);
  // Against drum notes the clip is read by its note starts, drawn the way the notes are: the
  // energy bump of a ringing note is lopsided and would pull the match by a few ms.
  const audio = ref.kind === 'notes' ? { firstMs: own.firstMs, env: onsetsDrawn(own.env) } : own;
  const from = audio.firstMs;
  const to = audio.firstMs + audio.env.length;
  let overlap = 0;
  for (let k = from; k < to; k++) if (k < ref.mask.length && ref.mask[k]) overlap++;
  if (overlap < MIN_CLIP_MS) {
    return nothing(`it overlaps ${ref.track.name} for under 2 s`);
  }
  if (!audio.env.some((v) => v > 0)) return nothing('no clear notes to measure');
  const max = SYNC_LIMITS.maxLagMs;
  const wide = Math.round(WIDE_FACTOR * max);
  const peak = await search(audio, ref, from, to, -max, max, -wide, wide, pause);
  if (peak.value <= 0) return nothing(`nothing in it matches ${ref.track.name}`);
  if (peak.outside !== undefined) {
    return {
      ...nothing(
        `a better match lies ${ms(peak.outside)}, beyond the ±${max} ms search: ` +
          'move it by hand, then check again',
      ),
      offsetMs: peak.outside,
    };
  }
  if (peak.atEdge) {
    return {
      ...nothing(`its best match lies at the edge of the ±${max} ms search: no clear match`),
      offsetMs: peak.lag,
    };
  }
  const confidence = peakConfidence(peak);
  const drift = await driftFromPiecesAsync(clip, song, async (pieceFrom, pieceTo) => {
    const lo = Math.max(from, Math.ceil(pieceFrom));
    const hi = Math.min(to, Math.floor(pieceTo));
    if (hi - lo < MIN_CLIP_MS / 2) return null;
    const centre = Math.round(peak.lag);
    const reach = SEGMENT_REACH_MS;
    const pp = await search(
      audio,
      ref,
      lo,
      hi,
      centre - reach,
      centre + reach,
      centre - reach,
      centre + reach,
      pause,
    );
    if (pp.atEdge || pp.value < 0.15) return null;
    return { offsetMs: pp.lag, at: (lo + hi) / 2, se: 1 };
  });
  return { offsetMs: peak.lag, confidence, ...drift };
}

/** The picked note starts of an envelope as symmetric bumps of their strength. */
function onsetsDrawn(env: Float32Array): Float32Array {
  const out = new Float32Array(env.length);
  for (const onset of strongOnsets(env)) addOnsetBump(out, onset.at, onset.strength);
  return out;
}

// ---- drift ----------------------------------------------------------------------------------

interface Piece {
  offsetMs: number;
  /** Song ms the piece's reading belongs to. */
  at: number;
  /** Standard error of the piece's reading in ms. */
  se: number;
}

function pieceBounds(clip: AudioClip, song: Song): [number, number][] {
  const startMs = beatsToSeconds(clip.start, song.tempo) * 1000;
  const lengthMs = beatsToSeconds(clip.length, song.tempo) * 1000;
  const count = Math.min(8, Math.max(2, Math.floor(lengthMs / SEGMENT_MS)));
  return Array.from({ length: count }, (_, i): [number, number] => [
    startMs + (i * lengthMs) / count,
    startMs + ((i + 1) * lengthMs) / count,
  ]);
}

/** Two-sided 99 % points of Student's t by degrees of freedom (index 1..6; 3.5 beyond). */
const T99 = [Infinity, 63.66, 9.92, 5.84, 4.6, 4.03, 3.71];

/**
 * The offset's change from the clip's start to its end: a straight line through the readings of
 * its pieces, extended to the clip's length. Sure only with 3 or more pieces (two cannot show
 * their own scatter) and a slope that stands clear of that scatter at 99 %.
 */
function fitDrift(
  clip: AudioClip,
  song: Song,
  pieces: Piece[],
): Pick<Measure, 'driftMs' | 'driftSure'> {
  if (pieces.length < 2) return { driftMs: 0, driftSure: false };
  const lengthMs = beatsToSeconds(clip.length, song.tempo) * 1000;
  const w = pieces.map((p) => 1 / Math.max(0.25, p.se) ** 2);
  const sw = w.reduce((a, b) => a + b, 0);
  const tMean = pieces.reduce((a, p, i) => a + w[i]! * p.at, 0) / sw;
  const oMean = pieces.reduce((a, p, i) => a + w[i]! * p.offsetMs, 0) / sw;
  let sxx = 0;
  let sxy = 0;
  pieces.forEach((p, i) => {
    sxx += w[i]! * (p.at - tMean) ** 2;
    sxy += w[i]! * (p.at - tMean) * (p.offsetMs - oMean);
  });
  if (sxx <= 0) return { driftMs: 0, driftSure: false };
  const slope = sxy / sxx;
  const driftMs = slope * lengthMs;
  const dof = pieces.length - 2;
  if (dof < 1) return { driftMs, driftSure: false };
  // Scatter of the pieces around the line, or their own errors when that is larger.
  let rss = 0;
  pieces.forEach((p, i) => {
    rss += w[i]! * (p.offsetMs - oMean - slope * (p.at - tMean)) ** 2;
  });
  const slopeSe = Math.sqrt(Math.max(1, rss / dof) / sxx);
  return { driftMs, driftSure: Math.abs(slope) > (T99[dof] ?? 3.5) * slopeSe };
}

function driftFromPieces(
  clip: AudioClip,
  song: Song,
  read: (from: number, to: number) => Piece | null,
): Pick<Measure, 'driftMs' | 'driftSure'> {
  const pieces = pieceBounds(clip, song)
    .map(([from, to]) => read(from, to))
    .filter((p): p is Piece => p !== null);
  return fitDrift(clip, song, pieces);
}

async function driftFromPiecesAsync(
  clip: AudioClip,
  song: Song,
  read: (from: number, to: number) => Promise<Piece | null>,
): Promise<Pick<Measure, 'driftMs' | 'driftSure'>> {
  const pieces: Piece[] = [];
  for (const [from, to] of pieceBounds(clip, song)) {
    const piece = await read(from, to);
    if (piece) pieces.push(piece);
  }
  return fitDrift(clip, song, pieces);
}

// ---- words --------------------------------------------------------------------------------

/** Why `sync.fix` leaves a clip where it is, or undefined when it is late or early. */
function holdReason(r: SyncReading, m: Measure, ref: Track | null): string | undefined {
  switch (r.verdict) {
    case 'in-sync':
      return `in sync (${ms(r.offsetMs)}): nothing to move`;
    case 'drifts':
      return (
        `drifts ${Math.abs(r.driftMs)} ms from its start to its end: one move cannot fix both ` +
        'ends (it may be played at another speed, or from another device)'
      );
    case 'unsure': {
      if (m.why) return `cannot tell: ${m.why}`;
      const what = ref
        ? `no clear match with ${ref.name}`
        : "its notes do not follow the song's grid clearly";
      return `cannot tell: ${what} (confidence ${r.confidence.toFixed(2)}), so it stays`;
    }
    default:
      return undefined;
  }
}

function ms(value: number): string {
  return `${Math.abs(value).toFixed(1)} ms ${value >= 0 ? 'late' : 'early'}`;
}

function describe(
  song: Song,
  { track, clip }: SyncTarget,
  r: SyncReading,
  m: Measure,
  ref: Track | null,
): string {
  const first = beatToBar(clip.start, song.timeSig).bar;
  const last = beatToBar(Math.max(clip.start, clipEnd(clip) - 1e-6), song.timeSig).bar;
  const bars = first === last ? `bar ${first}` : `bars ${first}-${last}`;
  const head = `${track.name} / ${clip.name} (${bars}): `;
  const by = m.fold ? `, by ${m.fold}` : '';
  const uncertain = m.driftSure ? '' : ', uncertain';
  const drift =
    r.driftMs === 0 ? '' : `, drift ${r.driftMs > 0 ? '+' : ''}${r.driftMs} ms${uncertain}`;
  const facts = `confidence ${r.confidence.toFixed(2)}${drift}${by}`;
  const tail = ` (${facts})`;
  switch (r.verdict) {
    case 'unsure': {
      if (m.why) return `${head}cannot tell: ${m.why}`;
      const what = ref
        ? `no clear match with ${ref.name}`
        : "its notes do not follow the song's grid clearly";
      return `${head}cannot tell: ${what} (best guess ${ms(r.offsetMs)}, ${facts})`;
    }
    case 'drifts':
      return (
        `${head}drifts ${Math.abs(r.driftMs)} ms from its start to its end ` +
        `(on average ${ms(r.offsetMs)}); one move cannot fix both ends${tail}`
      );
    case 'in-sync':
      return `${head}in sync, ${ms(r.offsetMs)}${tail}`;
    default:
      return `${head}${ms(r.offsetMs)}${tail}`;
  }
}

function header(
  song: Song,
  ref: Track | null,
  skippedRef: boolean,
  count: number,
  lines: string[],
): string {
  const { inSyncMs, minConfidence, driftMs, maxLagMs } = SYNC_LIMITS;
  const sixteenth = Math.round((secondsPerBeat(song.tempo) * 1000) / 8);
  const out: string[] = [];
  if (ref) {
    const what = ref.kind === 'drums' ? 'its drum notes' : 'its audio';
    out.push(`Sync against ${ref.name} (${what}), searched up to ±${maxLagMs} ms either way.`);
    if (ref.kind === 'drums') {
      out.push(
        'A reading against drum notes is rough: chords can read up to 15 ms late. FIX works ' +
          'only against another recording.',
      );
    }
    if (skippedRef) out.push(`${ref.name} is the reference: its own clips are not measured.`);
  } else {
    out.push(
      `Sync against the song's grid at ${song.tempo} bpm. Each clip is read by the step its ` +
        'notes follow best (beats, eighths, eighth triplets or sixteenths): a part off by a ' +
        `whole step reads as in sync, and offsets past half a step (±${sixteenth} ms by ` +
        'sixteenths) cannot be seen.',
      'A reading against the grid is rough: chords can read up to 30 ms late. FIX works only ' +
        'against another recording.',
    );
  }
  out.push(
    `+ = late. In sync below ${inSyncMs} ms; "cannot tell" below confidence ${minConfidence}; ` +
      `drifts when its start and end differ by ${driftMs} ms or more.`,
  );
  if (count === 0) out.push('No recordings to check.');
  return [...out, ...lines].join('\n');
}
