// Finding things by id, with the plain-words errors the agent and the screen show.
import { UserError } from '../errors.ts';
import type { AudioClip, Clip, DrumClip, Song, Track, TrackGroup } from './types.ts';

export function findTrack(song: Song, trackId: string): Track {
  const track = song.tracks.find((t) => t.id === trackId);
  if (!track) throw new UserError(`No track ${trackId}`);
  return track;
}

export function findGroup(song: Song, groupId: string): TrackGroup {
  const group = song.groups.find((g) => g.id === groupId);
  if (!group) throw new UserError(`No group ${groupId}`);
  return group;
}

export interface ClipRef {
  track: Track;
  clip: Clip;
}

export function findClip(song: Song, clipId: string): ClipRef {
  for (const track of song.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  throw new UserError(`No clip ${clipId}`);
}

export function findAudioClip(song: Song, clipId: string): { track: Track; clip: AudioClip } {
  const ref = findClip(song, clipId);
  if (ref.clip.kind !== 'audio') throw new UserError(`Clip ${clipId} is a drum clip`);
  return { track: ref.track, clip: ref.clip };
}

export function findDrumClip(song: Song, clipId: string): { track: Track; clip: DrumClip } {
  const ref = findClip(song, clipId);
  if (ref.clip.kind !== 'drums') throw new UserError(`Clip ${clipId} is not a drum clip`);
  return { track: ref.track, clip: ref.clip };
}

/** Every clip once, in the order asked; unknown or repeated ids are errors. */
export function findClips(song: Song, clipIds: string[]): ClipRef[] {
  const seen = new Set<string>();
  return clipIds.map((id) => {
    if (seen.has(id)) throw new UserError(`Clip ${id} is listed twice`);
    seen.add(id);
    return findClip(song, id);
  });
}

export function clipEnd(clip: Clip): number {
  return clip.start + clip.length;
}

export function assertKindFits(clip: Clip, track: Track): void {
  if (clip.kind !== track.kind) {
    const what = clip.kind === 'drums' ? 'A drum clip' : 'An audio clip';
    throw new UserError(`${what} cannot go on ${track.kind} track ${track.name}`);
  }
}
