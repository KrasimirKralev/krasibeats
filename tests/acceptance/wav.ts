// WAV reading and the few measurements the acceptance specs make on takes, captures and renders.
// Takes are 32-bit float; a file still being written may say 0 bytes, so sizes come from the file.
import { readFileSync } from 'node:fs';

export interface Wav {
  sampleRate: number;
  channels: number;
  bits: number;
  float: boolean;
  frames: number;
  /** One array per channel. */
  data: Float32Array[];
  /** The data chunk size the header claims (0 while a take is being written). */
  headerDataBytes: number;
  /** Bytes the file holds after the data chunk header, whatever the header claims. */
  bytesOnDisk: number;
}

const FLOAT = 3;
const PCM = 1;
const EXTENSIBLE = 0xfffe;

export function parseWav(buf: Buffer): Wav {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  let pos = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      let format = buf.readUInt16LE(body);
      if (format === EXTENSIBLE) format = buf.readUInt16LE(body + 24);
      fmt = {
        format,
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!fmt) throw new Error('data chunk before fmt');
      // A growing take has a stale size: read whatever whole frames are on disk.
      const onDisk = buf.length - body;
      const bytes = size === 0 || size > onDisk ? onDisk : size;
      return decode(buf.subarray(body, body + bytes), fmt, size, onDisk);
    }
    pos = body + size + (size % 2);
  }
  throw new Error('no data chunk');
}

function decode(
  raw: Buffer,
  fmt: { format: number; channels: number; sampleRate: number; bits: number },
  headerDataBytes: number,
  bytesOnDisk: number,
): Wav {
  const step = fmt.bits / 8;
  const frames = Math.floor(raw.length / (step * fmt.channels));
  const data = Array.from({ length: fmt.channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < fmt.channels; c++) {
      const at = (i * fmt.channels + c) * step;
      let v: number;
      if (fmt.format === FLOAT && fmt.bits === 32) v = raw.readFloatLE(at);
      else if (fmt.format === PCM && fmt.bits === 16) v = raw.readInt16LE(at) / 32768;
      else if (fmt.format === PCM && fmt.bits === 24) v = raw.readIntLE(at, 3) / 8388608;
      else if (fmt.format === PCM && fmt.bits === 32) v = raw.readInt32LE(at) / 2147483648;
      else throw new Error(`unsupported WAV format ${fmt.format}/${fmt.bits}`);
      data[c]![i] = v;
    }
  }
  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bits: fmt.bits,
    float: fmt.format === FLOAT,
    frames,
    data,
    headerDataBytes,
    bytesOnDisk,
  };
}

export function readWav(path: string): Wav {
  return parseWav(readFileSync(path));
}

export const seconds = (wav: Wav) => wav.frames / wav.sampleRate;

/** The channels summed to mono (a stereo capture of a centred source is the same on both). */
export function mono(wav: Wav): Float32Array {
  if (wav.channels === 1) return wav.data[0]!;
  const out = new Float32Array(wav.frames);
  for (const ch of wav.data) for (let i = 0; i < wav.frames; i++) out[i]! += ch[i]! / wav.channels;
  return out;
}

const clampRange = (x: Float32Array, from: number, to: number) => [
  Math.max(0, Math.floor(from)),
  Math.min(x.length, Math.floor(to)),
];

export const toDb = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity);

export function peakDb(x: Float32Array, from = 0, to = x.length): number {
  const [a, b] = clampRange(x, from, to);
  let p = 0;
  for (let i = a!; i < b!; i++) p = Math.max(p, Math.abs(x[i]!));
  return toDb(p);
}

export function rmsDb(x: Float32Array, from = 0, to = x.length): number {
  const [a, b] = clampRange(x, from, to);
  let s = 0;
  for (let i = a!; i < b!; i++) s += x[i]! * x[i]!;
  return toDb(Math.sqrt(s / Math.max(1, b! - a!)));
}

/** Frequency from upward zero crossings (interpolated), over [from, to) in frames. */
export function frequency(x: Float32Array, sampleRate: number, from = 0, to = x.length): number {
  const [a, b] = clampRange(x, from, to);
  const crossings: number[] = [];
  for (let i = a! + 1; i < b!; i++) {
    const p = x[i - 1]!;
    const q = x[i]!;
    if (p < 0 && q >= 0) crossings.push(i - 1 + -p / (q - p));
  }
  if (crossings.length < 3) return 0;
  const span = crossings[crossings.length - 1]! - crossings[0]!;
  return ((crossings.length - 1) * sampleRate) / span;
}

/**
 * Onsets: the first frame above `thresholdDb` after at least `quietMs` below it. Returns frames.
 * Good for drum hits and bursts over digital silence.
 */
export function onsets(
  x: Float32Array,
  sampleRate: number,
  { thresholdDb = -40, quietMs = 60 } = {},
): number[] {
  const threshold = 10 ** (thresholdDb / 20);
  const quiet = Math.round((quietMs / 1000) * sampleRate);
  const found: number[] = [];
  let lastLoud = -Infinity;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]!) < threshold) continue;
    if (i - lastLoud > quiet) found.push(i);
    lastLoud = i;
  }
  return found;
}

/** Zero crossings per second over a short window: low for a kick, high for a hi-hat. */
export function crossingRate(x: Float32Array, sampleRate: number, from: number, ms = 30): number {
  const [a, b] = clampRange(x, from, from + (ms / 1000) * sampleRate);
  let n = 0;
  for (let i = a! + 1; i < b!; i++) if (x[i - 1]! < 0 !== x[i]! < 0) n++;
  return (n * sampleRate) / Math.max(1, b! - a!);
}

/** The largest difference between two sounds of the same length, in dB below full scale. */
export function differenceDb(a: readonly Float32Array[], b: readonly Float32Array[]): number {
  const [here, there] = [a, b].map((sound) => sound.map((x) => x.length).join(' + '));
  if (!here || here !== there) throw new Error(`cannot compare ${here} frames with ${there}`);
  let peak = 0;
  for (const [c, x] of a.entries()) {
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]! - b[c]![i]!));
  }
  if (Number.isNaN(peak)) throw new Error('cannot compare what is no number');
  return toDb(peak);
}

/** A float WAV of one channel, or of several; used to write reference clips into a song. */
export function floatWav(sound: Float32Array | Float32Array[], sampleRate: number): Buffer {
  const channels = Array.isArray(sound) ? sound : [sound];
  const [samples] = channels;
  if (!samples) throw new Error('no channel');
  const header = Buffer.alloc(44);
  const frameBytes = channels.length * 4;
  const bytes = samples.length * frameBytes;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(FLOAT, 20);
  header.writeUInt16LE(channels.length, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * frameBytes, 28);
  header.writeUInt16LE(frameBytes, 32);
  header.writeUInt16LE(32, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(bytes, 40);
  const data = Buffer.alloc(bytes);
  for (const [c, x] of channels.entries()) {
    for (let i = 0; i < x.length; i++) data.writeFloatLE(x[i]!, i * frameBytes + c * 4);
  }
  return Buffer.concat([header, data]);
}

/**
 * The first frame (10 ms resolution) from which the signal's frequency stays above `splitHz`:
 * where an input switched from a low to a high sine. -1 when it never does.
 */
export function switchFrame(x: Float32Array, sampleRate: number, splitHz: number): number {
  const win = Math.round(sampleRate / 100);
  let start = -1;
  for (let at = 0; at + win <= x.length; at += win) {
    const hz = frequency(x, sampleRate, at, at + win);
    if (hz > splitHz) {
      if (start < 0) start = at;
    } else if (rmsDb(x, at, at + win) > -40) {
      start = -1;
    }
  }
  return start;
}

/** The first frame louder than `thresholdDb` (where playback starts in a capture). */
export function firstSound(x: Float32Array, thresholdDb = -40): number {
  const threshold = 10 ** (thresholdDb / 20);
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]!) >= threshold) return i;
  return -1;
}

/**
 * Onsets of sounds that may overlap the tail of the one before (drum hits): a 1 ms block whose
 * peak is above `thresholdDb` and `ratio` times the loudest block in the `lookbackMs` before it,
 * leaving out the last `attackMs` (a hit may take a few ms to rise). Returns the first frame,
 * back to `attackMs` earlier, above twice the level before; hits closer than `gapMs` merge.
 */
export function riseOnsets(
  x: Float32Array,
  sampleRate: number,
  { thresholdDb = -45, ratio = 4, lookbackMs = 40, attackMs = 6, gapMs = 50 } = {},
): number[] {
  const block = Math.max(1, Math.round(sampleRate / 1000));
  const env: number[] = [];
  for (let at = 0; at < x.length; at += block) {
    let p = 0;
    for (let i = at; i < Math.min(x.length, at + block); i++) p = Math.max(p, Math.abs(x[i]!));
    env.push(p);
  }
  const threshold = 10 ** (thresholdDb / 20);
  const found: number[] = [];
  for (let b = 0; b < env.length; b++) {
    if (env[b]! < threshold) continue;
    let before = 0;
    for (let k = Math.max(0, b - lookbackMs); k < b - attackMs; k++) {
      before = Math.max(before, env[k]!);
    }
    if (env[b]! < ratio * before) continue;
    const floor = Math.max(2 * before, 0.1 * threshold, 1e-6);
    let at = Math.max(0, b - attackMs) * block;
    while (at < x.length && Math.abs(x[at]!) < floor) at++;
    if (found.length && at - found[found.length - 1]! < (gapMs / 1000) * sampleRate) continue;
    found.push(at);
  }
  return found;
}
