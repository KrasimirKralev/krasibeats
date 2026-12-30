// Song, track, session, effect, marker and drum commands: edits of a private song copy.
import { UserError } from '../errors.ts';
import { addDrumClip, addNote, removeNote, setVelocity } from '../model/drum-ops.ts';
import {
  addEffect,
  moveEffect,
  removeEffect,
  setBusVolume,
  setEffectParams,
  toggleEffect,
} from '../model/effect-ops.ts';
import { EFFECT_LABELS } from '../model/effects.ts';
import { groupAt, moveTrack } from '../model/group-ops.ts';
import { BEAT_VALUES, BEATS_IN_BAR, TEMPO } from '../model/limits.ts';
import { addMarker, moveMarker, removeMarker, renameMarker } from '../model/marker-ops.ts';
import {
  addTrack,
  doubleTrack,
  duplicateTrack,
  removeTrack,
  renameSong,
  renameTrack,
  setTempo,
  setTimeSig,
  setTrackColor,
  setTrackFlag,
  setTrackInput,
  setTrackPan,
  setTrackSend,
  setTrackVolume,
} from '../model/track-ops.ts';
import type { TrackFlag } from '../model/track-ops.ts';
import { DRUM_IDS, EFFECT_TYPES, INPUTS, TRACK_COLORS } from '../model/types.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import {
  beat,
  clipId,
  db,
  effectId,
  groupId,
  length,
  markerId,
  name,
  target,
  trackId,
} from './specs.ts';
import { any, bool, int, num, obj, oneOf, opt, orNull, str } from './validate.ts';

const flag = (cmd: string, field: TrackFlag, what: string): CommandDef =>
  defineCommand({
    name: cmd,
    description: `${what} a track (session setting, not undoable).`,
    args: obj({ trackId, on: bool() }),
    undo: 'session',
    run: ({ song }, a) => {
      setTrackFlag(song, a.trackId, field, a.on);
      return {};
    },
  });

export const SONG_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'song.rename',
    description: 'Rename the song (the folder keeps its name).',
    args: obj({ name }),
    undo: 'yes',
    label: 'Rename song',
    run: ({ song }, a) => {
      renameSong(song, a.name);
      return {};
    },
  }),
  defineCommand({
    name: 'song.setTempo',
    description:
      'Set the tempo in BPM (40-300). Recorded audio stays where it is in seconds; drum clips ' +
      'and markers stay on their beats.',
    args: obj({ bpm: num({ ...TEMPO, description: 'Beats per minute' }) }),
    undo: 'yes',
    label: 'Change tempo',
    run: ({ song, core }, a) => {
      if (core.recorder.isRecording)
        throw new UserError('Stop recording before changing the tempo');
      setTempo(song, a.bpm);
      return {};
    },
  }),
  defineCommand({
    name: 'song.setTimeSig',
    description: 'Set the time signature, e.g. num 3, den 4 for 3/4.',
    args: obj({
      num: int({ ...BEATS_IN_BAR, description: 'Beats per bar' }),
      den: int({ values: BEAT_VALUES, description: 'Note value of one beat' }),
    }),
    undo: 'yes',
    label: 'Change time signature',
    run: ({ song, core }, a) => {
      // The count-in and the loop of a running take are counted in the bars it started with.
      if (core.recorder.isRecording)
        throw new UserError('Stop recording before changing the time signature');
      setTimeSig(song, a.num, a.den);
      return {};
    },
  }),
  defineCommand({
    name: 'track.add',
    description: "Add a track: kind 'audio' (guitar, vocals) or 'drums' (built-in kit).",
    args: obj({
      kind: oneOf(['audio', 'drums']),
      name: opt(name),
      input: opt(oneOf(INPUTS, { description: 'in1, in2 or none; midi for drums' })),
      index: opt(int({ min: 0, description: 'Position from the top (0 = first)' })),
    }),
    undo: 'yes',
    label: 'Add track',
    run: ({ song }, a) => ({ trackId: addTrack(song, { ...a, ...groupAt(song, a.index) }) }),
  }),
  defineCommand({
    name: 'track.duplicate',
    description:
      'Copy a track right below it: effects, volume, pan, send and input, with its clips ' +
      '(clips: false = the sound without the clips).',
    args: obj({ trackId, clips: opt(bool({ description: 'Copy the clips too (default true)' })) }),
    undo: 'yes',
    label: 'Duplicate track',
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      return { trackId: duplicateTrack(song, a.trackId, a.clips ?? true) };
    },
  }),
  defineCommand({
    name: 'track.double',
    description:
      'For playing a part a second time (a wide guitar): adds an empty track below with the ' +
      'same sound and input, pans the two apart and arms the new one instead of the first.',
    args: obj({ trackId }),
    undo: 'yes',
    label: 'Double track',
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      return { trackId: doubleTrack(song, a.trackId) };
    },
  }),
  defineCommand({
    name: 'track.remove',
    description: 'Remove a track and its clips (undo brings it back; audio files stay).',
    args: obj({ trackId }),
    undo: 'yes',
    label: 'Remove track',
    run: ({ song, core }, a) => {
      if (core.recorder.isRecordingTrack(a.trackId)) {
        throw new UserError('That track is recording; stop recording first');
      }
      core.refuseWhileRecording();
      removeTrack(song, a.trackId);
      return {};
    },
  }),
  defineCommand({
    name: 'track.rename',
    description: 'Rename a track.',
    args: obj({ trackId, name }),
    undo: 'yes',
    label: 'Rename track',
    run: ({ song }, a) => {
      renameTrack(song, a.trackId, a.name);
      return {};
    },
  }),
  defineCommand({
    name: 'track.move',
    description:
      'Move a track to another position (0 = top). Between two tracks of a group it is one of ' +
      'them. groupId: into that group; null: out of its group.',
    args: obj({ trackId, toIndex: int({ min: 0 }), groupId: opt(orNull(groupId)) }),
    undo: 'yes',
    label: 'Move track',
    run: ({ song }, a) => {
      moveTrack(song, a.trackId, a.toIndex, a.groupId);
      return {};
    },
  }),
  defineCommand({
    name: 'track.setColor',
    description: 'Change a track colour.',
    args: obj({ trackId, color: oneOf(TRACK_COLORS) }),
    undo: 'yes',
    label: 'Change track colour',
    run: ({ song }, a) => {
      setTrackColor(song, a.trackId, a.color);
      return {};
    },
  }),
  defineCommand({
    name: 'track.setVolume',
    description: 'Set a track fader in dB (-60 silent .. +6).',
    args: obj({ trackId, db: db() }),
    undo: 'yes',
    label: 'Change volume',
    run: ({ song }, a) => {
      setTrackVolume(song, a.trackId, a.db);
      return {};
    },
  }),
  defineCommand({
    name: 'track.setPan',
    description: 'Set a track pan (-1 left .. 0 centre .. 1 right).',
    args: obj({ trackId, pan: num({ min: -1, max: 1 }) }),
    undo: 'yes',
    label: 'Change pan',
    run: ({ song }, a) => {
      setTrackPan(song, a.trackId, a.pan);
      return {};
    },
  }),
  defineCommand({
    name: 'track.setSend',
    description: 'Set how much of a track goes to the reverb bus, in dB (-60 = off .. +6).',
    args: obj({ trackId, db: db() }),
    undo: 'yes',
    label: 'Change reverb send',
    run: ({ song }, a) => {
      setTrackSend(song, a.trackId, a.db);
      return {};
    },
  }),
  defineCommand({
    name: 'track.setInput',
    description: 'Choose the input a track records from (session setting).',
    args: obj({ trackId, input: oneOf(INPUTS) }),
    undo: 'session',
    run: ({ song }, a) => {
      setTrackInput(song, a.trackId, a.input);
      return {};
    },
  }),
  flag('track.arm', 'armed', 'Arm (on) or disarm (off) for recording'),
  flag('track.monitor', 'monitor', 'Turn input monitoring on or off for'),
  flag('track.mute', 'mute', 'Mute or unmute'),
  flag('track.solo', 'solo', 'Solo or unsolo'),
  defineCommand({
    name: 'effect.add',
    description:
      "Add an effect (gate, eq, compressor, delay, reverb, limiter) to a track, 'reverb' or " +
      "'master'. Default settings; index = position in the chain.",
    args: obj({ target, type: oneOf(EFFECT_TYPES), index: opt(int({ min: 0 })) }),
    undo: 'yes',
    label: (a) => `Add ${EFFECT_LABELS[a.type].toLowerCase()}`,
    run: ({ song }, a) => ({ effectId: addEffect(song, a.target, a.type, a.index) }),
  }),
  defineCommand({
    name: 'effect.remove',
    description: 'Remove an effect.',
    args: obj({ target, effectId }),
    undo: 'yes',
    label: 'Remove effect',
    run: ({ song }, a) => {
      removeEffect(song, a.target, a.effectId);
      return {};
    },
  }),
  defineCommand({
    name: 'effect.set',
    description:
      'Change effect parameters (partial; values are clamped to range). gate: threshold dB, ' +
      'attack ms, release ms. eq: lowFreq, lowGain, mid1Freq, mid1Gain, mid1Q, mid2Freq, ' +
      'mid2Gain, mid2Q, highFreq, highGain. compressor: threshold, ratio, attack, release, ' +
      'output. delay: time ms, feedback %, mix %. reverb: size, damping, width, mix (%). ' +
      'limiter: ceiling dB, release ms.',
    args: obj({
      target,
      effectId,
      params: any<Record<string, unknown>>({
        jsonSchema: { type: 'object', additionalProperties: { type: 'number' } },
        description: 'Parameter name → value',
      }),
    }),
    undo: 'yes',
    label: 'Change effect',
    run: ({ song }, a) => {
      if (typeof a.params !== 'object' || a.params === null || Array.isArray(a.params)) {
        throw new UserError('args.params must be an object of numbers');
      }
      setEffectParams(song, a.target, a.effectId, a.params);
      return {};
    },
  }),
  defineCommand({
    name: 'effect.toggle',
    description: 'Switch an effect on or off (bypass).',
    args: obj({ target, effectId, on: bool() }),
    undo: 'yes',
    label: (a) => (a.on ? 'Turn effect on' : 'Turn effect off'),
    run: ({ song }, a) => {
      toggleEffect(song, a.target, a.effectId, a.on);
      return {};
    },
  }),
  defineCommand({
    name: 'effect.move',
    description: 'Move an effect within its chain.',
    args: obj({ target, effectId, toIndex: int({ min: 0 }) }),
    undo: 'yes',
    label: 'Move effect',
    run: ({ song }, a) => {
      moveEffect(song, a.target, a.effectId, a.toIndex);
      return {};
    },
  }),
  defineCommand({
    name: 'bus.setVolume',
    description: 'Set the reverb return or master volume in dB (-60 .. +6).',
    args: obj({ bus: oneOf(['reverb', 'master']), db: db() }),
    undo: 'yes',
    label: (a) => (a.bus === 'master' ? 'Change master volume' : 'Change reverb volume'),
    run: ({ song }, a) => {
      setBusVolume(song, a.bus, a.db);
      return {};
    },
  }),
  defineCommand({
    name: 'marker.add',
    description: 'Add a named marker (e.g. CHORUS) at a beat.',
    args: obj({ beat: beat(), name }),
    undo: 'yes',
    label: 'Add marker',
    run: ({ song }, a) => ({ markerId: addMarker(song, a.beat, a.name) }),
  }),
  defineCommand({
    name: 'marker.remove',
    description: 'Remove a marker.',
    args: obj({ markerId }),
    undo: 'yes',
    label: 'Remove marker',
    run: ({ song }, a) => {
      removeMarker(song, a.markerId);
      return {};
    },
  }),
  defineCommand({
    name: 'marker.rename',
    description: 'Rename a marker.',
    args: obj({ markerId, name }),
    undo: 'yes',
    label: 'Rename marker',
    run: ({ song }, a) => {
      renameMarker(song, a.markerId, a.name);
      return {};
    },
  }),
  defineCommand({
    name: 'marker.move',
    description: 'Move a marker to another beat.',
    args: obj({ markerId, beat: beat() }),
    undo: 'yes',
    label: 'Move marker',
    run: ({ song }, a) => {
      moveMarker(song, a.markerId, a.beat);
      return {};
    },
  }),
  defineCommand({
    name: 'loop.set',
    description: 'Set the loop: on/off and its start/end beats (session setting).',
    args: obj({ on: opt(bool()), start: opt(beat()), end: opt(beat()) }),
    undo: 'session',
    run: ({ song, core }, a) => {
      // The engine splits a loop take into passes by the loop it has at stop.
      if (core.recorder.isRecording) throw new UserError('Stop recording before changing the loop');
      const loop = { ...song.session.loop, ...a };
      if (loop.end - loop.start < 1 / 960)
        throw new UserError('The loop end must be after its start');
      song.session.loop = loop;
      return {};
    },
  }),
  defineCommand({
    name: 'click.set',
    description: 'Turn the metronome click on or off (session setting).',
    args: obj({ on: bool() }),
    undo: 'session',
    run: ({ song }, a) => {
      song.session.click = a.on;
      return {};
    },
  }),
  defineCommand({
    name: 'countIn.set',
    description: 'Bars of count-in before recording: 0, 1 or 2 (session setting).',
    args: obj({ bars: int({ values: [0, 1, 2] }) }),
    undo: 'session',
    run: ({ song }, a) => {
      song.session.countInBars = a.bars as 0 | 1 | 2;
      return {};
    },
  }),
  defineCommand({
    name: 'drums.addClip',
    description: 'Add an empty drum clip on a drums track (overwrites what is there).',
    args: obj({ trackId, start: beat(), length }),
    undo: 'yes',
    label: 'Add drum clip',
    run: ({ song }, a) => ({ clipId: addDrumClip(song, a.trackId, a.start, a.length) }),
  }),
  defineCommand({
    name: 'drums.addNote',
    description:
      'Add a drum hit at a beat from the clip start. drum: kick, snare, hatClosed, hatOpen, ' +
      'tomHigh, tomMid, tomFloor, crash, ride. velocity 1-127 (default 100). ' +
      'For more than one hit use drums_addNotes.',
    args: obj({
      clipId,
      beat: num({ min: 0, max: 100_000, description: 'Beats from the clip start' }),
      drum: oneOf(DRUM_IDS),
      velocity: opt(int({ min: 1, max: 127 })),
    }),
    undo: 'yes',
    label: 'Add hit',
    run: ({ song }, a) => ({ noteId: addNote(song, a.clipId, a.beat, a.drum, a.velocity) }),
  }),
  defineCommand({
    name: 'drums.removeNote',
    description: 'Remove a drum hit.',
    args: obj({ clipId, noteId: str() }),
    undo: 'yes',
    label: 'Remove hit',
    run: ({ song }, a) => {
      removeNote(song, a.clipId, a.noteId);
      return {};
    },
  }),
  defineCommand({
    name: 'drums.setVelocity',
    description: 'Change how hard a drum hit is played (1-127).',
    args: obj({ clipId, noteId: str(), velocity: int({ min: 1, max: 127 }) }),
    undo: 'yes',
    label: 'Change velocity',
    run: ({ song }, a) => {
      setVelocity(song, a.clipId, a.noteId, a.velocity);
      return {};
    },
  }),
];
