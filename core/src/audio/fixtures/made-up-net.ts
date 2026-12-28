// Weights for the drum reader's two networks that belong to nobody, for tests: the real ones are not
// in this repository (drum-model.ts). They are the same numbers on every computer.
import type { Tensors } from '../dsp/drum-net.ts';

/** Numbers from 0 to 1 that look random (mulberry32). */
export function madeUpNumbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const madeUpWeights: Tensors = (index, length) => {
  const number = madeUpNumbers(1000 + index);
  const values = Float64Array.from({ length }, number);
  // Six tensors for each of the four convolutions; the third is a scale, the sixth a variance.
  const convolution = index < 24;
  if (convolution && (index % 6 === 2 || index % 6 === 5)) return values.map((v) => 0.5 + v);
  const wide = convolution ? 0.6 : index < 48 ? 0.35 : 1.2;
  return values.map((v) => (v - 0.5) * wide);
};

/** How fast the numbers of attention turn; the only weights nobody taught the second network. */
const SPEEDS = 11;
/** Tensors that scale something, or that its spread is taken from: none may be near 0. */
const ABOVE_ZERO = [0, 3, 6, 9, 33, 36, 59, 62, 85, 88];

/** The same for the second network. */
export const madeUpBeatWeights: Tensors = (index, length) => {
  if (index === SPEEDS) return Float64Array.from({ length }, (_, i) => 10000 ** (-i / length));
  const values = Float64Array.from({ length }, madeUpNumbers(2000 + index));
  return values.map((v) => (ABOVE_ZERO.includes(index) ? 0.5 + v : (v - 0.5) / 2));
};

/** The lengths of all 50 tensors of the first one, in their order. */
const LENGTHS = [
  ...[1 * 32, 32 * 32, 32 * 64, 64 * 64].flatMap((pairs, i) => {
    const outputs = i < 2 ? 32 : 64;
    return [pairs * 9, outputs, outputs, outputs, outputs, outputs];
  }),
  ...[640, 640, 120, 120, 120, 120].flatMap((inputs) => [180 * inputs, 180 * 60, 180, 180]),
  5 * 120,
  5,
];

/**
 * A file of weights as PyTorch writes it: a zip that packs nothing. `size` is how many bytes a number
 * has; where `lengths` has a gap the file has a whole number.
 */
export function weightsFile(
  tensors: Tensors = madeUpWeights,
  lengths: readonly (number | undefined)[] = LENGTHS,
  size: 8 | 4 = 8,
): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  const add = (part: Buffer) => {
    parts.push(part);
    at += part.length;
  };
  // The file's own header is padded, the directory's is not, as in the real one.
  const padding = Buffer.alloc(13);
  const files = Array.from(lengths, (length, i): [string, Buffer] => {
    if (length === undefined) return [`made-up/data/${i}`, Buffer.alloc(8)];
    const numbers = size === 8 ? tensors(i, length) : Float32Array.from(tensors(i, length));
    return [`made-up/data/${i}`, Buffer.from(numbers.buffer, numbers.byteOffset, length * size)];
  });
  for (const [name, data] of [['made-up/data.pkl', Buffer.from('names')] as const, ...files]) {
    const local = Buffer.alloc(30);
    local.write('PK\u0003\u0004', 'latin1');
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(padding.length, 28);
    const entry = Buffer.alloc(46);
    entry.write('PK\u0001\u0002', 'latin1');
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    directory.push(entry, Buffer.from(name));
    for (const part of [local, Buffer.from(name), padding, data]) add(part);
  }
  const start = at;
  for (const part of directory) add(part);
  const end = Buffer.alloc(22);
  end.write('PK\u0005\u0006', 'latin1');
  end.writeUInt16LE(files.length + 1, 8);
  end.writeUInt16LE(files.length + 1, 10);
  end.writeUInt32LE(at - start, 12);
  end.writeUInt32LE(start, 16);
  return Buffer.concat([...parts, end]);
}
