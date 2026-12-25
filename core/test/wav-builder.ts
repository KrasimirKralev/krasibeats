// Builds WAV files byte by byte for tests: any bit depth, extensible format, extra chunks,
// unfinished headers.

export interface BuildWavOptions {
  format: 'int' | 'float';
  bits: 8 | 16 | 24 | 32 | 64;
  sampleRate?: number;
  /** One array per channel, values -1..1. */
  channels: number[][];
  extensible?: boolean;
  /** Chunks written before `fmt ` (e.g. JUNK) and between `fmt ` and `data` (e.g. bext, LIST). */
  before?: { id: string; bytes: number }[];
  between?: { id: string; bytes: number }[];
  /** Overrides the data size written in the header (e.g. 0 for a crashed recording). */
  headerDataSize?: number;
  /** Overrides the RIFF size. */
  headerRiffSize?: number;
  /** Extra bytes appended after the samples (e.g. half a frame). */
  trailing?: number;
}

function chunk(id: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  const pad = body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([head, body, pad]);
}

export function buildWav(o: BuildWavOptions): Buffer {
  const rate = o.sampleRate ?? 48000;
  const nch = o.channels.length;
  const frames = o.channels[0]?.length ?? 0;
  const bytes = o.bits / 8;
  const tag = o.format === 'float' ? 3 : 1;
  const fmt = Buffer.alloc(o.extensible ? 40 : 16);
  fmt.writeUInt16LE(o.extensible ? 0xfffe : tag, 0);
  fmt.writeUInt16LE(nch, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * nch * bytes, 8);
  fmt.writeUInt16LE(nch * bytes, 12);
  fmt.writeUInt16LE(o.bits, 14);
  if (o.extensible) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(o.bits, 18);
    fmt.writeUInt32LE(nch === 1 ? 4 : 3, 20);
    // KSDATAFORMAT_SUBTYPE_PCM / _IEEE_FLOAT: the format tag then the fixed GUID tail.
    fmt.writeUInt16LE(tag, 24);
    Buffer.from([
      0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
    ]).copy(fmt, 26);
  }
  const data = Buffer.alloc(frames * nch * bytes);
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < nch; c++) {
      const v = o.channels[c]![f]!;
      const pos = (f * nch + c) * bytes;
      if (o.format === 'float') {
        if (o.bits === 64) data.writeDoubleLE(v, pos);
        else data.writeFloatLE(v, pos);
      } else if (o.bits === 8) {
        data[pos] = Math.max(0, Math.min(255, Math.round(v * 128 + 128)));
      } else if (o.bits === 16) {
        data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32768))), pos);
      } else if (o.bits === 24) {
        data.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(v * 8388608))), pos, 3);
      } else {
        data.writeInt32LE(
          Math.max(-2147483648, Math.min(2147483647, Math.round(v * 2147483648))),
          pos,
        );
      }
    }
  }
  const parts: Buffer[] = [];
  for (const c of o.before ?? []) parts.push(chunk(c.id, Buffer.alloc(c.bytes)));
  parts.push(chunk('fmt ', fmt));
  for (const c of o.between ?? []) parts.push(chunk(c.id, Buffer.alloc(c.bytes)));
  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'ascii');
  dataHead.writeUInt32LE(o.headerDataSize ?? data.length, 4);
  parts.push(dataHead, data, Buffer.alloc(o.trailing ?? 0));
  const body = Buffer.concat(parts);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(o.headerRiffSize ?? body.length + 4, 4);
  riff.write('WAVE', 8, 'ascii');
  return Buffer.concat([riff, body]);
}

export function sine(frames: number, hz: number, amp: number, rate = 48000): number[] {
  return Array.from({ length: frames }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
}
