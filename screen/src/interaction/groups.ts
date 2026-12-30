// What the window says and shows about a group of tracks.
import type { GroupSession, Song, Track, TrackGroup } from '../../../core/src/model/types.ts';
import { GROUP_H } from './rows.ts';
import { SIGNS } from './signs.ts';

/** A group, and what its M and S say. */
export type InGroup = TrackGroup & Pick<GroupSession, 'mute' | 'solo'>;

export function groupWith(
  song: Pick<Song, 'groups' | 'session'>,
  groupId: string | undefined,
): InGroup | null {
  const group = song.groups.find((g) => g.id === groupId);
  if (!group) return null;
  const { mute = false, solo = false } = song.session.groups[group.id] ?? {};
  return { ...group, mute, solo };
}

/**
 * The words on a track's own M or S. `by`: it is on for the track without being pressed, since the
 * group's is.
 */
export function switchWords(
  which: 'mute' | 'solo',
  own: boolean,
  group: InGroup | null,
): { title: string; by: string } {
  if (own || !group?.[which]) return { title: SIGNS[which], by: '' };
  const words = `${which === 'mute' ? 'muted' : 'solo'} with ${group.name}`;
  return { title: `${words[0]!.toUpperCase()}${words.slice(1)}`, by: `, ${words}` };
}

/** Everybody whose S is on, groups and tracks, from top to bottom. */
export function soloNames({ tracks, groups, session }: Song): string[] {
  return tracks.flatMap((track, i) => {
    const begins = track.groupId !== undefined && tracks[i - 1]?.groupId !== track.groupId;
    const group = begins ? groupWith({ groups, session }, track.groupId) : null;
    return [
      ...(group?.solo ? [group.name] : []),
      ...(session.tracks[track.id]?.solo ? [track.name] : []),
    ];
  });
}

const firstWord = ({ name }: Track) => name.trim().split(/\s+/)[0]!.toUpperCase();

/** Who is likely meant when a track is to be grouped: its likes by name that are in no group. */
export function likeIt({ tracks }: Pick<Song, 'tracks'>, trackId: string): string[] {
  const track = tracks.find((t) => t.id === trackId);
  return tracks
    .filter((t) => t === track || (!!track && !t.groupId && firstWord(t) === firstWord(track)))
    .map((t) => t.id);
}

export const membersOf = (tracks: number): string => `${tracks} track${tracks === 1 ? '' : 's'}`;

/** Free over and under the bars of a group's lane. */
const EDGE = 4;

/** Where the clips of each of `tracks` tracks are drawn on the lane of their group: thin bars. */
export function barsIn(tracks: number): { top: number; height: number }[] {
  const pitch = (GROUP_H - 2 * EDGE) / tracks;
  const thick = Math.min(10, pitch * 0.8);
  const onPixels = (px: number) => (thick >= 1 ? Math.floor(px) : px);
  const height = onPixels(thick);
  return Array.from({ length: tracks }, (_, i) => ({
    top: onPixels(EDGE + pitch * i + (pitch - height) / 2),
    height,
  }));
}

export type GroupAction = 'rename' | 'moveUp' | 'moveDown' | 'tracks' | 'oneTrack' | 'ungroup';

export interface GroupMenuItem {
  action: GroupAction;
  label: string;
  keys?: string;
  enabled: boolean;
  /** Words on a line of their own under the row: what it does, or why it is greyed. */
  line?: string;
}

/**
 * The right-click menu of a group: what is done to the group itself, and `ways`, the ends it can
 * come to. UNGROUP is the last one, as DELETE TRACK is on a track.
 */
export function groupMenuItems(can: {
  up: boolean;
  down: boolean;
  /** Why its tracks cannot become one; `working`: they are just being made one. */
  oneTrack: { why: string | null; working: boolean };
}): { items: GroupMenuItem[]; ways: GroupMenuItem[] } {
  const { why, working } = can.oneTrack;
  return {
    items: [
      { action: 'rename', label: 'RENAME', keys: 'F2', enabled: true },
      { action: 'moveUp', label: 'MOVE UP', keys: 'ALT+↑', enabled: can.up },
      { action: 'moveDown', label: 'MOVE DOWN', keys: 'ALT+↓', enabled: can.down },
      { action: 'tracks', label: 'TRACKS…', enabled: true },
    ],
    ways: [
      working
        ? { action: 'oneTrack', label: 'MAKING ONE TRACK…', enabled: false }
        : {
            action: 'oneTrack',
            label: 'MAKE ONE TRACK…',
            enabled: why === null,
            line: why ?? 'All its tracks in one that sounds as before',
          },
      {
        action: 'ungroup',
        label: 'UNGROUP',
        enabled: true,
        line: 'Its tracks stay where they are and sound as before',
      },
    ],
  };
}
