// The edit that puts one track in the place of several; one-track.ts says how they go together.
import { switchesOf } from './groups.ts';
import { newId } from './ids.ts';
import { findTrack } from './lookup.ts';
import { groupOf } from './one-track.ts';
import type { OneTrackPlan, Stretch } from './one-track.ts';
import { beatsToSeconds } from './time.ts';
import { addTrack, freeName, removeTrack } from './track-ops.ts';
import { SILENT_DB } from './types.ts';
import type { AudioClip, Song, Track } from './types.ts';

/** What was recorded of the tracks; the file begins at the second `start` of the song. */
export interface Recorded {
  file: string;
  start: number;
  stretches: Stretch[];
}

/** Every stretch is a clip of its own, and all play the same file. */
const clipsOf = ({ file, start, stretches }: Recorded, name: string, tempo: number): AudioClip[] =>
  stretches.map(({ from, to }) => ({
    id: newId('clip'),
    kind: 'audio',
    name,
    start: from,
    length: to - from,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: newId('take'), file, offset: beatsToSeconds(from, tempo) - start }],
    activeTake: 0,
  }));

/** Where the one track goes: to the first that plays, and in what is left of its group. */
function placeOf(song: Song, { tracks, playing }: OneTrackPlan) {
  const first = playing[0]!;
  const above = song.tracks.slice(0, song.tracks.indexOf(first));
  const left = song.tracks.filter((track) => !tracks.includes(track));
  const { groupId } = first;
  return {
    index: above.filter((track) => left.includes(track)).length,
    ...(groupId !== undefined && left.some((t) => t.groupId === groupId) ? { groupId } : {}),
  };
}

/**
 * Puts one track in the place of those of `plan`, which is one for this very `song`, and returns
 * its id. It is on solo when they were, and has the name and the colour of the group that they were
 * all of. Without a recording it is the first one with the clips of all.
 */
export function makeOneTrack(
  song: Song,
  plan: OneTrackPlan,
  { name, recorded }: { name?: string; recorded?: Recorded } = {},
): string {
  const { tracks, playing } = plan;
  const first = playing[0]!;
  const { color } = groupOf(song, tracks) ?? first;
  const { index, ...inGroup } = placeOf(song, plan);
  // The S of a group that it stays in goes on counting for it.
  const groupSolo = inGroup.groupId !== undefined && song.session.groups[inGroup.groupId]?.solo;
  const solo = switchesOf(song, first).solo && !groupSolo;
  const session = { ...song.session.tracks[first.id]!, mute: false, solo };
  for (const track of tracks) removeTrack(song, track.id);
  const called = name ?? freeName(song, plan.name);

  if (recorded) {
    const id = addTrack(song, { kind: 'audio', name: called, index, ...inGroup });
    Object.assign(findTrack(song, id), {
      color,
      reverbSend: plan.reverbInside ? SILENT_DB : first.reverbSend,
      clips: clipsOf(recorded, called, song.tempo),
    });
    song.session.tracks[id]!.solo = solo;
    return id;
  }
  const { groupId: _was, ...same } = first;
  const clips = playing.flatMap((track) => track.clips);
  const track: Track = { ...same, ...inGroup, name: called, color, clips };
  song.tracks.splice(index, 0, track);
  song.session.tracks[track.id] = session;
  return track.id;
}
