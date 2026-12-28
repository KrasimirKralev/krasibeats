// Drums and bass written to the player's recordings (contract: docs/api.md): hits in bulk,
// parts made from what the hearing heard, and the bass as a rendered audio clip.
import { BASS_SOUNDS } from '../audio/parts-types.ts';
import { BASS_STYLES } from '../music/bass-line.ts';
import { addDrumNotes, drumNotes, setDrumNotes } from '../music/drum-notes.ts';
import { DRUM_STYLES } from '../music/drum-writer.ts';
import { RECORD_FEELS } from '../music/drums-of-record.ts';
import { DRUM_FEELS } from '../music/listen-time.ts';
import { bassFromTrack, bassNotes, bassWrite, drumsFromTrack } from '../music/parts.ts';
import { drumsFromRecord } from '../music/record-part.ts';
import { quantizeDrums } from '../model/drum-ops.ts';
import { GRIDS, type Grid } from '../model/time.ts';
import { MAX_BEAT, TEMPO } from '../model/limits.ts';
import { DRUM_IDS } from '../model/types.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { beat, clipId, trackId } from './specs.ts';
import { arr, bool, int, num, obj, oneOf, opt, str } from './validate.ts';

const drumHit = obj({
  beat: num({ min: 0, max: MAX_BEAT, description: 'Beats from the clip start' }),
  drum: oneOf(DRUM_IDS),
  velocity: opt(int({ min: 1, max: 127, description: '1-127 (default 100)' })),
});

/** Three hours: how far into a record a part of it can lie. */
const MAX_SECONDS = 3 * 60 * 60;

const DRUM_LIST =
  'drum: kick, snare, hatClosed, hatOpen, tomHigh, tomMid, tomFloor, crash, ride; velocity 1-127 ' +
  '(default 100); beats from the clip start.';

const bassNote = obj({
  beat: num({ min: 0, max: MAX_BEAT, description: 'Beats from the clip start' }),
  length: num({ min: 1 / 64, max: MAX_BEAT, description: 'Beats' }),
  midi: int({ min: 21, max: 67, description: 'MIDI note, 21 (A0) to 67 (G4); E1 = 28' }),
  velocity: opt(int({ min: 1, max: 127, description: '1-127 (default 100)' })),
});

const fromTrack = {
  sourceTrackId: str({ description: 'The audio track to play along with (the guitar)' }),
  start: opt(beat('Start beat (default: where the recording starts)')),
  end: opt(beat('End beat (default: where it ends)')),
  replace: opt(bool({ description: 'Write over clips already in the span (default false)' })),
  newTrack: opt(
    bool({ description: 'Write on a new track below the usual one, existing clips untouched' }),
  ),
};

export const PARTS_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'drums.addNotes',
    description:
      'Add many drum hits to a drum clip in one call (one undo step). A hit of the same drum on ' +
      `the same beat only takes the new velocity. ${DRUM_LIST}`,
    args: obj({ clipId, notes: arr(drumHit, { minItems: 1, maxItems: 2000 }) }),
    undo: 'yes',
    label: 'Add hits',
    run: ({ song }, a) => ({ noteIds: addDrumNotes(song, a.clipId, a.notes) }),
  }),
  defineCommand({
    name: 'drums.setNotes',
    description:
      'Replace every hit of a drum clip with these (one undo step; an empty list clears it). ' +
      `Use it to change a written drum part: send the whole clip as it should be. ${DRUM_LIST}`,
    args: obj({ clipId, notes: arr(drumHit, { minItems: 0, maxItems: 2000 }) }),
    undo: 'yes',
    label: 'Replace hits',
    run: ({ song }, a) => ({ noteIds: setDrumNotes(song, a.clipId, a.notes) }),
  }),
  defineCommand({
    name: 'drums.quantize',
    description:
      "Put the hits of a drum clip on the song's grid (T = triplet). strength 0..1 goes part of " +
      'the way (default 1 = onto it); noteIds moves only those hits.',
    args: obj({
      clipId,
      grid: oneOf(Object.keys(GRIDS) as Grid[]),
      strength: opt(num({ min: 0, max: 1 })),
      noteIds: opt(arr(str(), { minItems: 0, maxItems: 2000 })),
    }),
    undo: 'yes',
    label: 'Quantize',
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      return { moved: quantizeDrums(song, a.clipId, a.grid, a.strength, a.noteIds) };
    },
  }),
  defineCommand({
    name: 'drums.notes',
    description:
      'The hits of a drum clip with their ids and velocities, to change single hits by id. ' +
      'Beats from the clip start; start/end (clip beats) read one stretch (default: all).',
    args: obj({
      clipId,
      start: opt(num({ min: 0, max: MAX_BEAT, description: 'From this clip beat' })),
      end: opt(num({ min: 0, max: MAX_BEAT, description: 'Up to this clip beat' })),
    }),
    undo: 'none',
    unqueued: true,
    label: 'Read drum hits',
    run: ({ song }, a) => ({ notes: drumNotes(song, a.clipId, a.start, a.end) }),
  }),
  defineCommand({
    name: 'drums.fromTrack',
    description:
      'Write a whole drum part to a recording in one call; it listens by itself: kick on the ' +
      'accents, snare on the backbeat, hats (ride when loud), rests in the pauses, a crash after ' +
      'them, a fill before a change. style: follow (default, kick doubles the riff), ' +
      'half-time (snare on 3, heavier), driving (kick on every beat). intensity 1-3 (default ' +
      '2); fills false = none. feel player = on the playing, not the grid (default grid). First ' +
      'drum track; newTrack: true = a new one.',
    args: obj({
      ...fromTrack,
      targetTrackId: opt(trackId),
      style: opt(oneOf(DRUM_STYLES)),
      intensity: opt(int({ min: 1, max: 3, description: 'Quiet 1, normal 2, full 3' })),
      fills: opt(bool()),
      feel: opt(oneOf(DRUM_FEELS)),
    }),
    undo: 'yes',
    label: 'Write drums',
    alreadyRunning: 'These drums are already being written: wait a moment',
    run: (ctx, a) => drumsFromTrack(ctx, a),
  }),
  defineCommand({
    name: 'drums.fromRecord',
    description:
      'Hear the drums of a record and write them as one clip of notes in the bars of the song. ' +
      'link = a YouTube link, or path = a sound file. Takes under a minute, the same record ' +
      'again a second. To put a reading right, call again with instead: its clipId, and bpm ' +
      '(half or twice, when the tempo is wrong) or shift (when the bar starts on another beat). ' +
      "An empty song takes the record's tempo, another keeps its own.",
    args: obj({
      link: opt(str({ maxLength: 4096, description: 'Link to a YouTube video' })),
      path: opt(str({ maxLength: 4096, description: 'Full path of a sound file' })),
      start: opt(num({ min: 0, max: MAX_SECONDS, description: 'Read from this second on' })),
      end: opt(num({ min: 1, max: MAX_SECONDS, description: 'Read up to this second' })),
      bpm: opt(num({ ...TEMPO, description: 'About how fast it is, when it was counted wrong' })),
      shift: opt(int({ min: -16, max: 16, description: 'The bar starts this many beats later' })),
      feel: opt(oneOf(RECORD_FEELS)),
      tempo: opt(oneOf(['song', 'record'] as const)),
      at: opt(beat('Start of a bar in the song (default 0)')),
      targetTrackId: opt(trackId),
      newTrack: opt(bool({ description: 'Always a new track' })),
      replace: opt(bool({ description: 'Write over clips already there (default false)' })),
      instead: opt(str({ description: 'The clipId of an earlier reading: this takes its place' })),
    }),
    // Not 'yes': it reads beside the queue and makes its one undo step itself.
    undo: 'none',
    unqueued: true,
    label: 'Drums from a record',
    alreadyRunning: 'This record is already being read: wait a moment',
    run: (ctx, a) => drumsFromRecord(ctx, a),
  }),
  defineCommand({
    name: 'drums.stopReading',
    description: 'Stop the reading of a record that drums.fromRecord started.',
    args: obj({}),
    undo: 'none',
    unqueued: true,
    label: 'Stop reading',
    tool: false,
    run: ({ core }) => ({ stopped: core.records.stop() }),
  }),
  defineCommand({
    name: 'bass.fromTrack',
    description:
      'Write a whole bass line to a recording in one call; it reads each played note. style: ' +
      'bassist (default, the riff an octave down with small changes), riff (note for note), ' +
      'roots (a long note per chord), follow, eighths. sound: both (default: finger and pick), ' +
      'finger, pick, dirt, pluck, fuzz. feel grid = on the beats. Audio on the BASS track (made ' +
      'if missing); the same span again adds a take when the notes differ; newTrack: a new track.',
    args: obj({
      ...fromTrack,
      targetTrackId: opt(trackId),
      style: opt(oneOf(BASS_STYLES)),
      sound: opt(oneOf(BASS_SOUNDS)),
      transpose: opt(
        int({
          min: -36,
          max: 12,
          description: 'Semitones from the recording (left out: an octave down, a high phrase two)',
        }),
      ),
      feel: opt(oneOf(DRUM_FEELS)),
    }),
    undo: 'yes',
    label: 'Write bass',
    alreadyRunning: 'This bass is already being written: wait a moment',
    run: (ctx, a) => bassFromTrack(ctx, a),
  }),
  defineCommand({
    name: 'bass.notes',
    description:
      'The notes of a written bass clip (beats from the clip start), to change some and send ' +
      'them back with bass_write.',
    args: obj({ clipId }),
    undo: 'none',
    unqueued: true,
    label: 'Read bass notes',
    run: (ctx, a) => bassNotes(ctx, a.clipId),
  }),
  defineCommand({
    name: 'bass.write',
    description:
      'Render bass notes as audio. With clipId (a written bass): a new take of that clip. ' +
      'Without: a new clip at start on trackId or the BASS track. One voice: a note ends where ' +
      'the next begins.',
    args: obj({
      notes: arr(bassNote, { minItems: 1, maxItems: 5000 }),
      start: opt(beat()),
      trackId: opt(trackId),
      clipId: opt(clipId),
      takeId: opt(str({ description: 'Refuse when the clip plays another take than this one' })),
      sound: opt(oneOf(BASS_SOUNDS)),
    }),
    undo: 'yes',
    label: 'Change bass',
    run: (ctx, a) => bassWrite(ctx, a),
  }),
];
