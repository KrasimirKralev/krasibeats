// drums.fromRecord on a draft song (contract: docs/api.md): the drums of a record as one clip of notes.
import type { CommandContext } from '../commands/registry.ts';
import { UserError } from '../errors.ts';
import { unlessStopped } from '../import/record-reader.ts';
import type { HeardDrums, RecordReader, RecordSource } from '../import/record-reader.ts';
import { videoIn } from '../import/video-in.ts';
import { placeClip } from '../model/clip-core.ts';
import { newId } from '../model/ids.ts';
import { checkEnds, MAX_BEAT, TEMPO } from '../model/limits.ts';
import { clipEnd, findDrumClip } from '../model/lookup.ts';
import { beatsPerBar, EPS } from '../model/time.ts';
import { setTempo } from '../model/track-ops.ts';
import type { Beats, DrumClip, Song, Track } from '../model/types.ts';
import { drumsOfRecord, UNSURE } from './drums-of-record.ts';
import type { DrumsOfRecord, RecordFeel } from './drums-of-record.ts';
import type { TimeSig } from './record-meter.ts';
import { barsWord, checkNewTrack, clearSpan, drumTarget, onNewTrack } from './parts.ts';

export interface DrumsFromRecordArgs {
  link?: string;
  path?: string;
  start?: number;
  end?: number;
  bpm?: number;
  shift?: number;
  feel?: RecordFeel;
  tempo?: 'song' | 'record';
  at?: Beats;
  targetTrackId?: string;
  newTrack?: boolean;
  replace?: boolean;
  /** The clip of an earlier reading: this one takes its place. */
  instead?: string;
}

export interface DrumsFromRecordResult {
  trackId: string;
  clipId: string;
  title: string;
  notes: number;
  bars: number;
  /** Quarter notes a minute on the record. */
  bpm: number;
  /** 0 to 1: how sure the tempo and the start of the bar are. */
  sure: number;
  /** Where bar 1 of the clip is on the record, in seconds; below 0 when it began before. */
  start: number;
  /** The time signature the drums fit, when they do not fit the one of the song. */
  seemsIn?: TimeSig;
  summary: string;
}

function sourceOf({ link, path }: DrumsFromRecordArgs): RecordSource {
  if ((link === undefined) === (path === undefined)) {
    throw new UserError('Give a link or the path of a sound file, one of the two');
  }
  if (path !== undefined) return { path };
  const video = videoIn(link!);
  if (video === null) throw new UserError('This is not a link to a YouTube video');
  return { video };
}

/**
 * The track that was named, else the first drum track that is free there, else a new one. `wanted`
 * is asked before the others.
 */
function target(
  song: Song,
  args: DrumsFromRecordArgs,
  start: Beats,
  end: Beats,
  wanted?: Track,
): [Track, boolean] {
  const { targetTrackId, newTrack, replace } = args;
  if (targetTrackId !== undefined || newTrack || replace) {
    const track = drumTarget(song, targetTrackId, newTrack);
    clearSpan(song, track, { start, end }, replace);
    return [track, newTrack ?? false];
  }
  const free = (t: Track) =>
    t.kind === 'drums' && !t.clips.some((c) => c.start < end - EPS && clipEnd(c) > start + EPS);
  const track = wanted && free(wanted) ? wanted : song.tracks.find(free);
  return track ? [track, false] : [drumTarget(song, undefined, true), true];
}

/** Takes the clip of an earlier reading out; where it was. */
function takeOut(song: Song, clipId: string): { track: Track; start: Beats } {
  const { track, clip } = findDrumClip(song, clipId);
  track.clips = track.clips.filter((c) => c !== clip);
  return { track, start: clip.start };
}

function land(song: Song, part: DrumsOfRecord, title: string, args: DrumsFromRecordArgs) {
  const earlier = args.instead === undefined ? undefined : takeOut(song, args.instead);
  const at = args.at ?? earlier?.start ?? 0;
  if (at + part.length > MAX_BEAT) throw new UserError('That is too far into the song');
  const empty = song.tracks.every((t) => t.clips.length === 0);
  const takesTempo = args.tempo === undefined ? empty : args.tempo === 'record';
  if (takesTempo) setTempo(song, Math.max(TEMPO.min, Math.min(TEMPO.max, part.tempo)));
  const [track, isNew] = target(song, args, at, at + part.length, earlier?.track);
  const clip: DrumClip = {
    id: newId('clip'),
    kind: 'drums',
    name: title || track.name,
    start: at,
    length: part.length,
    notes: part.notes.map((note) => ({ id: newId('note'), ...note })),
  };
  placeClip(track, clip, song.tempo);
  return { track, clip, isNew, takesTempo };
}

/** Why the bars of what was heard could not be counted. */
function whyNoBars({ hits }: HeardDrums, bpm: number | undefined): string {
  if (hits.length === 0) return 'There are no drums in it';
  if (bpm !== undefined) return `Its drums cannot be counted at ${bpm} bpm`;
  return 'There are too few drums in it to count its bars: read a longer part';
}

const clock = (seconds: number) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export async function drumsFromRecord(
  ctx: CommandContext,
  args: DrumsFromRecordArgs,
): Promise<DrumsFromRecordResult> {
  const { core, song, songDir } = ctx;
  core.refuseWhileRecording();
  checkNewTrack(args);
  const source = sourceOf(args);
  if (args.end !== undefined && args.end <= (args.start ?? 0)) {
    throw new UserError('end must be after start');
  }
  // A wrong track or clip is told at once, not after the reading.
  if (args.targetTrackId !== undefined) drumTarget(song, args.targetTrackId);
  if (args.instead !== undefined) {
    if (args.targetTrackId !== undefined || args.newTrack || args.replace) {
      throw new UserError('With instead leave targetTrackId, newTrack and replace out');
    }
    findDrumClip(song, args.instead);
  }
  const { start = 0, end, bpm, shift = 0 } = args;
  const ffmpeg = await core.requireFfmpeg('Reading a record');
  /** Null when the song got another time signature meanwhile, which is meant for this record too. */
  const write = async (read: RecordReader['read'], signal: AbortSignal) => {
    const { timeSig } = core.songDir === songDir ? core.song : song;
    const count = { timeSig, bpm };
    const heard = await read({ source, start, end, count }, { ffmpeg });
    const { title, hits, bars, seemsIn, withoutHelper } = heard;
    const others = () =>
      core.songDir === songDir && core.song.timeSig.join('/') !== timeSig.join('/');
    if (!bars && others()) return null;
    if (!bars) throw new UserError(whyNoBars(heard, bpm));
    const first = (((bars.first + shift) % bars.perBar) + bars.perBar) % bars.perBar;
    const part = drumsOfRecord(hits, { ...bars, first }, args.feel)!;
    const landing = core.queue.run(() => {
      signal.throwIfAborted();
      if (core.songDir !== songDir) {
        throw new UserError('Another song was opened meanwhile, so no drums were written');
      }
      core.refuseWhileRecording();
      if (others()) return null;
      const landed = core.applyInternalEdit(
        'Drums from a record',
        (draft) => {
          const made = land(draft, part, title, args);
          checkEnds(draft);
          return made;
        },
        ctx.group,
      );
      return { ...landed, title, bars, seemsIn, withoutHelper, part, timeSig };
    });
    return await unlessStopped(landing, signal);
  };
  const written = await core.records.job(async (read, signal) => {
    // What was heard is kept, so another time signature only has its bars counted again.
    for (;;) {
      const done = await write(read, signal);
      if (done) return done;
    }
  });
  const { track, clip, isNew, takesTempo, title, bars, seemsIn, part, timeSig } = written;
  const from = start + part.start;
  const notes = clip.notes.length;
  // A correction is the user's own word for it.
  const sure = bpm === undefined && shift === 0 ? bars.sure : 1;
  const { tempo } = core.song;
  const nowToo = tempo === part.tempo ? 'and so does the song now' : `the song now at ${tempo}`;
  const words = [
    `The drums of ${title || 'the record'}: ${notes} hits in ` +
      `${barsWord(clip.start, clip.start + clip.length, timeSig)}${onNewTrack(isNew, track)}`,
    `The record runs at ${part.steady ? '' : 'about '}${part.tempo} bpm` +
      `, ${takesTempo ? nowToo : `the song stays at ${tempo}`}`,
    from < 0
      ? 'Its first bar with drums begins before the record does'
      : `Its first bar with drums starts at ${clock(from)}`,
  ];
  if (seemsIn) {
    const meter = seemsIn.join('/');
    words.push(
      `Its drums do not fit bars of ${timeSig.join('/')} but those of ${meter}: ` +
        `set the song to ${meter} and read it again`,
    );
  } else if (sure < UNSURE) {
    words.push(
      'The tempo or the start of the bar may be wrong: half or twice the tempo, or a bar that ' +
        'starts a beat later, takes a second',
    );
  }
  if (written.withoutHelper && bpm === undefined && shift === 0) {
    words.push(
      'The file that finds the first beat of the bar could not be downloaded: with it, reading ' +
        'the record again later may do better',
    );
  }
  return {
    trackId: track.id,
    clipId: clip.id,
    title,
    notes,
    bars: Math.round(clip.length / beatsPerBar(timeSig)),
    bpm: part.tempo,
    sure: Math.round(sure * 100) / 100,
    start: Math.round(from * 100) / 100,
    ...(seemsIn && { seemsIn }),
    summary: `${words.join('. ')}.`,
  };
}
