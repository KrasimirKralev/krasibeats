// The parts commands' work on a draft song (contract: docs/api.md): hear a track, write the
// part, put it on its track in one undo step. The bass is rendered audio with its notes beside it.
import { isDeepStrictEqual } from 'node:util';
import type { ListenData } from '../audio/listen-types.ts';
import type { BassNote, BassNotesFile, BassSound } from '../audio/parts-types.ts';
import { readWavInfo } from '../audio/wav.ts';
import type { Core } from '../core.ts';
import { isUserError, UserError } from '../errors.ts';
import { log } from '../log.ts';
import { cutRange, placeClip } from '../model/clip-core.ts';
import { newId } from '../model/ids.ts';
import { clipEnd, findAudioClip, findTrack } from '../model/lookup.ts';
import { takePath } from '../model/paths.ts';
import { addTrack, freeName } from '../model/track-ops.ts';
import { beatsPerBar, beatToBar, EPS } from '../model/time.ts';
import type { AudioClip, Beats, DrumClip, Song, Track } from '../model/types.ts';
import { clean, fitted, notesInClip } from './bass-clip.ts';
import {
  isWrittenBassClip,
  MAX_TUNING_CENTS,
  NOT_WRITTEN,
  readBassNotesFile,
  writeBassFiles,
} from './bass-files.ts';
import { bassLine, readsNotes } from './bass-line.ts';
import type { BassStyle } from './bass-line.ts';
import { drumsFromListen } from './drum-writer.ts';
import type { DrumStyle } from './drum-writer.ts';
import { hear } from './hearing.ts';
import type { Feel, Span } from './listen-time.ts';

export interface PartsContext {
  song: Song;
  songDir: string;
  core: Core;
}

/** Fingers and a pick on the same string: picked by ear over either alone. */
const DEFAULT_BASS_SOUND: BassSound = 'both';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (midi: number) => `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

/** "bars 1-16" / "bar 3": the bars a span touches. */
export function barsWord(start: Beats, end: Beats, timeSig: [number, number]): string {
  const a = beatToBar(start, timeSig).bar;
  // A thousandth of a beat back: beatToBar rounds a hair under a bar line up to that bar.
  const b = Math.max(a, beatToBar(Math.max(start, end - 1e-3), timeSig).bar);
  return a === b ? `bar ${a}` : `bars ${a}-${b}`;
}

function sourceTrack(song: Song, trackId: string): Track {
  const track = findTrack(song, trackId);
  if (track.kind !== 'audio') throw new UserError(`Track ${track.name} is not an audio track`);
  if (!track.clips.some((c) => c.kind === 'audio')) {
    throw new UserError(`Track ${track.name} has no recording to follow`);
  }
  return track;
}

/**
 * A part command holds the core's queue while it hears, so stop and record wait behind it: the
 * hearing gets 20 s at most, its wait in line included. Reading every note is twice the work, and
 * a guitar of ten minutes must not be refused for it.
 */
const QUEUED_HEARING_MS = 20_000;

interface Stretch {
  start?: Beats;
  end?: Beats;
}

async function listenTo(ctx: PartsContext, source: Track, args: Stretch, riff = false) {
  const { start, end } = args;
  if (start !== undefined && end !== undefined && end <= start + EPS) {
    throw new UserError('end must be after start');
  }
  let data: ListenData;
  try {
    ({ data } = await hear({
      song: ctx.song,
      songDir: ctx.songDir,
      trackId: source.id,
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
      ...(riff ? { riff } : {}),
      timeoutMs: riff ? 2 * QUEUED_HEARING_MS : QUEUED_HEARING_MS,
    }));
  } catch (error) {
    if (isUserError(error)) throw error;
    log.error(`Could not listen to ${source.name}`, error);
    throw new UserError(`Could not listen to ${source.name}`);
  }
  if (!(data.end > data.start + EPS)) {
    throw new UserError(`Track ${source.name} has no recording in that stretch`);
  }
  return data;
}

/** The clips of `track` inside the span, or a 400 naming their bars when `replace` is not set. */
export function clearSpan(
  song: Song,
  track: Track,
  span: Span,
  replace: boolean | undefined,
): void {
  const inside = track.clips.filter(
    (c) => c.start < span.end - EPS && clipEnd(c) > span.start + EPS,
  );
  if (inside.length === 0) return;
  if (!replace) {
    const words = inside.map((c) =>
      barsWord(Math.max(c.start, span.start), Math.min(clipEnd(c), span.end), song.timeSig),
    );
    throw new UserError(
      `${track.name} already has clips in ${[...new Set(words)].join(', ')}. ` +
        'Pass replace: true to write over them',
    );
  }
  cutRange(track, span.start, span.end, song.tempo);
}

function restWords(rests: Span[], span: Span, timeSig: [number, number]): string {
  const perBar = beatsPerBar(timeSig);
  const inside = rests.filter(
    (r) => r.end - r.start >= perBar - EPS && r.start > span.start + EPS && r.end < span.end - EPS,
  );
  if (inside.length === 0) return '';
  const words = inside.slice(0, 3).map((r) => barsWord(r.start, r.end, timeSig));
  const more = inside.length > 3 ? ` and ${inside.length - 3} more` : '';
  return `, rests in ${words.join(', ')}${more}`;
}

function freeWords(data: ListenData, regions: { start: Beats; end: Beats; mode: string }[]) {
  const words = regions
    .filter((r) => r.mode === 'own' || r.mode === 'sparse')
    .map(
      (r) =>
        `${r.mode === 'own' ? "the player's own beats" : 'only the accents'} in ` +
        barsWord(r.start, r.end, data.timeSig),
    );
  return words.length ? `, ${words.join(', ')}` : '';
}

/** Where a part on a new track went: the window shows the summary as its note. */
export const onNewTrack = (newTrack: boolean | undefined, target: Track) =>
  newTrack ? `, on a new track ${target.name}` : '';

/** newTrack writes beside everything already there, so a target or a replace makes no sense. */
export function checkNewTrack(args: {
  newTrack?: boolean;
  targetTrackId?: string;
  replace?: boolean;
}) {
  if (!args.newTrack) return;
  if (args.targetTrackId !== undefined) {
    throw new UserError('Give newTrack or targetTrackId, not both');
  }
  if (args.replace) throw new UserError('A new track has nothing to replace: leave replace out');
}

/** The n of `base n` (any case; `base` alone is 1), or undefined for any other name. */
function numberInSeries(base: string, name: string): number | undefined {
  const upper = name.trim().toUpperCase();
  if (upper === base) return 1;
  return upper.startsWith(`${base} `) && /^\d+$/.test(upper.slice(base.length + 1))
    ? Number(upper.slice(base.length + 1))
    : undefined;
}

/**
 * Where a new `kind` track called `name` goes among the tracks named `base` or `base n`: below
 * the last one with a lower number, else above the first with a higher one. So they read DRUMS,
 * DRUMS 2, DRUMS 3, also when a deleted DRUMS 2 is made again. -1 when none is left (all renamed).
 */
function placeInSeries(song: Song, kind: Track['kind'], base: string, name: string): number {
  const own = numberInSeries(base, name) ?? 1;
  const numbers = song.tracks.map((t) =>
    t.kind === kind ? numberInSeries(base, t.name) : undefined,
  );
  const lower = numbers.findLastIndex((n) => n !== undefined && n < own);
  return lower >= 0 ? lower + 1 : numbers.findIndex((n) => n !== undefined);
}

// ---- drums -------------------------------------------------------------------------------

export interface DrumsFromTrackArgs {
  sourceTrackId: string;
  start?: Beats;
  end?: Beats;
  targetTrackId?: string;
  style?: DrumStyle;
  intensity?: number;
  fills?: boolean;
  /** player: the drums sit on the playing, not on the song's grid (default grid). */
  feel?: Feel;
  replace?: boolean;
  newTrack?: boolean;
}

/**
 * The first drum track (made when there is none), or with `newTrack` a new one in its place among
 * DRUMS / DRUMS n, else below the first drum track.
 */
export function drumTarget(
  song: Song,
  targetTrackId: string | undefined,
  newTrack?: boolean,
): Track {
  if (newTrack) {
    const name = freeName(song, 'DRUMS');
    const place = placeInSeries(song, 'drums', 'DRUMS', name);
    const first = song.tracks.findIndex((t) => t.kind === 'drums');
    const index = place >= 0 ? place : first >= 0 ? first + 1 : song.tracks.length;
    return findTrack(song, addTrack(song, { kind: 'drums', name, index }));
  }
  if (targetTrackId !== undefined) {
    const track = findTrack(song, targetTrackId);
    if (track.kind !== 'drums') throw new UserError(`Track ${track.name} is not a drum track`);
    return track;
  }
  const first = song.tracks.find((t) => t.kind === 'drums');
  return first ?? findTrack(song, addTrack(song, { kind: 'drums' }));
}

export async function drumsFromTrack(ctx: PartsContext, args: DrumsFromTrackArgs) {
  ctx.core.refuseWhileRecording();
  checkNewTrack(args);
  const { song } = ctx;
  const source = sourceTrack(song, args.sourceTrackId);
  const data = await listenTo(ctx, source, args);
  const style = args.style ?? 'follow';
  const part = drumsFromListen(data, {
    style,
    intensity: args.intensity ?? 2,
    fills: args.fills ?? true,
    feel: args.feel,
  });
  const span = { start: data.start, end: data.end };
  if (part.hits.length === 0) {
    throw new UserError(
      `Nothing to play to: ${source.name} has no clear notes in ${barsWord(span.start, span.end, song.timeSig)}`,
    );
  }
  const target = drumTarget(song, args.targetTrackId, args.newTrack);
  clearSpan(song, target, span, args.replace);
  const clip: DrumClip = {
    id: newId('clip'),
    kind: 'drums',
    name: target.name,
    start: span.start,
    length: span.end - span.start,
    notes: part.hits.map((h) => ({
      id: newId('note'),
      beat: h.beat - span.start,
      drum: h.drum,
      velocity: h.velocity,
    })),
  };
  placeClip(target, clip, song.tempo);
  // A fill sits in the bar before the change: name the bar it leads into.
  const into = part.fills.slice(0, 3).map((f) => `bar ${beatToBar(f, song.timeSig).bar + 1}`);
  const fills = into.length
    ? `, ${into.length === 1 ? 'a fill' : `${part.fills.length} fills`} before ${into.join(', ')}`
    : '';
  const summary =
    `Drums for ${barsWord(span.start, span.end, song.timeSig)} after ${source.name} ` +
    `(${args.feel === 'player' ? `${style}, on the playing` : style}): ` +
    `${part.hits.length} hits${restWords(part.rests, span, song.timeSig)}${fills}` +
    `${freeWords(data, part.regions)}${onNewTrack(args.newTrack, target)}.`;
  return { trackId: target.id, clipId: clip.id, notes: part.hits.length, summary };
}

// ---- bass --------------------------------------------------------------------------------

export interface BassFromTrackArgs {
  sourceTrackId: string;
  start?: Beats;
  end?: Beats;
  targetTrackId?: string;
  style?: BassStyle;
  sound?: BassSound;
  /** Semitones from the recording to the bass (default -12, a high phrase lower still). */
  transpose?: number;
  /** player (default): the bass plays where the guitar plays. grid: on the song's beats. */
  feel?: Feel;
  replace?: boolean;
  newTrack?: boolean;
}

/**
 * The audio track named BASS (any case), else a new one right under `after`. With `newTrack`
 * always a new one (BASS, BASS 2, …), in its place among BASS / BASS n or else under `after`.
 */
function bassTarget(
  song: Song,
  targetTrackId: string | undefined,
  after?: Track,
  newTrack?: boolean,
): Track {
  if (newTrack) {
    const name = freeName(song, 'BASS');
    const place = placeInSeries(song, 'audio', 'BASS', name);
    const index = place >= 0 ? place : after ? song.tracks.indexOf(after) + 1 : song.tracks.length;
    return findTrack(song, addTrack(song, { kind: 'audio', name, index }));
  }
  if (targetTrackId !== undefined) {
    const track = findTrack(song, targetTrackId);
    if (track.kind !== 'audio') throw new UserError(`Track ${track.name} is not an audio track`);
    return track;
  }
  const named = song.tracks.find(
    (t) => t.kind === 'audio' && t.name.trim().toUpperCase() === 'BASS',
  );
  if (named) return named;
  const index = after ? song.tracks.indexOf(after) + 1 : song.tracks.length;
  return findTrack(song, addTrack(song, { kind: 'audio', name: 'BASS', index }));
}

function makeAudioClip(start: Beats, length: Beats, file: string): AudioClip {
  return {
    id: newId('clip'),
    kind: 'audio',
    name: 'BASS',
    start,
    length,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: newId('take'), file, offset: 0 }],
    activeTake: 0,
  };
}

/** The hearing gives its span to a thousandth of a beat, and a clip may end between two. */
const SAME_PLACE = 1e-3;

/** The written bass clip that lies over exactly this span: a new line becomes another take of it. */
async function writtenOver(songDir: string, track: Track, span: Span) {
  for (const c of track.clips) {
    if (c.kind !== 'audio' || Math.abs(c.start - span.start) > SAME_PLACE) continue;
    if (Math.abs(clipEnd(c) - span.end) > SAME_PLACE) continue;
    if (await isWrittenBassClip(songDir, c)) return c;
  }
  return undefined;
}

/** Whether the take that plays was made this way and has just these notes. */
async function playsAlready(songDir: string, clip: AudioClip, made: Partial<BassNotesFile>) {
  const { file, offset } = clip.takes[clip.activeTake]!;
  if (offset !== 0) return false;
  // Its sound is gone, the notes are not: made again, it plays again.
  if (!(await readWavInfo(takePath(songDir, file)).catch(() => null))) return false;
  // A damaged notes file is no reason to refuse a new take.
  const old: Partial<BassNotesFile> = await readBassNotesFile(songDir, clip).catch(() => ({}));
  return Object.entries(made).every(([key, value]) =>
    isDeepStrictEqual(old[key as keyof BassNotesFile], value),
  );
}

function addTake(clip: AudioClip, file: string): void {
  clip.takes.push({ id: newId('take'), file, offset: 0 });
  clip.activeTake = clip.takes.length - 1;
}

export async function bassFromTrack(ctx: PartsContext, args: BassFromTrackArgs) {
  ctx.core.refuseWhileRecording();
  checkNewTrack(args);
  const { song, songDir, core } = ctx;
  const source = sourceTrack(song, args.sourceTrackId);
  const style = args.style ?? 'bassist';
  const sound = args.sound ?? DEFAULT_BASS_SOUND;
  const { transpose } = args;
  const feel = args.feel ?? 'player';
  const data = await listenTo(ctx, source, args, readsNotes(style));
  const line = bassLine(data, { style, transpose, feel });
  const span = { start: data.start, end: data.end };
  const where = barsWord(span.start, span.end, song.timeSig);
  if (line.notes.length === 0) {
    throw new UserError(`Nothing to play to: ${source.name} has no clear notes in ${where}`);
  }
  const target = bassTarget(song, args.targetTrackId, source, args.newTrack);
  if (target.id === source.id) {
    throw new UserError('The bass cannot go on the track it listens to');
  }
  const again = await writtenOver(songDir, target, span);
  if (!again) clearSpan(song, target, span, args.replace);
  const made = {
    notes: line.notes.map((n) => ({ ...n, beat: clean(n.beat - span.start) })),
    tempo: song.tempo,
    sound,
    source: {
      ...{ trackId: source.id, style, feel },
      // Only when it was asked for: read again without it, a high phrase may go lower still.
      ...(transpose === undefined ? {} : { transpose }),
    },
    // In tune with the guitar, not with A = 440: real recordings sit 3 to 33 cents off it.
    tuningCents: tuningOf(data.tuningCents),
  };
  const { notes, tuningCents } = made;
  if (again && (await playsAlready(songDir, again, made))) {
    return {
      ...{ trackId: target.id, clipId: again.id, file: again.takes[again.activeTake]!.file },
      ...{ notes: notes.length, summary: nothingNew(source) },
    };
  }
  const { file, rmsDb } = await writeBassFiles({
    ...{ songDir, now: new Date(core.now()), sampleRate: song.sampleRate, ...made },
    lengthBeats: again?.length ?? span.end - span.start,
  });
  let clipId: string;
  let level = '';
  if (again) {
    // The player's clip gain stays: the new take plays at it.
    addTake(again, file);
    clipId = again.id;
  } else {
    const clip = makeAudioClip(span.start, span.end - span.start, file);
    const { gain, follows } = gainToFollow(data, source, rmsDb);
    clip.gain = gain;
    placeClip(target, clip, song.tempo);
    clipId = clip.id;
    // Any audio track can be followed, and a clamped gain does not sit at its level.
    if (follows) {
      level = `, at the level of ${source.name}${gain <= -3 ? ` (clip gain ${gain} dB)` : ''}`;
    }
  }
  const lows = notes.map((n) => n.midi);
  const range = `${noteName(Math.min(...lows))} to ${noteName(Math.max(...lows))}`;
  const tuning = Math.round(tuningCents);
  const tuned =
    Math.abs(tuning) >= 10
      ? `; the bass is tuned ${Math.abs(tuning)} cents ${tuning < 0 ? 'flat' : 'sharp'}, like the guitar`
      : '';
  const folded = line.folded
    ? `, ${line.folded} of them in another octave than asked for (a bass has A0 to G4)`
    : '';
  const summary =
    `Bass for ${where} after ${source.name} (${style}, ${sound}): ${notes.length} notes ` +
    `${range}${folded}${again ? ', as a new take' : ''}` +
    `${restWords(line.rests, span, song.timeSig)}` +
    `${freeWords(data, line.regions)}${onNewTrack(args.newTrack, target)}${level}${tuned}.`;
  return { trackId: target.id, clipId, file, notes: notes.length, summary };
}

/** What the window shows as it is: no take was added, so there is nothing to undo. */
const nothingNew = (source: Track) => `Nothing new in ${source.name}: the bass stays as it is.`;

/** The hearing's tuning, to a tenth of a cent, within half a semitone. */
const tuningOf = (cents: number) =>
  Number.isFinite(cents)
    ? Math.round(Math.max(-MAX_TUNING_CENTS, Math.min(MAX_TUNING_CENTS, cents)) * 10) / 10 || 0
    : 0;

/** A written bass with no guitar to follow (bass.write on an empty track). */
const FREE_BASS_GAIN = -9;
/** A bass at the guitar's own level sits under it: this much over it was picked by ear. */
const OVER_GUITAR = 1;
/** The files peak at -4 dBFS: up to this much gain clips nothing. */
const MOST_GAIN = 4;

/**
 * The clip gain that puts the bass where the guitar it follows sits in the mix: the loud end of
 * the played bars (80th percentile of their level) plus that track's fader, against the RMS of
 * the bass's own notes. `follows` is false when the gain was held to its limits (-30 to 4 dB) or
 * there was nothing to follow.
 */
function gainToFollow(
  data: ListenData,
  source: Track,
  rmsDb: number,
): { gain: number; follows: boolean } {
  const levels = data.bars
    .filter((b) => b.level !== 'silent' && Number.isFinite(b.levelDb))
    .filter((b) => b.start >= data.start - EPS && b.start < data.end - EPS)
    .map((b) => b.levelDb)
    .sort((a, b) => a - b);
  if (!levels.length || !Number.isFinite(rmsDb)) return { gain: FREE_BASS_GAIN, follows: false };
  const loud = levels[Math.min(levels.length - 1, Math.ceil(levels.length * 0.8) - 1)]!;
  const gain = loud + source.volume + OVER_GUITAR - rmsDb;
  return {
    gain: Math.round(Math.max(-30, Math.min(MOST_GAIN, gain)) * 10) / 10 || 0,
    follows: gain <= MOST_GAIN && gain >= -30,
  };
}

/** The written bass clips of a track, nearest to `at` first. */
async function writtenNear(songDir: string, track: Track, at: Beats): Promise<AudioClip[]> {
  const written: { distance: number; clip: AudioClip }[] = [];
  for (const c of track.clips) {
    if (c.kind === 'audio' && (await isWrittenBassClip(songDir, c))) {
      written.push({ distance: Math.abs(c.start - at), clip: c });
    }
  }
  return written.sort((a, b) => a.distance - b.distance).map((w) => w.clip);
}

/**
 * The tuning a new written clip plays at: that of the nearest written bass on its track (`written`,
 * nearest first: the same guitar in the same song), or A = 440 when there is none.
 */
async function trackTuning(written: AudioClip[], songDir: string): Promise<number> {
  for (const clip of written) {
    try {
      return (await readBassNotesFile(songDir, clip)).tuningCents ?? 0;
    } catch {
      // A damaged notes file says nothing about the tuning: try the next clip.
    }
  }
  return 0;
}

/**
 * The notes of a written bass clip as the player hears it now: in the song's beats from the clip's
 * start (a trimmed start or a changed tempo moves them), only those that start inside the clip.
 */
export async function bassNotes(ctx: PartsContext, clipId: string) {
  const { song, songDir } = ctx;
  const { clip } = findClip(song, clipId);
  const file = await readBassNotesFile(songDir, clip);
  return {
    notes: notesInClip(file, clip, song.tempo),
    sound: file.sound,
    tempo: file.tempo,
    ...(file.source ? { source: file.source } : {}),
  };
}

function findClip(song: Song, clipId: string): { track: Track; clip: AudioClip } {
  let found: { track: Track; clip: AudioClip };
  try {
    found = findAudioClip(song, clipId);
  } catch (error) {
    if ((error as Error).message.includes('is a drum clip')) throw new UserError(NOT_WRITTEN);
    throw error;
  }
  return found;
}

export interface BassWriteArgs {
  /** The take these notes were made from. */
  takeId?: string;
  notes: BassNote[];
  start?: Beats;
  trackId?: string;
  clipId?: string;
  sound?: BassSound;
}

/** The hearing's own limit: a written bass is never longer than what it can hear. */
const MAX_BASS_SECONDS = 30 * 60;

function refuseTooLong(lengthBeats: Beats, tempo: number): void {
  if ((lengthBeats * 60) / tempo > MAX_BASS_SECONDS) {
    throw new UserError('That bass would be longer than 30 minutes: write it in parts');
  }
}

export async function bassWrite(ctx: PartsContext, args: BassWriteArgs) {
  ctx.core.refuseWhileRecording();
  const { song, songDir, core } = ctx;
  const notes = [...args.notes].sort((a, b) => a.beat - b.beat);
  if (args.clipId !== undefined) {
    const { track, clip } = findClip(song, args.clipId);
    if (args.takeId !== undefined && clip.takes[clip.activeTake]!.id !== args.takeId) {
      throw new UserError('This bass plays another take by now: look at its notes again');
    }
    const old = await readBassNotesFile(songDir, clip);
    if (args.start !== undefined && Math.abs(args.start - clip.start) > EPS) {
      throw new UserError(
        `With clipId the new take plays from the clip's start (beat ${clip.start}); leave start out`,
      );
    }
    const late = notes.find((n) => n.beat >= clip.length - EPS);
    if (late) {
      throw new UserError(
        `A note at beat ${late.beat} starts after the clip's end (${clip.length} beats)`,
      );
    }
    refuseTooLong(clip.length, song.tempo);
    const kept = fitted(notes, clip.length);
    const { file } = await writeBassFiles({
      songDir,
      now: new Date(core.now()),
      notes: kept,
      tempo: song.tempo,
      sampleRate: song.sampleRate,
      sound: args.sound ?? old.sound,
      lengthBeats: clip.length,
      ...(old.source ? { source: old.source } : {}),
      tuningCents: old.tuningCents ?? 0,
    });
    addTake(clip, file);
    return { trackId: track.id, clipId: clip.id, file, notes: kept.length };
  }
  if (args.start === undefined) throw new UserError('Give start (or the clipId of a written bass)');
  const target = bassTarget(song, args.trackId);
  const perBar = beatsPerBar(song.timeSig);
  const last = Math.max(...notes.map((n) => n.beat + n.length));
  // Whole bars from the start, so the clip ends on a bar line when it starts on one.
  const length = Math.max(perBar, Math.ceil((last - EPS) / perBar) * perBar);
  refuseTooLong(length, song.tempo);
  const span = { start: args.start, end: args.start + length };
  const inside = target.clips.filter(
    (c) => c.start < span.end - EPS && clipEnd(c) > span.start + EPS,
  );
  if (inside.length) {
    throw new UserError(
      `${target.name} already has clips in ${barsWord(span.start, span.end, song.timeSig)}: ` +
        'pass the clipId of a written bass to rewrite it as a new take',
    );
  }
  const kept = fitted(notes, length);
  const written = await writtenNear(songDir, target, span.start);
  const { file } = await writeBassFiles({
    songDir,
    now: new Date(core.now()),
    notes: kept,
    tempo: song.tempo,
    sampleRate: song.sampleRate,
    sound: args.sound ?? DEFAULT_BASS_SOUND,
    lengthBeats: length,
    tuningCents: await trackTuning(written, songDir),
  });
  const clip = makeAudioClip(span.start, length, file);
  // Beside a written bass, as loud as it; alone there is no guitar to follow.
  clip.gain = written[0]?.gain ?? FREE_BASS_GAIN;
  placeClip(target, clip, song.tempo);
  return { trackId: target.id, clipId: clip.id, file, notes: kept.length };
}
