// Edits of groups. Every command ends in `tidySong`, which puts the tracks of a group together.
import { UserError } from '../errors.ts';
import { groupFaders, tracksOf } from './groups.ts';
import { newId } from './ids.ts';
import { findGroup, findTrack } from './lookup.ts';
import { defaultGroupSession } from './song-factory.ts';
import type { GroupSession, Song, Track, TrackColor } from './types.ts';

/**
 * Nothing begins or stops to sound because a track leaves its group: what the group's M and S said
 * stays on the track.
 */
export function leaveGroup(song: Song, track: Track): void {
  const group = track.groupId === undefined ? undefined : song.session.groups[track.groupId];
  const own = song.session.tracks[track.id];
  if (group?.mute && own) own.mute = true;
  if (group?.solo && own) own.solo = true;
  delete track.groupId;
}

function joinGroup(song: Song, track: Track, groupId: string): void {
  if (track.groupId === groupId) return;
  leaveGroup(song, track);
  track.groupId = groupId;
}

/** The group that a track between `above` and `below` cannot but belong to. */
function groupAround(song: Song, index: number): string | undefined {
  const above = song.tracks[index - 1]?.groupId;
  return above !== undefined && above === song.tracks[index]?.groupId ? above : undefined;
}

/** The group of a new track at `index`: that of the two it comes between. */
export function groupAt(song: Song, index: number | undefined): { groupId?: string } {
  const groupId = index === undefined ? undefined : groupAround(song, index);
  return groupId === undefined ? {} : { groupId };
}

/** The words that all names begin with, as the first one writes them. */
function commonWords(names: readonly string[]): string {
  const [first = [], ...others] = names.map((name) => name.trim().split(/\s+/));
  const same = first.findIndex((word, i) =>
    others.some((words) => words[i]?.toUpperCase() !== word.toUpperCase()),
  );
  return first.slice(0, same < 0 ? first.length : same).join(' ');
}

/** GUITAR for GUITAR and GUITAR 2; GROUP, GROUP 2 for names that have nothing in common. */
function groupName(song: Song, tracks: readonly Track[]): string {
  const base = commonWords(tracks.map((track) => track.name)) || 'GROUP';
  const taken = new Set(song.groups.map((group) => group.name.toUpperCase()));
  if (!taken.has(base.toUpperCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toUpperCase())) return `${base} ${n}`;
}

const chosen = (song: Song, trackIds: readonly string[]): Track[] => {
  const wanted = new Set(trackIds.map((id) => findTrack(song, id)));
  return song.tracks.filter((track) => wanted.has(track));
};

export function createGroup(song: Song, trackIds: readonly string[], name?: string): string {
  const tracks = chosen(song, trackIds);
  const group = {
    id: newId('grp'),
    name: name ?? groupName(song, tracks),
    color: tracks[0]!.color,
  };
  song.groups.push(group);
  song.session.groups[group.id] = defaultGroupSession();
  for (const track of tracks) joinGroup(song, track, group.id);
  return group.id;
}

/** The group stays where it is: who is new to it goes to its end. */
function setMembers(song: Song, groupId: string, trackIds: readonly string[]): void {
  const wanted = chosen(song, trackIds);
  const was = tracksOf(song, groupId);
  const end = was.findLast((track) => wanted.includes(track)) ?? was.at(-1)!;
  const joining = wanted.filter((track) => track.groupId !== groupId);
  for (const track of was) if (!wanted.includes(track)) leaveGroup(song, track);
  for (const track of joining) joinGroup(song, track, groupId);
  song.tracks = song.tracks.filter((track) => !joining.includes(track));
  song.tracks.splice(song.tracks.indexOf(end) + 1, 0, ...joining);
}

export interface GroupChange {
  name?: string;
  color?: TrackColor;
  trackIds?: string[];
}

export function changeGroup(song: Song, groupId: string, change: GroupChange): void {
  const group = findGroup(song, groupId);
  const { name, color, trackIds } = change;
  if (name === undefined && color === undefined && trackIds === undefined) {
    throw new UserError('Nothing to change: give a name, a color or trackIds');
  }
  if (name !== undefined) group.name = name;
  if (color !== undefined) group.color = color;
  if (trackIds) setMembers(song, groupId, trackIds);
}

export function removeGroup(song: Song, groupId: string): void {
  const group = findGroup(song, groupId);
  for (const track of tracksOf(song, groupId)) leaveGroup(song, track);
  song.groups = song.groups.filter((g) => g !== group);
}

/**
 * `toIndex` counts the tracks that are not of the group. In the middle of another group it ends up
 * under that one, whose tracks come together again.
 */
export function moveGroup(song: Song, groupId: string, toIndex: number): void {
  findGroup(song, groupId);
  const moved = tracksOf(song, groupId);
  song.tracks = song.tracks.filter((track) => track.groupId !== groupId);
  song.tracks.splice(toIndex, 0, ...moved);
}

/**
 * Puts a track at `toIndex` (counted without it). Between two tracks of a group it is one of them;
 * at the edge of its own group it stays in it. `groupId` says it in so many words, null: in none.
 */
export function moveTrack(
  song: Song,
  trackId: string,
  toIndex: number,
  groupId?: string | null,
): void {
  const track = findTrack(song, trackId);
  if (groupId) findGroup(song, groupId);
  const own = track.groupId;
  song.tracks = song.tracks.filter((t) => t !== track);
  const index = Math.min(song.tracks.length, Math.max(0, toIndex));
  const beside = [song.tracks[index - 1], song.tracks[index]].map((t) => t?.groupId);
  const alone = own !== undefined && tracksOf(song, own).length === 0;
  const stays = own !== undefined && (alone || beside.includes(own)) ? own : null;
  const into = groupId === undefined ? (groupAround(song, index) ?? stays) : groupId;
  if (into === null) leaveGroup(song, track);
  else joinGroup(song, track, into);
  song.tracks.splice(index, 0, track);
}

export function setGroupVolume(song: Song, groupId: string, db: number): number {
  findGroup(song, groupId);
  const faders = groupFaders(tracksOf(song, groupId), db);
  for (const [id, volume] of faders.volumes) findTrack(song, id).volume = volume;
  return faders.db;
}

export function setGroupFlag(
  song: Song,
  groupId: string,
  flag: keyof GroupSession,
  on: boolean,
): void {
  findGroup(song, groupId);
  song.session.groups[groupId] = {
    ...(song.session.groups[groupId] ?? defaultGroupSession()),
    [flag]: on,
  };
}
