// Earlier versions of the open song: the list, and going back to one of them.
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { takeContent, tidySong, undoableJson } from '../model/song-factory.ts';
import { keepVersion, openVersion, versionInfos } from '../store/versions.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { obj, str } from './validate.ts';

export const VERSION_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'song.versions',
    description:
      'Earlier saved versions of this song, newest first: when, how many tracks and clips, ' +
      'how many seconds.',
    args: obj({}),
    undo: 'none',
    unqueued: true,
    label: 'Read earlier versions',
    run: async ({ songDir }) => ({ versions: await versionInfos(songDir) }),
  }),
  defineCommand({
    name: 'song.restoreVersion',
    description:
      'Turn the song back into an earlier version (id from song_versions), only when asked for ' +
      'exactly that. The present state is kept as a version first; undo brings it back.',
    args: obj({ id: str({ maxLength: 40, description: 'From song_versions' }) }),
    undo: 'yes',
    label: 'Go back to an earlier version',
    run: async ({ song, songDir, core }, a) => {
      core.refuseWhileRecording();
      const present = core.song;
      takeContent(song, await openVersion(songDir, a.id));
      tidySong(song);
      if (undoableJson(song) === undoableJson(present)) return {};
      try {
        await keepVersion(songDir, present, core.now());
      } catch (error) {
        log.error('Could not keep the present state as a version', error);
        throw new UserError(
          'Could not keep the song as it is now, so nothing was changed. ' +
            'Free disk space and try again',
        );
      }
      return {};
    },
  }),
];
