// track.consolidate: several tracks become one. Where their clips cannot go on one track as they
// are, the engine renders the tracks alone, as they leave their faders, and what they play becomes
// one float WAV in the song's audio folder.
import { randomBytes } from 'node:crypto';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { checkRecordings, freeJoinedFile } from '../audio/joined.ts';
import { FloatWavWriter, forEachWavBlock, readWavFrames, readWavInfo } from '../audio/wav.ts';
import type { WavInfo } from '../audio/wav.ts';
import type { CommandContext } from '../commands/registry.ts';
import type { Core } from '../core.ts';
import { UserError } from '../errors.ts';
import { paramOf, planOneTrack, working } from '../model/one-track.ts';
import type { OneTrackPlan, Stretch } from '../model/one-track.ts';
import { makeOneTrack } from '../model/one-track-ops.ts';
import type { Recorded } from '../model/one-track-ops.ts';
import { resolveInside, takePath } from '../model/paths.ts';
import { beatsToSeconds, EPS, fileStamp, GRIDS, secondsToBeats } from '../model/time.ts';
import type { Effect, Song, Track } from '../model/types.ts';
import { keepVersion } from '../store/versions.ts';
import { onlyTracks } from './only-tracks.ts';
import { renderWav } from './render.ts';
import type { ExportJob } from './render.ts';

/** A tail ends where the sound is under -90 dB for good. */
const SILENT = 10 ** (-90 / 20);
/** What a sound a good deal over full scale has to lose to get there. */
const FALL_DB = 102;
/** Seconds that a drum rings after its hit, and that everything else gets at least. */
const DRUM_TAIL = 3;
const TAIL = 1;
/** How often a longer tail is tried. */
const ROUNDS = 3;
/** A WAV file ends at 4 GB: with two channels of 4 bytes that is 3 hours at 48 kHz. */
const MAX_FRAMES = 2 ** 29 - 2 ** 10;
const BLOCK_FRAMES = 65536;

const secondsOf = (delay: Effect): number => paramOf(delay, 'time') / 1000;

/** About how long an effect goes on by itself. Only a guess: the recording is looked at. */
function ringing(effect: Effect): number {
  const falling = (perRound: number, seconds: number) =>
    (Math.ceil(FALL_DB / (-20 * Math.log10(perRound))) + 1) * seconds;
  if (effect.type === 'delay') {
    return falling(Math.max(0.01, paramOf(effect, 'feedback') / 100), secondsOf(effect));
  }
  // The longest comb of the reverb, and what it keeps of the sound each time round.
  if (effect.type === 'reverb') return falling(0.7 + 0.0028 * paramOf(effect, 'size'), 0.037);
  return 0;
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

interface Rendered {
  info: WavInfo;
  /** Where each stretch is silent: at the end of its clips, or later. */
  ends: number[];
}

/** For each stretch the frame after the last one that is heard, before the next stretch begins. */
async function findEnds(render: string, info: WavInfo, stretches: Stretch[], tempo: number) {
  const frameOf = (beat: number) => Math.round(beatsToSeconds(beat, tempo) * info.sampleRate);
  const nexts = [...stretches.slice(1).map(({ from }) => frameOf(from)), info.frames];
  const ends = stretches.map(({ to }) => frameOf(to));
  let heard = false;
  let at = 0;
  await forEachWavBlock(render, info, BLOCK_FRAMES, (channels, frames, first) => {
    for (let i = 0; i < frames; i++) {
      if (!channels.some((samples) => Math.abs(samples[i]!) >= SILENT)) continue;
      heard = true;
      while (first + i >= nexts[at]!) at += 1;
      ends[at] = Math.max(ends[at]!, first + i + 1);
    }
  });
  if (!heard) throw new UserError('Nothing is heard on these tracks, so they stay as they are');
  return ends;
}

/** Renders the tracks from the start of the song until the last of them has rung out. */
async function renderWhole(
  job: ExportJob,
  { playing, reverbInside, stretches }: OneTrackPlan,
  render: string,
): Promise<Rendered> {
  const { reverb, tempo } = job.song;
  const bus = reverbInside ? working(reverb.effects) : [];
  const chains = playing.map((track) => [...working(track.effects), ...bus]);
  // A delay is silent between its echoes.
  const delays = chains.flat().filter((effect) => effect.type === 'delay');
  const pause = Math.max(TAIL, ...delays.map(secondsOf));
  const drums = playing.some((track) => track.kind === 'drums');
  let tail = pause + (drums ? DRUM_TAIL : 0);
  tail += Math.max(...chains.map((chain) => sum(chain.map(ringing))));
  const last = stretches.at(-1)!.to;
  for (let round = 1; ; round++) {
    const to = last + secondsToBeats(tail, tempo);
    if (beatsToSeconds(to, tempo) * job.song.sampleRate > MAX_FRAMES) {
      throw new UserError('These tracks end too late in the song to be recorded into one file');
    }
    await renderWav(job, { from: 0, to }, render, { float: true });
    const info = await readWavInfo(render);
    const ends = await findEnds(render, info, stretches, tempo);
    const silent = info.frames - ends.at(-1)! >= pause * info.sampleRate;
    if (silent || round === ROUNDS) return { info, ends };
    tail *= 2;
  }
}

/** The stretches with their tails: up to the next 1/16, and never into the next stretch. */
function withTails(stretches: Stretch[], { info, ends }: Rendered, tempo: number): Stretch[] {
  const beatOf = (frame: number) => secondsToBeats(frame / info.sampleRate, tempo);
  const grid = GRIDS['1/16'];
  return stretches.map(({ from, to }, i) => {
    const end = beatOf(ends[i]!);
    // Half a frame: the end of the clips, which is no whole one.
    if (end - to < beatOf(0.6)) return { from, to };
    const limit = stretches[i + 1]?.from ?? beatOf(info.frames);
    return { from, to: Math.min(limit, Math.ceil(end / grid - EPS) * grid) };
  });
}

/** Copies the frames from `first` to `last` into a new recording of the song. */
async function cutOut(
  render: string,
  info: WavInfo,
  [first, last]: [number, number],
  target: string,
): Promise<void> {
  // Beside its place and then moved: a file that a song names is never half written.
  const temp = `${target}.tmp-${randomBytes(4).toString('hex')}`;
  try {
    const writer = await FloatWavWriter.create(temp, info.channels, info.sampleRate);
    try {
      for (let at = first; at < last; at += BLOCK_FRAMES) {
        const count = Math.min(BLOCK_FRAMES, last - at);
        await writer.write(await readWavFrames(render, info, at, count), count);
      }
    } finally {
      await writer.close();
    }
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** Records what the tracks of the plan play into audio/<name>-joined-<stamp>.wav. */
async function record(
  job: ExportJob,
  give: (song: Song) => void,
  plan: OneTrackPlan,
  name: string,
): Promise<Recorded> {
  const { song, songDir } = job;
  const now = new Date(job.now);
  const exports = join(songDir, 'exports');
  await mkdir(exports, { recursive: true });
  const hidden = `.render-${fileStamp(now)}-${randomBytes(3).toString('hex')}.wav`;
  const render = resolveInside(exports, hidden);
  const ids = plan.playing.map((track: Track) => track.id);
  try {
    give(onlyTracks(song, ids, { reverb: plan.reverbInside }));
    const rendered = await renderWhole(job, plan, render);
    const { info } = rendered;
    const stretches = withTails(plan.stretches, rendered, song.tempo);
    const frameAt = (beat: number) => beatsToSeconds(beat, song.tempo) * info.sampleRate;
    const first = Math.floor(frameAt(stretches[0]!.from));
    const last = Math.min(info.frames, Math.ceil(frameAt(stretches.at(-1)!.to)));
    const file = await freeJoinedFile(songDir, name, now);
    await cutOut(render, info, [first, last], takePath(songDir, file));
    // The file begins on a whole frame of the song: all of it is played where it was rendered.
    return { file, start: first / info.sampleRate, stretches };
  } finally {
    await unlink(render).catch(() => {});
  }
}

export interface OneTrackArgs {
  trackIds: string[];
  name?: string;
}

export interface OneTrackResult {
  trackId: string;
  how: OneTrackPlan['how'];
  reverbInside: boolean;
}

/** One undo step; a song that is another one by now, in what they sound like, stays as it is. */
function land(
  { core, songDir, group }: CommandContext,
  { trackIds, name }: OneTrackArgs,
  asked: OneTrackPlan,
  recorded?: Recorded,
): Promise<OneTrackResult> {
  const { how, reverbInside, sound } = asked;
  const planOf = (song: Song): OneTrackPlan => {
    const plan = planOneTrack(song, trackIds);
    if (plan.sound !== sound) {
      throw new UserError('The tracks were changed meanwhile, so they stay as they are');
    }
    return plan;
  };
  return core.queue.run(async () => {
    if (core.songDir !== songDir) {
      throw new UserError('Another song was opened meanwhile, so nothing was changed');
    }
    core.refuseWhileRecording();
    planOf(core.song);
    // Faders, effects and drum hits go into the recording: somebody will want them back tomorrow.
    if (recorded) await keepVersion(songDir, core.song, core.now());
    const edit = (draft: Song) => makeOneTrack(draft, planOf(draft), { name, recorded });
    const trackId = core.applyInternalEdit('Make one track', edit, group);
    return { trackId, how, reverbInside };
  });
}

const plays = (core: Core, file: string): boolean =>
  core.song.tracks.some((track) =>
    track.clips.some((clip) => clip.kind === 'audio' && clip.takes.some((t) => t.file === file)),
  );

const REFUSALS = {
  duringTake: 'Stop recording first',
  meanwhile: 'Wait until the one track is made',
};

export async function consolidateTracks(
  ctx: CommandContext,
  args: OneTrackArgs,
): Promise<OneTrackResult> {
  const { core } = ctx;
  core.refuseWhileRecording();
  const asked = planOneTrack(ctx.song, args.trackIds);
  if (asked.how === 'clips') return land(ctx, args, asked);
  return core.runExport(async (job) => {
    const plan = planOneTrack(job.song, args.trackIds);
    const clips = plan.playing.flatMap((track) => track.clips);
    await checkRecordings(job.songDir, clips, 'The tracks stay as they are');
    const name = args.name ?? plan.name;
    const recorded = await core.lendEngine((give) => record(job, give, plan, name));
    try {
      return await land(ctx, args, plan, recorded);
    } catch (error) {
      // A recording that the song never came to name is nobody's.
      if (core.songDir !== job.songDir || !plays(core, recorded.file)) {
        await unlink(takePath(job.songDir, recorded.file)).catch(() => {});
      }
      throw error;
    }
  }, REFUSALS);
}
