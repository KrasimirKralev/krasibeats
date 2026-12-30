// audio.import: the files are decoded beside the command queue (a long one must not hold up stop
// or play), then all their clips land in one undo step.
import { unlink } from 'node:fs/promises';
import { basename } from 'node:path';
import type { CommandContext } from '../commands/registry.ts';
import type { Core } from '../core.ts';
import { UserError } from '../errors.ts';
import { newId } from '../model/ids.ts';
import { clipEnd, findTrack } from '../model/lookup.ts';
import { takePath } from '../model/paths.ts';
import { EPS, secondsToBeats } from '../model/time.ts';
import { addTrack, freeName } from '../model/track-ops.ts';
import type { AudioClip, Beats, Song, Track } from '../model/types.ts';
import { decodeAudioFile } from './audio-files.ts';
import type { AudioFile } from './audio-files.ts';

export interface AudioImportArgs {
  paths: string[];
  trackId?: string;
  at?: Beats;
}

export interface AudioImportResult {
  clips: { clipId: string; trackId: string; name: string; seconds: number }[];
  skipped: { path: string; why: string }[];
  note?: string;
}

function clipOf(sound: AudioFile, start: Beats, tempo: number): AudioClip {
  return {
    id: newId('clip'),
    kind: 'audio',
    name: sound.name,
    start,
    length: secondsToBeats(sound.seconds, tempo),
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: newId('take'), file: sound.file, offset: 0 }],
    activeTake: 0,
  };
}

/** Why the clip cannot go on the track it was meant for; null when it can. */
function whyNotOn(target: Track, clip: AudioClip): string | null {
  if (target.kind !== 'audio') return `${target.name} is a drum track`;
  const taken = target.clips.some(
    (c) => c.start < clipEnd(clip) - EPS && clipEnd(c) > clip.start + EPS,
  );
  return taken ? `${target.name} already plays there` : null;
}

/**
 * One sound goes on the track it was meant for when its place there is free. Else each gets a new
 * track of its own, below that track or at the bottom: a clip that is there is never cut.
 */
function land(song: Song, sounds: AudioFile[], args: AudioImportArgs) {
  const target = args.trackId === undefined ? undefined : findTrack(song, args.trackId);
  const clips = sounds.map((s) => clipOf(s, args.at ?? 0, song.tempo));
  const placed = (track: Track, i: number) => {
    track.clips.push(clips[i]!);
    const { name, seconds } = sounds[i]!;
    return { clipId: clips[i]!.id, trackId: track.id, name, seconds };
  };
  let note: string | undefined;
  if (target && clips.length > 1) note = 'Each file is on a new track of its own';
  else if (target) {
    const why = whyNotOn(target, clips[0]!);
    if (!why) return { clips: [placed(target, 0)] };
    note = `${why}, so the file is on a new track`;
  }
  const first = target ? song.tracks.indexOf(target) + 1 : song.tracks.length;
  const place = target?.groupId === undefined ? {} : { groupId: target.groupId };
  return {
    clips: sounds.map((sound, i) => {
      const name = freeName(song, sound.name);
      const id = addTrack(song, { kind: 'audio', name, index: first + i, ...place });
      return placed(findTrack(song, id), i);
    }),
    ...(note ? { note } : {}),
  };
}

const plays = (core: Core, file: string) =>
  core.song.tracks.some((t) =>
    t.clips.some((c) => c.kind === 'audio' && c.takes.some((take) => take.file === file)),
  );

export async function importAudio(
  ctx: CommandContext,
  args: AudioImportArgs,
): Promise<AudioImportResult> {
  const { core, song, songDir } = ctx;
  core.refuseWhileRecording();
  // A wrong track is told at once, not after a long file was read.
  if (args.trackId !== undefined) findTrack(song, args.trackId);
  const ffmpeg = await core.requireFfmpeg('Importing audio');
  const sounds: AudioFile[] = [];
  const skipped: AudioImportResult['skipped'] = [];
  try {
    for (const path of args.paths) {
      const { sampleRate } = song;
      const read = await decodeAudioFile(path, { ffmpeg, songDir, sampleRate, now: core.now() });
      if ('why' in read) skipped.push({ path, why: read.why });
      else sounds.push(read);
    }
    const [first] = skipped;
    if (sounds.length === 0 && first) {
      throw new UserError(`Could not import ${basename(first.path)}: ${first.why}`);
    }
    const landed = await core.queue.run(() => {
      if (core.songDir !== songDir) {
        throw new UserError('Another song was opened meanwhile, so nothing was imported');
      }
      core.refuseWhileRecording();
      return core.applyInternalEdit(
        'Import audio',
        (draft) => land(draft, sounds, args),
        ctx.group,
      );
    });
    return { clips: landed.clips, skipped, ...(landed.note ? { note: landed.note } : {}) };
  } catch (error) {
    // Copies the song never came to name are nobody's.
    for (const { file } of sounds) {
      if (core.songDir === songDir && plays(core, file)) continue;
      await unlink(takePath(songDir, file)).catch(() => {});
    }
    throw error;
  }
}
