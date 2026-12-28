// Track commands; arm/monitor/mute/solo/input live in the session (saved, never undone).
import { UserError } from '../errors.ts';
import { copyClip } from './clip-core.ts';
import { newId } from './ids.ts';
import { defaultInput, defaultTrackSession, makeTrack } from './song-factory.ts';
import { findTrack } from './lookup.ts';
import { secondsPerBeat } from './time.ts';
import { TRACK_COLORS } from './types.ts';
import type { Song, Track, TrackColor, TrackInput } from './types.ts';

export function checkInput(kind: Track['kind'], input: TrackInput): TrackInput {
  // The engine records in12 as IN 1 alone (mono), so v1 does not offer it; old songs keep it.
  if (kind === 'audio' && input === 'in12') {
    throw new UserError('The stereo input IN 1+2 is not available yet. Choose in1 or in2');
  }
  const ok = kind === 'drums' ? ['midi', 'none'] : ['in1', 'in2', 'none'];
  if (!ok.includes(input)) {
    throw new UserError(`A ${kind} track takes input ${ok.join(', ')}, not ${input}`);
  }
  return input;
}

/** `base`, or `base 2`, `base 3`, … : the first name no track has (any case). */
export function freeName(song: Song, base: string): string {
  const taken = new Set(song.tracks.map((t) => t.name.toUpperCase()));
  const upper = base.toUpperCase();
  if (!taken.has(upper)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${upper} ${n}`)) return `${base} ${n}`;
}

/** The next free number of a name: GUITAR → GUITAR 2, GUITAR 2 → GUITAR 3 (a year is no number). */
function nextName(song: Song, name: string): string {
  const [, base = name, own = '1'] = /^(.*\S)\s+(\d{1,2})$/.exec(name) ?? [];
  const taken = new Set(song.tracks.map((t) => t.name.toUpperCase()));
  for (let n = Number(own) + 1; ; n++) {
    if (!taken.has(`${base} ${n}`.toUpperCase())) return `${base} ${n}`;
  }
}

function freeColor(song: Song): TrackColor {
  const used = song.tracks.map((t) => t.color);
  return TRACK_COLORS.find((c) => !used.includes(c)) ?? TRACK_COLORS[song.tracks.length % 5]!;
}

export interface AddTrackArgs {
  kind: Track['kind'];
  name?: string;
  input?: TrackInput;
  index?: number;
}

export function addTrack(song: Song, args: AddTrackArgs): string {
  const input = checkInput(args.kind, args.input ?? defaultInput(args.kind));
  const name = args.name ?? freeName(song, args.kind === 'drums' ? 'DRUMS' : 'AUDIO');
  const track = makeTrack(args.kind, name, freeColor(song));
  const index = Math.min(song.tracks.length, Math.max(0, args.index ?? song.tracks.length));
  song.tracks.splice(index, 0, track);
  song.session.tracks[track.id] = defaultTrackSession(input);
  return track.id;
}

/** An empty track right below `source` with its sound and its input, neither armed nor muted. */
export function trackLike(
  song: Song,
  source: Track,
  name: string = nextName(song, source.name),
): Track {
  const { volume, pan, reverbSend } = source;
  const track: Track = {
    ...makeTrack(source.kind, name, source.color),
    ...{ volume, pan, reverbSend },
    effects: source.effects.map((fx) => ({ ...structuredClone(fx), id: newId('fx') })),
  };
  song.tracks.splice(song.tracks.indexOf(source) + 1, 0, track);
  const input = song.session.tracks[source.id]?.input ?? defaultInput(source.kind);
  song.session.tracks[track.id] = defaultTrackSession(input);
  return track;
}

export function duplicateTrack(song: Song, trackId: string, withClips = true): string {
  const source = findTrack(song, trackId);
  const copy = trackLike(song, source);
  if (withClips) copy.clips = source.clips.map(copyClip);
  return copy.id;
}

/**
 * An empty track for playing the part of `trackId` a second time: the two panned apart, the new
 * one armed instead of the first.
 */
export function doubleTrack(song: Song, trackId: string): string {
  const source = findTrack(song, trackId);
  if (source.kind !== 'audio') {
    throw new UserError(`${source.name} is a drum track: only an audio track can be doubled`);
  }
  const double = trackLike(song, source);
  if (Math.abs(source.pan) < 0.05) source.pan = -0.7;
  double.pan = -source.pan;
  setTrackFlag(song, source.id, 'armed', false);
  setTrackFlag(song, double.id, 'armed', true);
  return double.id;
}

export function removeTrack(song: Song, trackId: string): void {
  const track = findTrack(song, trackId);
  song.tracks = song.tracks.filter((t) => t !== track);
  delete song.session.tracks[trackId];
}

export function renameTrack(song: Song, trackId: string, name: string): void {
  findTrack(song, trackId).name = name;
}

export function moveTrack(song: Song, trackId: string, toIndex: number): void {
  const track = findTrack(song, trackId);
  song.tracks = song.tracks.filter((t) => t !== track);
  song.tracks.splice(Math.min(song.tracks.length, Math.max(0, toIndex)), 0, track);
}

export function setTrackColor(song: Song, trackId: string, color: TrackColor): void {
  findTrack(song, trackId).color = color;
}

export function setTrackVolume(song: Song, trackId: string, db: number): void {
  findTrack(song, trackId).volume = db;
}

export function setTrackPan(song: Song, trackId: string, pan: number): void {
  findTrack(song, trackId).pan = pan;
}

export function setTrackSend(song: Song, trackId: string, db: number): void {
  findTrack(song, trackId).reverbSend = db;
}

export function setTrackInput(song: Song, trackId: string, input: TrackInput): void {
  const track = findTrack(song, trackId);
  const entry = song.session.tracks[trackId] ?? defaultTrackSession(defaultInput(track.kind));
  entry.input = checkInput(track.kind, input);
  song.session.tracks[trackId] = entry;
}

export type TrackFlag = 'armed' | 'monitor' | 'mute' | 'solo';

export function setTrackFlag(song: Song, trackId: string, flag: TrackFlag, on: boolean): void {
  const track = findTrack(song, trackId);
  const entry = song.session.tracks[trackId] ?? defaultTrackSession(defaultInput(track.kind));
  entry[flag] = on;
  song.session.tracks[trackId] = entry;
}

export function renameSong(song: Song, name: string): void {
  song.name = name;
}

/** Recorded audio keeps its place in seconds; drums, markers and the loop stay in beats. */
export function setTempo(song: Song, bpm: number): void {
  const ratio = bpm / song.tempo;
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      if (clip.kind !== 'audio') continue;
      clip.start *= ratio;
      clip.length *= ratio;
      const total = clip.length * secondsPerBeat(bpm);
      clip.fadeIn = Math.min(clip.fadeIn, total);
      clip.fadeOut = Math.min(clip.fadeOut, total - clip.fadeIn);
    }
  }
  song.tempo = bpm;
}

export function setTimeSig(song: Song, num: number, den: number): void {
  song.timeSig = [num, den];
}
