// Joins clips into one new take: mixes each clip's active take at its position into a float WAV.
// Gains and inner fades are baked in; the outer fades stay clip fades (the caller keeps them).
import { randomBytes } from 'node:crypto';
import { rename, unlink } from 'node:fs/promises';
import { log } from '../log.ts';
import { takePath } from '../model/paths.ts';
import type { AudioClip } from '../model/types.ts';
import { FloatWavWriter, readWavFrames, readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

export interface ConsolidateInput {
  songDir: string;
  tempo: number;
  /** The song rate; the new file is written at it. */
  sampleRate: number;
  /** One track's clips, sorted by start, not overlapping. */
  clips: AudioClip[];
  /** Absolute path of the WAV to write. */
  outFile: string;
}

export interface ConsolidateResult {
  frames: number;
  channels: number;
  seconds: number;
}

/** Output frames mixed per pass, so memory stays bounded for long clips. */
const BLOCK_FRAMES = 65536;

interface Source {
  path: string;
  /** null when the take file is missing or unreadable: it plays as silence. */
  info: WavInfo | null;
  /** Output frame where the clip starts. */
  startFrame: number;
  /** Clip length in output frames. */
  frames: number;
  /** Seconds into the file at the clip start. */
  offset: number;
  gain: number;
  /** Baked fades in output frames (0 = none). */
  fadeInFrames: number;
  fadeOutFrames: number;
}

export async function consolidateClips(input: ConsolidateInput): Promise<ConsolidateResult> {
  const { songDir, tempo, sampleRate, clips, outFile } = input;
  const first = clips[0];
  if (!first) throw new Error('No clips to consolidate');
  const spanEnd = Math.max(...clips.map((clip) => clip.start + clip.length));
  const toFrames = (beats: number) => Math.round(((beats * 60) / tempo) * sampleRate);
  const total = Math.max(0, toFrames(spanEnd - first.start));

  const sources: Source[] = [];
  for (const [index, clip] of clips.entries()) {
    const take = clip.takes[clip.activeTake] ?? clip.takes[0];
    const path = take ? takePath(songDir, take.file) : '';
    let info: WavInfo | null = null;
    if (take) {
      try {
        info = await readWavInfo(path);
      } catch (error) {
        log.warn(`Join: take ${take.file} cannot be read, it becomes silence`, error);
      }
    }
    const startFrame = toFrames(clip.start - first.start);
    sources.push({
      path,
      info,
      startFrame,
      frames: Math.min(toFrames(clip.length), total - startFrame),
      offset: take?.offset ?? 0,
      gain: 10 ** (clip.gain / 20),
      fadeInFrames: index > 0 ? Math.round(clip.fadeIn * sampleRate) : 0,
      fadeOutFrames: index < clips.length - 1 ? Math.round(clip.fadeOut * sampleRate) : 0,
    });
  }
  const channels = sources.some((source) => (source.info?.channels ?? 1) >= 2) ? 2 : 1;

  // Written beside the target and renamed, so a referenced file is never half written.
  const temp = `${outFile}.tmp-${randomBytes(4).toString('hex')}`;
  const writer = await FloatWavWriter.create(temp, channels, sampleRate);
  try {
    for (let blockStart = 0; blockStart < total; blockStart += BLOCK_FRAMES) {
      const blockFrames = Math.min(BLOCK_FRAMES, total - blockStart);
      const out = Array.from({ length: channels }, () => new Float32Array(blockFrames));
      for (const source of sources) await mixInto(out, blockStart, blockFrames, source, sampleRate);
      await writer.write(out, blockFrames);
    }
    await writer.close();
    await rename(temp, outFile);
  } catch (error) {
    await writer.close().catch(() => {});
    await unlink(temp).catch(() => {});
    throw error;
  }
  return { frames: total, channels, seconds: total / sampleRate };
}

async function mixInto(
  out: Float32Array[],
  blockStart: number,
  blockFrames: number,
  source: Source,
  rate: number,
): Promise<void> {
  if (!source.info) return;
  const j0 = Math.max(blockStart, source.startFrame) - source.startFrame;
  const clipEnd = source.startFrame + source.frames;
  const j1 = Math.min(blockStart + blockFrames, clipEnd) - source.startFrame;
  if (j1 <= j0) return;
  const count = j1 - j0;
  const input = await readSource(source, source.info, j0, count, rate);
  const outBase = source.startFrame + j0 - blockStart;
  for (let k = 0; k < count; k++) {
    const j = j0 + k;
    let env = source.gain;
    if (j < source.fadeInFrames) env *= j / source.fadeInFrames;
    if (j >= source.frames - source.fadeOutFrames) {
      env *= (source.frames - j) / source.fadeOutFrames;
    }
    if (env === 0) continue;
    for (let c = 0; c < out.length; c++) {
      const target = out[c]!;
      const from = input[Math.min(c, input.length - 1)]!;
      target[outBase + k] = target[outBase + k]! + from[k]! * env;
    }
  }
}

/** Clip frames [j0, j0+count) of the take at the output rate, at most two channels. */
async function readSource(
  source: Source,
  info: WavInfo,
  j0: number,
  count: number,
  rate: number,
): Promise<Float32Array[]> {
  if (info.sampleRate === rate) {
    // Same rate: whole samples (a sub-sample offset rounds), no interpolation smear.
    const firstFrame = Math.round(source.offset * rate) + j0;
    return (await readWavFrames(source.path, info, firstFrame, count)).slice(0, 2);
  }
  const ratio = info.sampleRate / rate;
  const base = source.offset * info.sampleRate;
  const firstFrame = Math.floor(base + j0 * ratio);
  const lastFrame = Math.floor(base + (j0 + count - 1) * ratio) + 1;
  const raw = await readWavFrames(source.path, info, firstFrame, lastFrame - firstFrame + 1);
  return raw.slice(0, 2).map((channel) => {
    const resampled = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const x = base + (j0 + k) * ratio - firstFrame;
      const i = Math.floor(x);
      const frac = x - i;
      resampled[k] = channel[i]! * (1 - frac) + (channel[i + 1] ?? 0) * frac;
    }
    return resampled;
  });
}
