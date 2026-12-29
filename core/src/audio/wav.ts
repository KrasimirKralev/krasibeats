// WAV reading (int 8/16/24/32, float 32/64, WAVE_FORMAT_EXTENSIBLE, extra chunks), float writing,
// and header repair for takes cut short by a crash. Big files are read in blocks, never whole.
import { open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

export interface WavInfo {
  format: 'int' | 'float';
  bitsPerSample: number;
  channels: number;
  sampleRate: number;
  /** Bytes per frame (all channels). */
  blockAlign: number;
  /** Byte offset of the first sample. */
  dataOffset: number;
  /** Bytes of whole frames to read (header size, or the file size if the header is unfinished). */
  dataBytes: number;
  frames: number;
  /** The data size written in the header. */
  headerDataBytes: number;
  /** The header's data size is 0, unset or runs past the end of the file. */
  needsRepair: boolean;
  fileSize: number;
}

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

/** No sound is faster or wider: a header that says so is broken, and reading by it takes memory. */
const MAX_SAMPLE_RATE = 768_000;
const MAX_CHANNELS = 128;

export class WavError extends Error {
  override name = 'WavError';
}

async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

/** Walks the chunks; tolerant of JUNK/bext/LIST before `data` and of an unfinished data size. */
export async function readWavInfo(path: string): Promise<WavInfo> {
  const fh = await open(path, 'r');
  try {
    return await readInfoFrom(fh);
  } finally {
    await fh.close();
  }
}

async function readInfoFrom(fh: FileHandle): Promise<WavInfo> {
  const fileSize = (await fh.stat()).size;
  const head = await readAt(fh, 0, 12);
  if (head.length < 12) throw new WavError('File is too short to be a WAV');
  const riff = head.toString('ascii', 0, 4);
  if (riff === 'RF64') throw new WavError('RF64 WAV files are not supported');
  if (riff !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
    throw new WavError('Not a WAV file');
  }
  let fmt: Pick<
    WavInfo,
    'format' | 'bitsPerSample' | 'channels' | 'sampleRate' | 'blockAlign'
  > | null = null;
  let data: { offset: number; size: number } | null = null;
  let pos = 12;
  while (pos + 8 <= fileSize) {
    const chunk = await readAt(fh, pos, 8);
    if (chunk.length < 8) break;
    const id = chunk.toString('ascii', 0, 4);
    const size = chunk.readUInt32LE(4);
    const body = pos + 8;
    if (id === 'fmt ') {
      const f = await readAt(fh, body, Math.min(size, 64));
      if (f.length < 16) throw new WavError('Broken fmt chunk');
      let tag = f.readUInt16LE(0);
      if (tag === WAVE_FORMAT_EXTENSIBLE && f.length >= 26) tag = f.readUInt16LE(24);
      if (tag !== WAVE_FORMAT_PCM && tag !== WAVE_FORMAT_FLOAT) {
        throw new WavError(`Unsupported WAV format ${tag}`);
      }
      fmt = {
        format: tag === WAVE_FORMAT_FLOAT ? 'float' : 'int',
        channels: f.readUInt16LE(2),
        sampleRate: f.readUInt32LE(4),
        blockAlign: f.readUInt16LE(12),
        bitsPerSample: f.readUInt16LE(14),
      };
      const valid = fmt.format === 'float' ? [32, 64] : [8, 16, 24, 32];
      if (!valid.includes(fmt.bitsPerSample) || fmt.channels < 1) {
        throw new WavError(`Unsupported WAV sample layout (${fmt.bitsPerSample} bit)`);
      }
      if (fmt.channels > MAX_CHANNELS || fmt.sampleRate < 1 || fmt.sampleRate > MAX_SAMPLE_RATE) {
        throw new WavError(`Unsupported WAV: ${fmt.channels} channels at ${fmt.sampleRate} Hz`);
      }
      // Some writers leave blockAlign wrong; the layout decides.
      fmt.blockAlign = (fmt.bitsPerSample / 8) * fmt.channels;
    } else if (id === 'data') {
      data = { offset: body, size };
      const unfinished = size === 0 || size === 0xffffffff || body + size > fileSize;
      // An unfinished data chunk runs to the end of the file, so nothing after it can be read.
      if (unfinished || fmt) break;
    }
    pos = body + size + (size & 1);
  }
  if (!fmt) throw new WavError('WAV has no fmt chunk');
  if (!data) throw new WavError('WAV has no data chunk');
  const available = Math.max(0, fileSize - data.offset);
  const needsRepair = data.size === 0 || data.size === 0xffffffff || data.size > available;
  const raw = needsRepair ? available : data.size;
  const dataBytes = Math.floor(raw / fmt.blockAlign) * fmt.blockAlign;
  return {
    ...fmt,
    dataOffset: data.offset,
    dataBytes,
    frames: dataBytes / fmt.blockAlign,
    headerDataBytes: data.size,
    needsRepair: needsRepair && !(data.size === 0 && available === 0),
    fileSize,
  };
}

function sampleReader(info: WavInfo): (buf: Buffer, pos: number) => number {
  if (info.format === 'float') {
    return info.bitsPerSample === 64
      ? (buf, pos) => buf.readDoubleLE(pos)
      : (buf, pos) => buf.readFloatLE(pos);
  }
  switch (info.bitsPerSample) {
    case 8:
      return (buf, pos) => (buf[pos]! - 128) / 128;
    case 16:
      return (buf, pos) => buf.readInt16LE(pos) / 32768;
    case 24:
      return (buf, pos) => buf.readIntLE(pos, 3) / 8388608;
    default:
      return (buf, pos) => buf.readInt32LE(pos) / 2147483648;
  }
}

function decodeInto(
  buf: Buffer,
  info: WavInfo,
  frames: number,
  out: Float32Array[],
  outOffset: number,
): void {
  const read = sampleReader(info);
  const bytes = info.bitsPerSample / 8;
  for (let f = 0; f < frames; f++) {
    const base = f * info.blockAlign;
    for (let c = 0; c < info.channels; c++) {
      out[c]![outOffset + f] = read(buf, base + c * bytes);
    }
  }
}

/** Frames [start, start+count) per channel; anything outside the file reads as silence. */
export async function readWavFrames(
  path: string,
  info: WavInfo,
  start: number,
  count: number,
): Promise<Float32Array[]> {
  const out = Array.from({ length: info.channels }, () => new Float32Array(Math.max(0, count)));
  const from = Math.max(0, start);
  const to = Math.min(info.frames, start + count);
  if (to <= from) return out;
  const fh = await open(path, 'r');
  try {
    const buf = await readAt(
      fh,
      info.dataOffset + from * info.blockAlign,
      (to - from) * info.blockAlign,
    );
    const got = Math.floor(buf.length / info.blockAlign);
    decodeInto(buf, info, got, out, from - start);
  } finally {
    await fh.close();
  }
  return out;
}

/** Streams the whole file in blocks of `blockFrames` (per-channel arrays, reused between calls). */
export async function forEachWavBlock(
  path: string,
  info: WavInfo,
  blockFrames: number,
  onBlock: (channels: Float32Array[], frames: number, firstFrame: number) => void,
): Promise<void> {
  const fh = await open(path, 'r');
  try {
    const channels = Array.from({ length: info.channels }, () => new Float32Array(blockFrames));
    for (let first = 0; first < info.frames; first += blockFrames) {
      const want = Math.min(blockFrames, info.frames - first);
      const buf = await readAt(
        fh,
        info.dataOffset + first * info.blockAlign,
        want * info.blockAlign,
      );
      const got = Math.floor(buf.length / info.blockAlign);
      if (got === 0) break;
      decodeInto(buf, info, got, channels, 0);
      onBlock(channels, got, first);
      if (got < want) break;
    }
  } finally {
    await fh.close();
  }
}

/** 44-byte header of a 32-bit float WAV. */
export function floatWavHeader(channels: number, sampleRate: number, frames: number): Buffer {
  const dataBytes = frames * channels * 4;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(WAVE_FORMAT_FLOAT, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * channels * 4, 28);
  h.writeUInt16LE(channels * 4, 32);
  h.writeUInt16LE(32, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

function interleave(channels: Float32Array[], frames: number): Buffer {
  const n = channels.length;
  const buf = Buffer.alloc(frames * n * 4);
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < n; c++) buf.writeFloatLE(channels[c]![f] ?? 0, (f * n + c) * 4);
  }
  return buf;
}

/** Streams a 32-bit float WAV: placeholder header first, real sizes on close. */
export class FloatWavWriter {
  private frames = 0;
  private readonly fh: FileHandle;
  private readonly channels: number;
  private readonly sampleRate: number;

  private constructor(fh: FileHandle, channels: number, sampleRate: number) {
    this.fh = fh;
    this.channels = channels;
    this.sampleRate = sampleRate;
  }

  static async create(path: string, channels: number, sampleRate: number): Promise<FloatWavWriter> {
    const fh = await open(path, 'w', 0o644);
    await fh.write(floatWavHeader(channels, sampleRate, 0), 0, 44, 0);
    return new FloatWavWriter(fh, channels, sampleRate);
  }

  async write(block: Float32Array[], frames = block[0]?.length ?? 0): Promise<void> {
    if (frames <= 0) return;
    const buf = interleave(block, frames);
    await this.fh.write(buf, 0, buf.length, 44 + this.frames * this.channels * 4);
    this.frames += frames;
  }

  async close(): Promise<number> {
    // The handle is closed even when the header cannot be written (past 4 GB, a full disk).
    try {
      await this.fh.write(floatWavHeader(this.channels, this.sampleRate, this.frames), 0, 44, 0);
      await this.fh.sync();
    } finally {
      await this.fh.close();
    }
    return this.frames;
  }
}

/** Writes a whole 32-bit float WAV (one array per channel). */
export async function writeFloatWav(
  path: string,
  channels: Float32Array[],
  sampleRate: number,
): Promise<void> {
  const writer = await FloatWavWriter.create(path, channels.length, sampleRate);
  await writer.write(channels);
  await writer.close();
}

export interface RepairResult {
  repaired: boolean;
  frames: number;
  sampleRate: number;
  channels: number;
}

/**
 * Fixes RIFF and `data` sizes from the file size after a crash (whole frames only, a trailing
 * partial frame is cut): a size of 0, unset, past the end, or stale from an earlier header update.
 * Throws WavError when the file has no usable header. Only for a file whose writer died.
 */
export async function repairWavHeader(path: string): Promise<RepairResult> {
  const fh = await open(path, 'r+');
  try {
    const info = await readInfoFrom(fh);
    const result = {
      repaired: false,
      frames: info.frames,
      sampleRate: info.sampleRate,
      channels: info.channels,
    };
    // A valid size is left alone: chunks after `data` (LIST at the end) must survive.
    const stale = !info.needsRepair && (await samplesAfterData(fh, info));
    if (!info.needsRepair && !stale) return result;
    const dataBytes = stale
      ? Math.floor((info.fileSize - info.dataOffset) / info.blockAlign) * info.blockAlign
      : info.dataBytes;
    const end = info.dataOffset + dataBytes;
    if (info.fileSize > end) await fh.truncate(end);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(dataBytes, 0);
    await fh.write(size, 0, 4, info.dataOffset - 4);
    size.writeUInt32LE(end - 8, 0);
    await fh.write(size, 0, 4, 4);
    await fh.sync();
    return { ...result, frames: dataBytes / info.blockAlign, repaired: true };
  } finally {
    await fh.close();
  }
}

/**
 * The bytes after the stated `data` size are not a chunk, so they are samples written after the
 * writer last updated the header (the engine does that now and then while recording).
 */
async function samplesAfterData(fh: FileHandle, info: WavInfo): Promise<boolean> {
  const after = info.dataOffset + info.headerDataBytes + (info.headerDataBytes & 1);
  if (after >= info.fileSize) return false;
  const next = await readAt(fh, after, 8);
  if (next.length < 8) return true;
  const named = /^[\x20-\x7e]{4}$/.test(next.toString('latin1', 0, 4));
  return !(named && after + 8 + next.readUInt32LE(4) <= info.fileSize);
}

export async function wavSeconds(path: string): Promise<number> {
  const info = await readWavInfo(path);
  return info.frames / info.sampleRate;
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
