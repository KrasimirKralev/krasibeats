// The agent's hearing (contract: docs/api.md).
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { beat, clipId, trackId } from './specs.ts';
import { obj, opt } from './validate.ts';

export const LISTEN_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'analysis.listen',
    description:
      'Hear an audio track (its clips as they play) or one audio clip: key, tuning, how it sits ' +
      "on the song's grid (per stretch), and per bar the level, the root note and where it " +
      'plays; then pauses and sections. You cannot hear: call this to answer a question about a ' +
      'recording (drums_fromTrack and bass_fromTrack listen by themselves). Give exactly one of ' +
      'trackId or clipId; start/end in beats narrow the span.',
    args: obj({
      trackId: opt(trackId),
      clipId: opt(clipId),
      start: opt(beat('Start beat (default: where its audio starts)')),
      end: opt(beat('End beat (default: where its audio ends)')),
    }),
    undo: 'none',
    unqueued: true,
    label: 'Listen to the recording',
    // The agent reads the text (the data is about 11 times longer and paid again on every later
    // turn); the window and the writers use the data.
    run: async ({ core, agent }, a) => {
      const heard = await core.listen(a);
      return agent ? { text: heard.text } : heard;
    },
  }),
];
