// Bringing sound files from elsewhere into the open song.
import { importAudio } from '../import/audio-import.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { beat, groupId, trackId } from './specs.ts';
import { arr, obj, opt, str } from './validate.ts';

export const IMPORT_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'audio.import',
    description:
      'Bring sound files (wav, mp3, flac, ogg, opus, m4a, aiff, the sound of a video) into the ' +
      'song by full path. One file goes on trackId when that place is free, else each file gets ' +
      'a new track (with groupId at the end of that group); nothing is overwritten. `skipped` ' +
      'says which could not be read and why.',
    args: obj({
      paths: arr(str({ maxLength: 4096, description: 'Full path of a file' }), {
        minItems: 1,
        maxItems: 32,
      }),
      trackId: opt(trackId),
      groupId: opt(groupId),
      at: opt(beat('Where the clips start (default 0)')),
    }),
    // Not 'yes': the files are read beside the queue, and the command makes its one undo step
    // itself when they land.
    undo: 'none',
    unqueued: true,
    label: 'Import audio',
    run: (ctx, a) => importAudio(ctx, a),
  }),
];
