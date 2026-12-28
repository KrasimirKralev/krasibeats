// The weights of the drum reader's two networks, downloaded by the first reading; a file that is not
// exactly the known one is refused. Those of dsp/drum-net.ts are of ADTOF by Zehren, Alunno and
// Bientinesi, as kept in the PyTorch file of xavriley/ADTOF-pytorch: their licence allows
// non-commercial use only (CC BY-NC-SA 4.0), so KrasiBeats cannot carry them. Those of
// dsp/beat-net.ts are of "Beat This!" by Foscarin, Schlüter and Widmer (MIT licence), from the
// authors' own server; a record can be read without them.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import type { Tensors } from './dsp/drum-net.ts';

export interface DrumModelSource {
  url: string;
  bytes: number;
  sha256: string;
  /** How long its download may take. */
  limitMs?: number;
}

export const DRUM_MODEL: DrumModelSource = {
  // The commit is part of the address: what lies there never changes.
  url:
    'https://raw.githubusercontent.com/xavriley/ADTOF-pytorch/' +
    '85c192e78f716ea0b111cc8a5ee4a8f6a3a4f8a9/' +
    'src/adtof_pytorch/data/adtof_frame_rnn_pytorch_weights.pth',
  bytes: 3_617_805,
  sha256: '1bc986e596ec47ba0b44916f87cd4a39f0b2bec23596df3fb5d0e87749217320',
};

export const BEAT_MODEL: DrumModelSource = {
  url: 'https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/small0.ckpt',
  bytes: 8_451_101,
  sha256: '6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b',
  // On a slow line it is there for the next record: nobody waits for all of it.
  limitMs: 5 * 60_000,
};

const LIMIT_MS = 60_000;

/** Where the weights are kept once they were downloaded. */
export const drumModelPath = (configDir: string) => join(configDir, 'drum-reader', 'adtof.pth');
export const beatModelPath = (configDir: string) =>
  join(configDir, 'drum-reader', 'beat-this-small.ckpt');

const isWhole = (file: Buffer, source: DrumModelSource) =>
  file.length === source.bytes && createHash('sha256').update(file).digest('hex') === source.sha256;

/** Whether the weights are here already; a damaged file counts as missing. */
export async function hasDrumModel(path: string, source = DRUM_MODEL): Promise<boolean> {
  try {
    return isWhole(await readFile(path), source);
  } catch {
    return false;
  }
}

/** Downloads the weights unless they are here. Nothing half written is ever left at `path`. */
export async function fetchDrumModel(
  path: string,
  source = DRUM_MODEL,
  { signal, get = fetch }: { signal?: AbortSignal; get?: typeof fetch } = {},
): Promise<void> {
  if (await hasDrumModel(path, source)) return;
  let file: Buffer;
  try {
    const limit = AbortSignal.timeout(source.limitMs ?? LIMIT_MS);
    const answer = await get(source.url, {
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    file = Buffer.from(await answer.arrayBuffer());
  } catch (error) {
    signal?.throwIfAborted();
    log.warn(`Drum reader: ${basename(path)} could not be downloaded`, error);
    const size = (source.bytes / 1e6).toFixed(1);
    throw new UserError(
      `Could not download the drum reader (${size} MB): check the internet connection and try again`,
    );
  }
  if (!isWhole(file, source)) {
    log.error(`Drum reader: ${source.url} gave another file (${file.length} bytes)`);
    throw new UserError(
      'The drum reader that came down is not the known one, so it was not used. Try again later',
    );
  }
  const temp = `${path}.${randomBytes(4).toString('hex')}`;
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temp, file);
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    log.error(`Drum reader: ${path} could not be written`, error);
    throw new UserError(
      'Could not keep the drum reader on this disk: free some space and try again',
    );
  }
}

const END_OF_ZIP = Buffer.from('PK\u0005\u0006', 'latin1');

/**
 * The tensors inside the file, in their order. It is a zip that only stores (nothing is packed):
 * `…/data/0`, `…/data/1` and so on, each the bare numbers of one tensor, of 8 or 4 bytes.
 */
export function tensorsOf(file: Buffer, size: 8 | 4 = 8): Tensors {
  const end = file.lastIndexOf(END_OF_ZIP);
  if (end < 0) throw new Error('The drum reader is not a zip file');
  const places = new Map<number, { from: number; bytes: number }>();
  let at = file.readUInt32LE(end + 16);
  for (let left = file.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = file.readUInt16LE(at + 28);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    const index = /\/data\/(\d+)$/.exec(name)?.[1];
    const local = file.readUInt32LE(at + 42);
    // The file's own header is read for its lengths: they differ from those in the directory.
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    if (index !== undefined) places.set(Number(index), { from, bytes: file.readUInt32LE(at + 24) });
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return (index, length) => {
    const place = places.get(index);
    if (place?.bytes !== length * size) {
      const wanted = length * size;
      throw new Error(`Drum reader: tensor ${index} has ${place?.bytes} bytes, not ${wanted}`);
    }
    // A copy, because numbers have to lie at a multiple of their size.
    const bytes = Uint8Array.from(file.subarray(place.from, place.from + place.bytes)).buffer;
    return size === 8 ? new Float64Array(bytes) : new Float64Array(new Float32Array(bytes));
  };
}
