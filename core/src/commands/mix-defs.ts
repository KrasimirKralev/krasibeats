// The mix (contract: docs/api.md): balancing tracks that do the same job. The measuring lives in
// audio/mix-balance.ts.
import { balanceTracks } from '../audio/mix-balance.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { trackIds } from './specs.ts';
import { bool, obj, opt } from './validate.ts';

export const MIX_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'mix.balance',
    description:
      '"Balance the guitars", "make them even": 2 to 8 tracks that do the same job (two rhythm ' +
      'guitars) become equally loud and a little more alike in tone. One call does all of it: ' +
      'it measures their recordings where all of them play, then sets the faders and a small EQ ' +
      'at the end of each chain. Calling it again adds nothing. tone: false = only the ' +
      'loudness. Not for drum tracks. Hand on what text says, no more.',
    args: obj({
      trackIds: { ...trackIds, minItems: 2, maxItems: 8, description: 'Tracks with the same job' },
      tone: opt(bool({ description: 'Also bring their tone together (default true)' })),
    }),
    undo: 'yes',
    label: 'Balance tracks',
    run: async ({ song, songDir, core }, a) => {
      // The measuring holds the queue that a landing take needs.
      core.refuseWhileRecording();
      const ffmpeg = await core.requireFfmpeg('Balancing');
      return balanceTracks({ song, songDir, trackIds: a.trackIds, tone: a.tone ?? true, ffmpeg });
    },
  }),
];
