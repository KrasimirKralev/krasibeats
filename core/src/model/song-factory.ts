// New songs and the tidy pass every command ends with.
import { defaultParams } from './effects.ts';
import { newId } from './ids.ts';
import { clean, EPS } from './time.ts';
import type { Effect, EffectType, Song, Track, TrackInput, TrackSession } from './types.ts';

export function makeEffect(type: EffectType, params: Record<string, number> = {}): Effect {
  return { id: newId('fx'), type, on: true, params: { ...defaultParams(type), ...params } };
}

export function defaultTrackSession(input: TrackInput): TrackSession {
  return { input, armed: false, monitor: false, mute: false, solo: false };
}

export function defaultInput(kind: Track['kind']): TrackInput {
  return kind === 'drums' ? 'midi' : 'in1';
}

export function makeTrack(kind: Track['kind'], name: string, color: Track['color']): Track {
  return {
    id: newId('trk'),
    name,
    kind,
    color,
    volume: 0,
    pan: 0,
    reverbSend: -60,
    effects: [],
    clips: [],
  };
}

/** GUITAR on IN 1, VOCALS on IN 2, DRUMS on MIDI, a reverb bus and a limited master. */
export function createSong(name: string): Song {
  const guitar = makeTrack('audio', 'GUITAR', 'orange');
  const vocals = makeTrack('audio', 'VOCALS', 'yellow');
  const drums = makeTrack('drums', 'DRUMS', 'green');
  return {
    format: 'krasibeats-song',
    version: 1,
    id: newId('song'),
    name,
    tempo: 120,
    timeSig: [4, 4],
    sampleRate: 48000,
    tracks: [guitar, vocals, drums],
    reverb: { volume: 0, effects: [makeEffect('reverb', { mix: 100 })] },
    master: { volume: 0, effects: [makeEffect('limiter')] },
    markers: [],
    session: {
      loop: { on: false, start: 0, end: 16 },
      click: true,
      countInBars: 1,
      tracks: {
        [guitar.id]: defaultTrackSession('in1'),
        [vocals.id]: defaultTrackSession('in2'),
        [drums.id]: defaultTrackSession('midi'),
      },
    },
  };
}

/**
 * Session entries for exactly the song's tracks: existing ones stay, missing ones come from
 * `hints` (an undo entry's copy) or defaults.
 */
export function reconcileSession(song: Song, hints: Record<string, TrackSession> = {}): void {
  const next: Record<string, TrackSession> = {};
  for (const track of song.tracks) {
    next[track.id] =
      song.session.tracks[track.id] ??
      (hints[track.id] ? { ...hints[track.id]! } : defaultTrackSession(defaultInput(track.kind)));
  }
  song.session.tracks = next;
}

/**
 * Gives `song` all that `other`, an earlier state of it, holds: tracks, clips, effects, tempo and
 * markers. It stays the same song: its id, its name, and its session, as undo leaves that too. A
 * track that comes back gets its input and its mute, but neither armed nor solo.
 */
export function takeContent(song: Song, other: Song): void {
  const { id: _id, name: _name, session, ...content } = structuredClone(other);
  Object.assign(song, content);
  const hints = Object.entries(session.tracks).map(([id, was]) => [
    id,
    { ...defaultTrackSession(was.input), mute: was.mute },
  ]);
  reconcileSession(song, Object.fromEntries(hints) as Record<string, TrackSession>);
}

/** Sorted clips, notes and markers, float noise and -0 removed, session in step with tracks. */
export function tidySong(song: Song): void {
  song.tempo = clean(song.tempo);
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      clip.start = clean(clip.start);
      clip.length = clean(clip.length);
      if (clip.kind === 'audio') {
        clip.gain = clean(clip.gain);
        clip.fadeIn = clean(clip.fadeIn);
        clip.fadeOut = clean(clip.fadeOut);
        for (const take of clip.takes) take.offset = clean(take.offset);
      } else {
        for (const note of clip.notes) {
          note.beat = clean(note.beat);
          // On the line of a cut to a rounding error: before the clip it would not sound.
          if (note.beat < 0 && note.beat > -EPS) note.beat = 0;
        }
        clip.notes.sort((a, b) => a.beat - b.beat || a.drum.localeCompare(b.drum));
      }
    }
    track.clips.sort((a, b) => a.start - b.start);
  }
  for (const marker of song.markers) marker.beat = clean(marker.beat);
  song.markers.sort((a, b) => a.beat - b.beat);
  song.session.loop.start = clean(song.session.loop.start);
  song.session.loop.end = clean(song.session.loop.end);
  reconcileSession(song);
}

export function cloneSong(song: Song): Song {
  return structuredClone(song);
}

/** The undoable part of a song as JSON, for "did anything change" checks. */
export function undoableJson(song: Song): string {
  const { session: _session, ...rest } = song;
  return JSON.stringify(rest);
}
