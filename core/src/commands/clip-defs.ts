// Clip and time-selection commands.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { consolidateClips } from '../audio/consolidate.ts';
import { normalizeClips } from '../audio/normalize.ts';
import { fileExists, readWavInfo } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import {
  consolidatedJoin,
  copyClips,
  deleteClips,
  duplicateClips,
  mergeJoin,
  moveClips,
  pasteClips,
  planJoin,
  removeTake,
  renameClip,
  setClipFades,
  setClipGain,
  setTake,
  splitClips,
  takesLostByJoin,
} from '../model/clip-ops.ts';
import type { JoinPlan } from '../model/clip-ops.ts';
import { MAX_BEAT } from '../model/limits.ts';
import { takePath } from '../model/paths.ts';
import { rangeCopy, rangeDelete, rangeDuplicate, rangeSplit } from '../model/range-ops.ts';
import { slugify } from '../model/recording.ts';
import { fileStamp } from '../model/time.ts';
import { trimWithNote } from '../model/trim.ts';
import type { AudioClip, Song } from '../model/types.ts';
import { effectForStretch, STRETCH_STYLES } from '../music/range-effect.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { beat, clipId, clipIds, name, trackId, trackIds } from './specs.ts';
import { any, arr, bool, int, num, obj, oneOf, opt } from './validate.ts';

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

const rangeArgs = {
  trackIds,
  start: beat('Selection start (beats from the song start)'),
  end: beat('Selection end (beats from the song start)'),
};
const range = obj(rangeArgs);

/** A clip to paste, its start relative to 0; the model checks it. */
const pasted = any({ jsonSchema: { type: 'object' } });

/**
 * Every recording the join would mix must be readable: the renderer plays a missing one as
 * silence, and the joined clip would no longer name the file, so bringing it back later (an
 * unplugged drive, a folder copied in part) would not bring the sound back.
 */
async function checkJoinSources(songDir: string, plan: JoinPlan): Promise<void> {
  for (const clip of plan.clips as AudioClip[]) {
    const take = clip.takes[clip.activeTake] ?? clip.takes[0];
    if (!take) continue;
    try {
      await readWavInfo(takePath(songDir, take.file));
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError(
        `The recording ${take.file} of clip ${clip.name} is missing or cannot be read. ` +
          'Nothing was joined: bring the file back, or delete that clip first',
      );
    }
  }
}

/** Mixes the clips into audio/<track>-joined-<stamp>.wav and returns that relative path. */
async function writeJoinedAudio(
  song: Song,
  songDir: string,
  plan: JoinPlan,
  now: Date,
): Promise<string> {
  await mkdir(join(songDir, 'audio'), { recursive: true });
  const base = `audio/${slugify(plan.track.name)}-joined-${fileStamp(now)}`;
  let file = `${base}.wav`;
  for (let n = 2; await fileExists(takePath(songDir, file)); n++) file = `${base}-${n}.wav`;
  await consolidateClips({
    songDir,
    tempo: song.tempo,
    sampleRate: song.sampleRate,
    clips: plan.clips as AudioClip[],
    outFile: takePath(songDir, file),
  });
  return file;
}

export const CLIP_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'clip.move',
    description:
      'Move clips by delta beats (negative = earlier); toTrackId moves them all to that track, ' +
      'rows moves each one that many tracks down. With copy the clips stay and copies go there. ' +
      'Clips underneath are overwritten. Answers how far they really moved: a clip stops at ' +
      'the song start, so check `moved` before you say it moved.',
    args: obj({
      clipIds,
      delta: num({ min: -MAX_BEAT, max: MAX_BEAT, description: 'Beats to move by' }),
      toTrackId: opt(trackId),
      rows: opt(int({ min: -1000, max: 1000, description: 'Tracks down (negative = up)' })),
      copy: opt(bool({ description: 'Leave the clips and put copies there' })),
    }),
    undo: 'yes',
    label: (a) =>
      a.copy
        ? plural(a.clipIds.length, 'Copy clip', 'Copy clips')
        : plural(a.clipIds.length, 'Move clip', 'Move clips'),
    run: ({ song }, a) => {
      const { clipIds, delta, toTrackId, rows } = a;
      const done = a.copy
        ? copyClips(song, clipIds, delta, toTrackId, rows)
        : { moved: moveClips(song, clipIds, delta, toTrackId, rows) };
      // The song start can hold a move back: say so, so nobody reports a move that did not happen.
      if (done.moved === delta) return done;
      const why = 'a clip cannot start before the song start.';
      const note = a.copy
        ? `Copied to beat 0: ${why}`
        : done.moved === 0
          ? 'Nothing moved: the clip already starts at the song start, and a clip cannot go before it.'
          : `Moved by ${done.moved} beats, not ${delta}: ${why}`;
      return { ...done, note };
    },
  }),
  defineCommand({
    name: 'clip.trim',
    description:
      "Move a clip edge ('start' or 'end') to an absolute beat; the audio stays in place. " +
      'Stops at neighbouring clips, the start also where the recording starts: `note` says so.',
    args: obj({
      clipId,
      edge: oneOf(['start', 'end']),
      to: num({ min: -MAX_BEAT, max: MAX_BEAT, description: 'New edge position in beats' }),
    }),
    undo: 'yes',
    label: 'Trim clip',
    run: ({ song }, a) => trimWithNote(song, a.clipId, a.edge, a.to),
  }),
  defineCommand({
    name: 'clip.split',
    description:
      'Split clips at a beat: the given clips, or every clip on the given tracks, or every clip ' +
      'under that beat.',
    args: obj({ at: beat(), clipIds: opt(clipIds), trackIds: opt(trackIds) }),
    undo: 'yes',
    label: 'Split',
    run: ({ song }, a) => ({ created: splitClips(song, a.at, a.clipIds, a.trackIds) }),
  }),
  defineCommand({
    name: 'clip.duplicate',
    description:
      'Duplicate clips; the copies land right after the last one. With count, repeat them that ' +
      'many times end to end (e.g. a riff 8 times), all in one undo step.',
    args: obj({
      clipIds,
      count: opt(int({ min: 1, max: 64, description: 'How many copies, end to end (default 1)' })),
    }),
    undo: 'yes',
    label: (a) => ((a.count ?? 1) > 1 ? `Repeat clips ×${a.count}` : 'Duplicate'),
    run: ({ song }, a) => ({ created: duplicateClips(song, a.clipIds, a.count ?? 1) }),
  }),
  defineCommand({
    name: 'clip.delete',
    description: 'Delete clips (their audio files stay on disk).',
    args: obj({ clipIds }),
    undo: 'yes',
    label: (a) => plural(a.clipIds.length, 'Delete clip', 'Delete clips'),
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      deleteClips(song, a.clipIds);
      return {};
    },
  }),
  defineCommand({
    name: 'clip.join',
    description:
      'Join clips on one track into one clip (renders new audio when needed). Each clip keeps ' +
      'only its playing take, unless the clips are pieces of one clip; droppedTakes counts the ' +
      'takes left out (undo brings them back).',
    args: obj({ clipIds: { ...clipIds, minItems: 2 } }),
    undo: 'yes',
    label: 'Join',
    run: async ({ song, songDir, core }, a) => {
      core.refuseWhileRecording();
      const droppedTakes = takesLostByJoin(song, a.clipIds).reduce((n, c) => n + c.lost, 0);
      const plan = planJoin(song, a.clipIds);
      const merged = mergeJoin(song, plan);
      if (merged) return { clipId: merged, droppedTakes };
      await checkJoinSources(songDir, plan);
      const file = await writeJoinedAudio(song, songDir, plan, new Date(core.now()));
      return { clipId: consolidatedJoin(song, plan, file), droppedTakes };
    },
  }),
  defineCommand({
    name: 'clip.paste',
    description:
      'Paste clips (as returned by range_copy, starts relative to 0) at a beat on a track.',
    args: obj({
      clips: arr(pasted, { minItems: 1, maxItems: 2000 }),
      trackId,
      at: beat(),
    }),
    undo: 'yes',
    label: 'Paste',
    run: ({ song }, a) => ({ created: pasteClips(song, a.clips, a.trackId, a.at) }),
  }),
  defineCommand({
    name: 'clip.setTake',
    description: 'Choose which take a clip plays (0 = first take).',
    args: obj({ clipId, take: int({ min: 0, description: 'Take index, 0-based' }) }),
    undo: 'yes',
    label: 'Switch take',
    run: ({ song }, a) => {
      setTake(song, a.clipId, a.take);
      return {};
    },
  }),
  defineCommand({
    name: 'clip.removeTake',
    description:
      'Take one take out of a clip (0 = first take). Its file stays on disk; the only take of a ' +
      'clip cannot be removed.',
    args: obj({ clipId, take: int({ min: 0, description: 'Take index, 0-based' }) }),
    undo: 'yes',
    label: 'Remove take',
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      removeTake(song, a.clipId, a.take);
      return {};
    },
  }),
  defineCommand({
    name: 'clip.setGain',
    description: 'Set a clip gain in dB (-60 .. +12).',
    args: obj({ clipId, db: num({ min: -60, max: 12 }) }),
    undo: 'yes',
    label: 'Change clip gain',
    run: ({ song }, a) => {
      setClipGain(song, a.clipId, a.db);
      return {};
    },
  }),
  defineCommand({
    name: 'clip.normalize',
    description:
      'Set the gain of audio clips so that the loudest peak each one plays reaches peakDb ' +
      '(default -1). A silent clip is left alone; a clip takes at most +12 dB.',
    args: obj({
      clipIds,
      peakDb: opt(num({ min: -24, max: 0, description: 'Peak to reach in dB (default -1)' })),
    }),
    undo: 'yes',
    label: 'Normalize',
    run: ({ song, songDir, core }, a) => {
      core.refuseWhileRecording();
      return normalizeClips(song, songDir, a.clipIds, a.peakDb ?? -1);
    },
  }),
  defineCommand({
    name: 'clip.setFades',
    description: 'Set fade-in and/or fade-out lengths in seconds.',
    args: obj({
      clipId,
      fadeIn: opt(num({ min: 0, max: 600, description: 'Seconds' })),
      fadeOut: opt(num({ min: 0, max: 600, description: 'Seconds' })),
    }),
    undo: 'yes',
    label: 'Change fades',
    run: ({ song }, a) => {
      setClipFades(song, a.clipId, a.fadeIn, a.fadeOut);
      return {};
    },
  }),
  defineCommand({
    name: 'clip.rename',
    description: 'Rename a clip.',
    args: obj({ clipId, name }),
    undo: 'yes',
    label: 'Rename clip',
    run: ({ song }, a) => {
      renameClip(song, a.clipId, a.name);
      return {};
    },
  }),
  defineCommand({
    name: 'range.split',
    description: 'Split clips on the given tracks at both edges of a time selection.',
    args: range,
    undo: 'yes',
    label: 'Split selection',
    run: ({ song }, a) => ({ created: rangeSplit(song, a.trackIds, a.start, a.end) }),
  }),
  defineCommand({
    name: 'range.delete',
    description: 'Delete everything inside a time selection on the given tracks (no ripple).',
    args: range,
    undo: 'yes',
    label: 'Delete selection',
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      rangeDelete(song, a.trackIds, a.start, a.end);
      return {};
    },
  }),
  defineCommand({
    name: 'range.duplicate',
    description:
      'Copy a time selection on the given tracks and place it right after the selection.',
    args: range,
    undo: 'yes',
    label: 'Duplicate selection',
    run: ({ song }, a) => ({ created: rangeDuplicate(song, a.trackIds, a.start, a.end) }),
  }),
  defineCommand({
    name: 'range.copy',
    description: 'Copy a time selection (for clip_paste); changes nothing.',
    args: range,
    undo: 'none',
    unqueued: true,
    run: ({ song }, a) => ({ clips: rangeCopy(structuredClone(song), a.trackIds, a.start, a.end) }),
  }),
  defineCommand({
    name: 'range.paste',
    description: 'Paste what range_copy gave, each part onto its track, at a beat; one undo step.',
    args: obj({
      // A track with nothing in the copied stretch has an empty part.
      clips: arr(obj({ trackId, clips: arr(pasted, { maxItems: 2000 }) }), {
        minItems: 1,
        maxItems: 500,
      }),
      at: beat(),
    }),
    undo: 'yes',
    label: 'Paste',
    // The agent has clip_paste, and its whole turn is one step anyway.
    tool: false,
    run: ({ song }, a) => {
      const parts = a.clips.filter((row) => row.clips.length > 0);
      if (parts.length === 0) throw new UserError('There is nothing in this copy to paste');
      return {
        created: parts.flatMap((row) => pasteClips(song, row.clips, row.trackId, a.at)),
      };
    },
  }),
  defineCommand({
    name: 'range.effect',
    description:
      '"An effect for the intro", "for the break", "on the last bar": an effect for one stretch ' +
      'of the song. style: radio (thin, like a small radio), echo (in time with the song), ' +
      'space (in from a big room), swell (up from nothing). Name all the parts in one call. It ' +
      'does all of it: the stretch moves to a new track right below with the same sound, and ' +
      'the effect goes there. If more is asked, do this last. Not for drum tracks. Hand on ' +
      'what text says, no more.',
    args: obj({ ...rangeArgs, style: oneOf(STRETCH_STYLES, { description: 'How it sounds' }) }),
    undo: 'yes',
    label: 'Effect for a stretch',
    run: ({ song, core }, a) => {
      core.refuseWhileRecording();
      return effectForStretch(song, a);
    },
  }),
];
