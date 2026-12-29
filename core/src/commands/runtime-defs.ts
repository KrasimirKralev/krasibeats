// Commands that are not song edits: songs, transport, recording, undo, analysis, agent.
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { beat, clipIds, db, target, trackId, trackIds } from './specs.ts';
import { bool, num, obj, opt, str } from './validate.ts';

const none = obj({});

export const RUNTIME_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'song.get',
    description: 'The whole song as JSON.',
    args: none,
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ song, songDir }) => ({ song, songDir }),
  }),
  defineCommand({
    name: 'song.new',
    description: 'Start a new song (fresh history).',
    args: obj({ name: str({ maxLength: 100 }) }),
    undo: 'none',
    tool: false,
    run: ({ core }, a) => core.newSong(a.name),
  }),
  defineCommand({
    name: 'song.open',
    description: 'Open a song folder or its song.json (fresh history).',
    args: obj({ path: str({ maxLength: 4096 }) }),
    undo: 'none',
    tool: false,
    run: ({ core }, a) => core.openSong(a.path),
  }),
  defineCommand({
    name: 'song.importMagda',
    description: 'Bring a MAGDA project (.mgd) in as a new song; the project is only read.',
    args: obj({ path: str({ maxLength: 4096 }) }),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }, a) => core.importMagda(a.path),
  }),
  defineCommand({
    name: 'song.demo',
    description: 'Make and open the demo song: sixteen bars written and played by the program.',
    args: none,
    undo: 'none',
    unqueued: true,
    tool: false,
    alreadyRunning: 'The demo song is being made already',
    run: ({ core }) => core.openDemoSong(),
  }),
  defineCommand({
    name: 'song.list',
    description: 'Songs in the songs folder, newest first.',
    args: none,
    undo: 'none',
    unqueued: true,
    tool: false,
    run: async ({ core }) => ({ songs: await core.listSongs() }),
  }),
  defineCommand({
    name: 'mix.preview',
    description:
      'Let the engine play a fader, pan or reverb send while its control is still held. The ' +
      'song does not change; the command of the release does that.',
    args: obj({
      target,
      volume: opt(db()),
      pan: opt(num({ min: -1, max: 1 })),
      send: opt(db()),
      clear: opt(bool()),
    }),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }, a) => {
      if (a.clear) {
        core.previewMix(a.target, null);
        return {};
      }
      core.previewMix(a.target, {
        ...(a.volume === undefined ? {} : { volume: a.volume }),
        ...(a.pan === undefined ? {} : { pan: a.pan }),
        ...(a.send === undefined ? {} : { send: a.send }),
      });
      return {};
    },
  }),
  defineCommand({
    name: 'transport.play',
    description: 'Start playback from a beat (default: where the play line is).',
    args: obj({ from: opt(beat()) }),
    undo: 'none',
    run: async ({ core }, a) => {
      await core.play(a.from);
      return {};
    },
  }),
  defineCommand({
    name: 'transport.stop',
    description: 'Stop playback. While a take records, only the player can stop it.',
    args: none,
    undo: 'none',
    unqueued: true,
    run: async ({ core, agent }) => {
      await core.stopNow({ agent: agent === true });
      return {};
    },
  }),
  defineCommand({
    name: 'transport.locate',
    description: 'Move the play line to a beat.',
    args: obj({ beat: beat() }),
    undo: 'none',
    run: async ({ core }, a) => {
      await core.locate(a.beat);
      return {};
    },
  }),
  defineCommand({
    name: 'transport.record',
    description: 'Record every armed track from a beat (default: play line, or loop start).',
    args: obj({ from: opt(beat()) }),
    undo: 'none',
    tool: false,
    run: ({ core }, a) => core.recorder.start(a.from),
  }),
  defineCommand({
    name: 'transport.retake',
    description:
      'Throw the running take away, or the one just recorded, and record the same place again.',
    args: none,
    undo: 'none',
    tool: false,
    run: ({ core }) => core.recorder.again(),
  }),
  defineCommand({
    name: 'undo',
    description: 'Undo the last change.',
    args: none,
    undo: 'none',
    tool: false,
    run: ({ core }) => core.undoStep(),
  }),
  defineCommand({
    name: 'redo',
    description: 'Redo the last undone change.',
    args: none,
    undo: 'none',
    tool: false,
    run: ({ core }) => core.redoStep(),
  }),
  defineCommand({
    name: 'history',
    description: 'Undo and redo lists (oldest first).',
    args: none,
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }) => core.undo.history(),
  }),
  defineCommand({
    name: 'analysis.noiseFloor',
    description: 'Background noise level of a track in dB (quiet 10 % of its audio).',
    args: obj({ trackId }),
    undo: 'none',
    unqueued: true,
    label: 'Measure noise floor',
    run: async ({ core }, a) => ({ db: await core.noiseFloor(a.trackId) }),
  }),
  defineCommand({
    name: 'agent.send',
    description: 'Send a message to the studio agent.',
    args: obj({
      text: str({ maxLength: 8000 }),
      conversationId: opt(str()),
      focus: opt(
        obj(
          {
            trackIds: opt({ ...trackIds, minItems: 0 }),
            clipIds: opt({ ...clipIds, minItems: 0 }),
            start: opt(beat()),
            end: opt(beat()),
          },
          { description: 'What is selected in the window' },
        ),
      ),
    }),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }, a) => core.agentSend(a.text, a.conversationId, a.focus),
  }),
  defineCommand({
    name: 'agent.cancel',
    description: 'Stop the agent turn of a conversation.',
    args: obj({ conversationId: str() }),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }, a) => {
      core.agentCancel(a.conversationId);
      return {};
    },
  }),
];
