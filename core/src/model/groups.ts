// Groups of tracks: the tracks of one stand together, and its M, its S and its fader count for all
// of them. A group is an order and a hand on several controls, no stage of the sound: the engine
// knows tracks only.
import { SILENT_DB } from './types.ts';
import type { Song, Track } from './types.ts';

/** The lowest place of a fader that keeps its distance to the others: under it, it is off. */
const LOWEST_DB = SILENT_DB + 0.1;

export function tracksOf(song: Pick<Song, 'tracks'>, groupId: string): Track[] {
  return song.tracks.filter((track) => track.groupId === groupId);
}

/**
 * The tracks of a group stand together where the first of them is, a group without tracks is gone,
 * and the groups are listed as they come in the song.
 */
export function tidyGroups(song: Song): void {
  const known = new Map(song.groups.map((group) => [group.id, group]));
  const members = new Map<string, Track[]>();
  for (const track of song.tracks) {
    if (track.groupId === undefined) continue;
    if (!known.has(track.groupId)) delete track.groupId;
    else members.set(track.groupId, [...(members.get(track.groupId) ?? []), track]);
  }
  song.tracks = song.tracks.flatMap((track) => {
    if (track.groupId === undefined) return [track];
    const together = members.get(track.groupId)!;
    return together[0] === track ? together : [];
  });
  song.groups = [...members.keys()].map((id) => known.get(id)!);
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
export function groupName(song: Pick<Song, 'groups'>, tracks: readonly Track[]): string {
  const base = commonWords(tracks.map((track) => track.name)) || 'GROUP';
  const taken = new Set(song.groups.map((group) => group.name.toUpperCase()));
  if (!taken.has(base.toUpperCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toUpperCase())) return `${base} ${n}`;
}

/** What M and S say about a track: its own and those of its group. */
export function switchesOf(
  { session }: Pick<Song, 'session'>,
  track: Track,
): { mute: boolean; solo: boolean } {
  const own = session.tracks[track.id];
  const group = track.groupId === undefined ? undefined : session.groups[track.groupId];
  return {
    mute: own?.mute === true || group?.mute === true,
    solo: own?.solo === true || group?.solo === true,
  };
}

/** The song for the engine: every track has the M and S of its group on it as well. */
export function withGroupSwitches(song: Song): Song {
  const { session } = song;
  if (!Object.values(session.groups).some((group) => group.mute || group.solo)) return song;
  const tracks = song.tracks.map((track) => [
    track.id,
    { ...session.tracks[track.id]!, ...switchesOf(song, track) },
  ]);
  return {
    ...song,
    session: { ...session, tracks: Object.fromEntries(tracks) as Song['session']['tracks'] },
  };
}

/** Where the one fader of several tracks stands: at the loudest of them. */
export function groupLevel(tracks: readonly Pick<Track, 'volume'>[]): number {
  return Math.max(SILENT_DB, ...tracks.map((track) => track.volume));
}

/**
 * The faders of a group with the loudest at `db`: the others keep their distance, and one that is
 * off stays off. It goes no lower than where the next one would be off, or the balance were lost.
 */
export function groupFaders(
  tracks: readonly Track[],
  db: number,
): { db: number; volumes: Map<string, number> } {
  const heard = tracks.filter((track) => track.volume > SILENT_DB);
  const moved = heard.length > 0 ? heard : tracks;
  const lowest = Math.min(...moved.map((track) => track.volume));
  const level = groupLevel(moved);
  const by = heard.length > 0 ? Math.max(db - level, Math.min(0, LOWEST_DB - lowest)) : db - level;
  const at = (volume: number) => Math.round((volume + by) * 100) / 100;
  return { db: at(level), volumes: new Map(moved.map((track) => [track.id, at(track.volume)])) };
}
