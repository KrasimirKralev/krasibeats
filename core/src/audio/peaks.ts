// Waveform peaks for the screen: [min, max] of the mono mix per 256 frames, as Int8 (x127).
// Cached next to the WAV in `<file>.peaks`, keyed by the WAV's size and mtime (takes grow).
import { randomBytes } from 'node:crypto';
import { open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { log } from '../log.ts';
import { forEachWavBlock, readWavInfo } from './wav.ts';

export const FRAMES_PER_PEAK = 256;

export interface Peaks {
  /** [min, max] pairs per bucket, -127..127. */
  data: Int8Array;
  framesPerPeak: number;
  sampleRate: number;
  frames: number;
}

const MAGIC = 'KBPK';
const VERSION = 1;
const HEADER_BYTES = 48;
/** A multiple of FRAMES_PER_PEAK, so buckets never straddle two blocks. */
const BLOCK_FRAMES = FRAMES_PER_PEAK * 256;

function toInt8(value: number): number {
  return Math.max(-127, Math.min(127, Math.round(value * 127)));
}

export async function computePeaks(wavPath: string): Promise<Peaks> {
  const info = await readWavInfo(wavPath);
  const buckets = Math.ceil(info.frames / FRAMES_PER_PEAK);
  const data = new Int8Array(buckets * 2);
  const scale = 1 / info.channels;
  await forEachWavBlock(wavPath, info, BLOCK_FRAMES, (channels, frames, firstFrame) => {
    for (let start = 0; start < frames; start += FRAMES_PER_PEAK) {
      const end = Math.min(frames, start + FRAMES_PER_PEAK);
      let min = Infinity;
      let max = -Infinity;
      for (let f = start; f < end; f++) {
        let sum = 0;
        for (const channel of channels) sum += channel[f]!;
        const value = sum * scale;
        if (value < min) min = value;
        if (value > max) max = value;
      }
      const bucket = (firstFrame + start) / FRAMES_PER_PEAK;
      data[bucket * 2] = toInt8(min);
      data[bucket * 2 + 1] = toInt8(max);
    }
  });
  return { data, framesPerPeak: FRAMES_PER_PEAK, sampleRate: info.sampleRate, frames: info.frames };
}

interface WavStamp {
  size: number;
  mtimeMs: number;
}

function encodeCache(peaks: Peaks, stamp: WavStamp): Buffer {
  const head = Buffer.alloc(HEADER_BYTES);
  head.write(MAGIC, 0, 'ascii');
  head.writeUInt32LE(VERSION, 4);
  head.writeDoubleLE(stamp.size, 8);
  head.writeDoubleLE(stamp.mtimeMs, 16);
  head.writeUInt32LE(peaks.sampleRate, 24);
  head.writeUInt32LE(peaks.framesPerPeak, 28);
  head.writeDoubleLE(peaks.frames, 32);
  head.writeUInt32LE(peaks.data.length, 40);
  const body = Buffer.from(peaks.data.buffer, peaks.data.byteOffset, peaks.data.byteLength);
  return Buffer.concat([head, body]);
}

/** The cached peaks when the file is ours and was made from exactly this WAV, else null. */
function decodeCache(buf: Buffer, stamp: WavStamp): Peaks | null {
  if (buf.length < HEADER_BYTES || buf.toString('ascii', 0, 4) !== MAGIC) return null;
  if (buf.readUInt32LE(4) !== VERSION) return null;
  if (buf.readDoubleLE(8) !== stamp.size || buf.readDoubleLE(16) !== stamp.mtimeMs) return null;
  const framesPerPeak = buf.readUInt32LE(28);
  const frames = buf.readDoubleLE(32);
  const length = buf.readUInt32LE(40);
  if (framesPerPeak !== FRAMES_PER_PEAK) return null;
  if (length !== Math.ceil(frames / framesPerPeak) * 2 || buf.length !== HEADER_BYTES + length) {
    return null;
  }
  const data = new Int8Array(length);
  data.set(new Int8Array(buf.buffer, buf.byteOffset + HEADER_BYTES, length));
  return { data, framesPerPeak, sampleRate: buf.readUInt32LE(24), frames };
}

async function readCache(cachePath: string, stamp: WavStamp): Promise<Peaks | null> {
  try {
    return decodeCache(await readFile(cachePath), stamp);
  } catch {
    return null;
  }
}

async function writeCache(cachePath: string, bytes: Buffer): Promise<void> {
  const temp = `${cachePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    const fh = await open(temp, 'w', 0o644);
    try {
      await fh.writeFile(bytes);
    } finally {
      await fh.close();
    }
    await rename(temp, cachePath);
  } catch (error) {
    log.warn(`Could not write the peaks cache ${cachePath}`, error);
    await unlink(temp).catch(() => {});
  }
}

/** Peaks from `<wavPath>.peaks` when it matches the WAV, else computed and cached. */
export async function getPeaks(wavPath: string): Promise<Peaks> {
  // Stat before reading: if the take grows meanwhile, the cache keeps the older stamp and misses.
  const { size, mtimeMs } = await stat(wavPath);
  const stamp = { size, mtimeMs };
  const cachePath = `${wavPath}.peaks`;
  const cached = await readCache(cachePath, stamp);
  if (cached) return cached;
  const peaks = await computePeaks(wavPath);
  await writeCache(cachePath, encodeCache(peaks, stamp));
  return peaks;
}
