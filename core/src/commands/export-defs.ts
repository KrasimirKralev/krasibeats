// Exports: the song as one file, or a file per track.
import type { Core } from '../core.ts';
import { exportSongFile, LOUDNESS } from '../export/song-file.ts';
import type { SongFileArgs } from '../export/song-file.ts';
import { exportStems } from '../export/stems.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { beat } from './specs.ts';
import { obj, oneOf, opt } from './validate.ts';

const stretch = {
  start: opt(beat('Start beat (default 0)')),
  end: opt(beat('End beat (default: the end of the last clip and 2 s more)')),
};

const songFile = obj({
  ...stretch,
  loudness: opt(
    oneOf(LOUDNESS, {
      description: "'mix' = as it sounds (default); 'streaming' = -14 LUFS, true peak -1 dB",
    }),
  ),
});

const ANSWER = 'Answers the file, its loudness (lufs) and its true peak (peakDb).';

const exportAs = (core: Core, format: 'mp3' | 'wav', args: SongFileArgs) =>
  core.runExport(async (job) =>
    exportSongFile(job, await core.requireFfmpeg('Exporting'), format, args),
  );

export const EXPORT_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'export.mp3',
    description:
      'Export the song (or start..end beats) as a 320 kb/s MP3 into the song exports folder. ' +
      ANSWER,
    args: songFile,
    undo: 'none',
    unqueued: true,
    run: ({ core }, a) => exportAs(core, 'mp3', a),
  }),
  defineCommand({
    name: 'export.wav',
    description:
      'Export the song (or start..end beats) as a 24-bit WAV at the rate of the song, for ' +
      `mastering or another program. ${ANSWER}`,
    args: songFile,
    undo: 'none',
    unqueued: true,
    run: ({ core }, a) => exportAs(core, 'wav', a),
  }),
  defineCommand({
    name: 'export.stems',
    description:
      'Export every track that has clips as a 24-bit WAV of its own, all of the same length, to ' +
      'mix in another program: with its effects, volume and pan, without the reverb bus and the ' +
      'master. Muted tracks are included.',
    args: obj(stretch),
    undo: 'none',
    unqueued: true,
    run: ({ core }, a) =>
      core.runExport((job) => core.lendEngine((give) => exportStems(job, give, a))),
  }),
];
