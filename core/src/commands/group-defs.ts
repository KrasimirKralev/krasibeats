// Groups of tracks (contract: docs/api.md): they stand together, open or closed, with one fader and
// one M and S for all of them. And several tracks made into one.
import { consolidateTracks } from '../export/one-track.ts';
import {
  changeGroup,
  createGroup,
  moveGroup,
  removeGroup,
  setGroupFlag,
  setGroupVolume,
} from '../model/group-ops.ts';
import { TRACK_COLORS } from '../model/types.ts';
import type { GroupSession } from '../model/types.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { db, groupId, name, trackIds } from './specs.ts';
import { bool, int, obj, oneOf, opt } from './validate.ts';

const flag = (cmd: string, field: keyof GroupSession, description: string): CommandDef =>
  defineCommand({
    name: cmd,
    description: `${description} (session setting, not undoable).`,
    args: obj({ groupId, on: bool() }),
    undo: 'session',
    // Open or closed is how the player looks at the song.
    tool: field !== 'open',
    run: ({ song }, a) => {
      setGroupFlag(song, a.groupId, field, a.on);
      return {};
    },
  });

export const GROUP_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'group.create',
    description:
      'Group tracks (the guitars, the voices): they stand together where the first of them is ' +
      'and get one fader, one mute and one solo for all. The sound stays as it is. A track is in ' +
      'one group at most.',
    args: obj({ trackIds, name: opt(name) }),
    undo: 'yes',
    label: 'Group tracks',
    run: ({ song }, a) => ({ groupId: createGroup(song, a.trackIds, a.name) }),
  }),
  defineCommand({
    name: 'group.set',
    description:
      'Change the name or the colour of a group, or which tracks are in it (trackIds: all of ' +
      'them, not only the new ones).',
    args: obj({
      groupId,
      name: opt(name),
      color: opt(oneOf(TRACK_COLORS)),
      trackIds: opt(trackIds),
    }),
    undo: 'yes',
    label: 'Change group',
    run: ({ song }, { groupId: id, ...change }) => {
      changeGroup(song, id, change);
      return {};
    },
  }),
  defineCommand({
    name: 'group.remove',
    description: 'Take a group apart. Its tracks stay where they are and sound as before.',
    args: obj({ groupId }),
    undo: 'yes',
    label: 'Ungroup tracks',
    run: ({ song }, a) => {
      removeGroup(song, a.groupId);
      return {};
    },
  }),
  defineCommand({
    name: 'group.move',
    description: 'Move a group with all its tracks to another position (0 = top).',
    args: obj({ groupId, toIndex: int({ min: 0 }) }),
    undo: 'yes',
    label: 'Move group',
    tool: false,
    run: ({ song }, a) => {
      moveGroup(song, a.groupId, a.toIndex);
      return {};
    },
  }),
  defineCommand({
    name: 'group.setVolume',
    description:
      'Make a whole group louder or softer: its loudest fader goes to db, the others keep their ' +
      'distance to it. Answers where it stands now.',
    args: obj({ groupId, db: db() }),
    undo: 'yes',
    label: 'Change group volume',
    run: ({ song }, a) => ({ db: setGroupVolume(song, a.groupId, a.db) }),
  }),
  flag('group.mute', 'mute', 'Mute or unmute all tracks of a group; their own switches stay'),
  flag('group.solo', 'solo', 'Solo or unsolo all tracks of a group; their own switches stay'),
  flag('group.open', 'open', 'Show the tracks of a group in the window, or only the group'),
  defineCommand({
    name: 'track.consolidate',
    description:
      'Make one track of several, for example of a group (bounce, merge down). The song sounds as ' +
      'before. With one and the same fader, pan, reverb send and effects, and no clips on top of ' +
      "each other, the clips move onto one track (how: 'clips'). Else what they play is recorded " +
      "onto a new stereo track without effects (how: 'recording'): their takes, notes and effects " +
      'come back only with an undo, or with the version of the song that is kept first. ' +
      'reverbInside: the reverb is in the recording. Recording stops the playback and takes some ' +
      'seconds.',
    args: obj({ trackIds: { ...trackIds, minItems: 2 }, name: opt(name) }),
    undo: 'none',
    unqueued: true,
    run: (ctx, a) => consolidateTracks(ctx, a),
  }),
];
