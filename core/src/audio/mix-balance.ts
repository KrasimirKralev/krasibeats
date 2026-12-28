// mix.balance: tracks that do the same job (two rhythm guitars) become equally loud and more alike
// in tone. They are measured from their recordings, before any effect, over the bars in which all of
// them play: that needs no sound engine and works while the song plays. The arithmetic is in
// music/balance.ts.
import { UserError } from '../errors.ts';
import { measureLoudness } from '../export/loudness.ts';
import { clipEnd, findTrack } from '../model/lookup.ts';
import { takePath } from '../model/paths.ts';
import { makeEffect } from '../model/song-factory.ts';
import { beatsPerBar, EPS, secondsPerBeat, secondsToBeats } from '../model/time.ts';
import { SILENT_DB } from '../model/types.ts';
import type { AudioClip, Beats, Effect, Song, Track } from '../model/types.ts';
import {
  BALANCE_EQ,
  balanceFaders,
  balanceText,
  eqLoudness,
  isBalanceEq,
  joinLoudness,
  listed,
  NO_TONE,
  toneMoves,
  toneOf,
} from '../music/balance.ts';
import type { Spectrum, Tone, ToneGains } from '../music/balance.ts';
import { hann, RealFFT } from './dsp/fft.ts';
import { readWavFrames, readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

/** As much music as is measured: enough to know a guitar by, and soon done. */
const MOST_SECONDS = 90;
/**
 * Less than a bar together is no playing together: one part hands over to the next, and the tail of
 * a chord would be compared with a stroke. A riff of one bar that leans back is a little short of
 * its bar, and that is all right.
 */
const LEAN_BEATS = 0.25;
/** The loudness meter hears in blocks of 0.4 s: a shorter piece tells it nothing. */
const MIN_PIECE_SECONDS = 0.4;
/** A clip that goes on in its file this close to where the one before it ended is one with it. */
const GOES_ON_SECONDS = 0.05;
/** So far below its own loudness a track rests: what is left there is hiss, not its tone. */
const REST_DB = 25;
/** Spectra between two reads of the file, which is when everything else has its turn. */
const FRAMES_AT_ONCE = 16;

export interface BalanceRequest {
  song: Song;
  songDir: string;
  trackIds: string[];
  /** Also bring their tone together. */
  tone: boolean;
  ffmpeg: string;
}

export interface BalanceResult {
  tracks: {
    trackId: string;
    /** How loud it plays now, by its recordings, clip gains, balance EQ and fader. */
    lufs: number;
    volume: number;
    /** The gains of its balance EQ, when it has one. */
    eq?: ToneGains;
  }[];
  text: string;
}

export async function balanceTracks(request: BalanceRequest): Promise<BalanceResult> {
  const { song, trackIds, tone } = request;
  const tracks = trackIds.map((id) => findTrack(song, id));
  tracks.forEach((track, i) => refuseTrack(track, tracks.indexOf(track) !== i));
  const names = tracks.map((track) => track.name);
  const shared = sharedStretches(tracks, secondsToBeats(MOST_SECONDS, song.tempo));
  const together = shared.reduce((sum, [start, end]) => sum + end - start, 0);
  if (together === 0) {
    throw new UserError(
      `${listed(names)} never play at the same time: there is nothing to compare`,
    );
  }
  if (together < beatsPerBar(song.timeSig) - LEAN_BEATS) {
    throw new UserError(
      `${listed(names)} play together for less than a bar: too little to compare`,
    );
  }
  const heard: Heard[] = [];
  for (const track of tracks) heard.push(await hearTrack(request, track, shared));

  const before = tracks.map((track) => track.effects.findLast(isBalanceEq));
  const gainsNow = before.map((eq) => (eq?.on ? gainsOf(eq) : NO_TONE));
  const tones = tone ? heard.map((h) => h.tone) : null;
  const gains = tones ? toneMoves(tones) : gainsNow;
  const level = (of: ToneGains[]) =>
    tracks.map((track, i) => heard[i]!.lufs + eqLoudness(heard[i]!.spectra, of[i]!) + track.volume);
  const was = level(gainsNow);
  const now = level(gains);
  const { volumes, atTop } = balanceFaders(
    tracks.map(({ volume }, i) => ({ volume, was: was[i]!, now: now[i]! })),
  );

  const text = balanceText({
    names,
    was,
    tones,
    eq: tone ? setEqs(tracks, before, gains) : 'same',
    fadersMoved: tracks.some((track, i) => track.volume !== volumes[i]),
    atTop: names[atTop] ?? null,
    withEffects: tracks
      .filter((track) => track.effects.some((e) => e.on && !isBalanceEq(e)))
      .map((track) => track.name),
  });
  const result = tracks.map((track, i) => {
    const eq = track.effects.findLast(isBalanceEq);
    const lufs = Math.round((now[i]! + volumes[i]! - track.volume) * 10) / 10;
    track.volume = volumes[i]!;
    return { trackId: track.id, lufs, volume: track.volume, ...(eq ? { eq: gainsOf(eq) } : {}) };
  });
  return { tracks: result, text };
}

function refuseTrack(track: Track, again: boolean): void {
  const { name, kind, volume, clips } = track;
  if (again) throw new UserError(`${name} is listed twice`);
  if (kind === 'drums') {
    throw new UserError(`${name} is a drum track: only tracks with recordings can be balanced`);
  }
  if (clips.length === 0) throw new UserError(`${name} has no recording to measure`);
  // To be as loud as the others it would have to be switched on, which nobody asked for.
  if (volume <= SILENT_DB) {
    throw new UserError(`The fader of ${name} is all the way down: raise it, or leave it out`);
  }
}

const gainsOf = ({ params }: Effect): ToneGains => ({
  lowGain: params.lowGain ?? 0,
  mid1Gain: params.mid1Gain ?? 0,
  mid2Gain: params.mid2Gain ?? 0,
  highGain: params.highGain ?? 0,
});

/** Gives every track its gains: in the EQ of an earlier balance, or in a new one at the end. */
function setEqs(
  tracks: Track[],
  before: (Effect | undefined)[],
  gains: ToneGains[],
): 'new' | 'changed' | 'same' {
  let done: 'new' | 'changed' | 'same' = 'same';
  tracks.forEach((track, i) => {
    const wanted = gains[i]!;
    const used = Object.values(wanted).some((gain) => gain !== 0);
    const eq = before[i];
    if (!eq) {
      if (!used) return;
      track.effects.push(makeEffect('eq', { ...BALANCE_EQ, ...wanted }));
      done = 'new';
      return;
    }
    const same = Object.entries(gainsOf(eq)).every(
      ([name, gain]) => wanted[name as keyof ToneGains] === gain,
    );
    if (same && (eq.on || !used)) return;
    Object.assign(eq.params, wanted);
    eq.on ||= used;
    if (done === 'same') done = 'changed';
  });
  return done;
}

type Span = [start: Beats, end: Beats];

/** Where a track has clips: those that touch are one stretch, a cut between them is not heard. */
function stretchesOf(track: Track): Span[] {
  const out: Span[] = [];
  for (const clip of track.clips.toSorted((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && clip.start <= last[1] + EPS) last[1] = Math.max(last[1], clipEnd(clip));
    else out.push([clip.start, clipEnd(clip)]);
  }
  return out;
}

/** Where both have something, each of them in the order of time. */
function inBoth(some: Span[], more: Span[]): Span[] {
  const out: Span[] = [];
  let [i, k] = [0, 0];
  while (i < some.length && k < more.length) {
    const [a, b] = [some[i]!, more[k]!];
    const [start, end] = [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
    if (end > start) out.push([start, end]);
    if (a[1] < b[1]) i++;
    else k++;
  }
  return out;
}

/** Where every one of the tracks has a clip, from the song start on, `most` beats in all. */
function sharedStretches(tracks: Track[], most: Beats): Span[] {
  const shared = tracks.map(stretchesOf).reduce(inBoth);
  let left = most;
  return shared.flatMap(([start, end]): Span[] => {
    if (left <= 0) return [];
    const length = Math.min(left, end - start);
    left -= length;
    return [[start, start + length]];
  });
}

interface Heard {
  /** With the gains of its clips, without its fader. */
  lufs: number;
  tone: Tone;
  spectra: Spectrum[];
}

async function hearTrack(
  { song, songDir, ffmpeg }: BalanceRequest,
  track: Track,
  shared: Span[],
): Promise<Heard> {
  const pieces: { lufs: number; seconds: number }[] = [];
  /** One for each sample rate. */
  const spectra = new Map<number, Spectrum>();
  for (const { path, info, gain, start, end } of await heardOf(song, songDir, track, shared)) {
    const seconds = end - start;
    if (seconds < MIN_PIECE_SECONDS) continue;
    const { lufs } = await measureLoudness(ffmpeg, path, { start, seconds });
    // Hiss, or a clip that is turned all the way down: the others would come down to it.
    if (Math.min(lufs, lufs + gain) <= SILENT_DB) continue;
    pieces.push({ lufs: lufs + gain, seconds });
    await addSpectrum(spectra, { path, info, start, seconds, gain, lufs });
  }
  const lufs = joinLoudness(pieces);
  const tone = toneOf([...spectra.values()]);
  if (lufs === null || tone === null) {
    throw new UserError(`${track.name} has too little sound to measure where they play together`);
  }
  return { lufs, tone, spectra: [...spectra.values()] };
}

interface Part {
  path: string;
  info: WavInfo;
  gain: number;
  /** Seconds in the file. */
  start: number;
  end: number;
}

/** What of its files a track plays in the shared stretches; a recording cut in two is one part. */
async function heardOf(song: Song, songDir: string, track: Track, shared: Span[]): Promise<Part[]> {
  const perBeat = secondsPerBeat(song.tempo);
  const infos = new Map<string, WavInfo>();
  const parts: Part[] = [];
  let first = 0;
  for (const clip of (track.clips as AudioClip[]).toSorted((a, b) => a.start - b.start)) {
    const take = clip.takes[clip.activeTake] ?? clip.takes[0];
    if (!take) continue;
    const path = takePath(songDir, take.file);
    // The stretches before this clip are before every later one too.
    while (first < shared.length && shared[first]![1] <= clip.start) first++;
    for (let i = first; i < shared.length && shared[i]![0] < clipEnd(clip); i++) {
      const from = Math.max(shared[i]![0], clip.start);
      const to = Math.min(shared[i]![1], clipEnd(clip));
      const info =
        infos.get(path) ??
        (await readWavInfo(path).catch(() => {
          throw new UserError(
            `The recording ${take.file} of clip ${clip.name} is missing or cannot be read. ` +
              `Nothing was changed: bring the file back, or leave ${track.name} out`,
          );
        }));
      infos.set(path, info);
      const fileSecond = (beat: Beats) => take.offset + (beat - clip.start) * perBeat;
      const start = Math.max(0, fileSecond(from));
      const end = Math.min(info.frames / info.sampleRate, fileSecond(to));
      if (end <= start) continue;
      const last = parts.at(-1);
      const goesOn =
        last?.path === path &&
        last.gain === clip.gain &&
        Math.abs(start - last.end) < GOES_ON_SECONDS;
      if (goesOn) last.end = Math.max(last.end, end);
      else parts.push({ path, info, gain: clip.gain, start, end });
    }
  }
  return parts;
}

interface Piece {
  path: string;
  info: WavInfo;
  start: number;
  seconds: number;
  gain: number;
  /** Before the gain. */
  lufs: number;
}

/** Adds the sound of a piece, where it is no rest, to the spectrum of its sample rate. */
async function addSpectrum(spectra: Map<number, Spectrum>, piece: Piece): Promise<void> {
  const { path, info, lufs } = piece;
  const rate = info.sampleRate;
  // About 12 Hz between two lines: fine enough to tell the low end of a guitar from its body.
  const size = 2 ** Math.ceil(Math.log2(rate / 12));
  const { power } =
    spectra.get(rate) ??
    spectra.set(rate, { rate, power: new Float64Array(size / 2 + 1) }).get(rate)!;
  const fft = new RealFFT(size);
  const window = hann(size);
  const lines = new Float32Array(size / 2 + 1);
  const rest = 10 ** ((lufs - REST_DB) / 10);
  const first = Math.round(piece.start * rate);
  const end = Math.min(info.frames, first + Math.round(piece.seconds * rate));
  for (let from = first; from + size <= end; from += size * FRAMES_AT_ONCE) {
    const count = Math.min(size * FRAMES_AT_ONCE, end - from);
    // The engine plays at most two channels, and one of them on both sides.
    const channels = (await readWavFrames(path, info, from, count)).slice(0, 2);
    const sides = 2 / channels.length;
    // A longer spectrum has more power in it for the same sound.
    const scale = (sides * 10 ** (piece.gain / 10)) / (size * rate);
    for (let at = 0; at + size <= count; at += size) {
      let sum = 0;
      for (const channel of channels) for (let i = at; i < at + size; i++) sum += channel[i]! ** 2;
      if ((sides * sum) / size < rest) continue;
      for (const channel of channels) {
        fft.magnitude(channel, at, window, lines);
        for (let k = 0; k < lines.length; k++) power[k]! += scale * lines[k]! ** 2;
      }
    }
  }
}
