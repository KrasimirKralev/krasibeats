// The network that hears where beats and bars begin in a whole mix: the small model of "Beat This!"
// (Foscarin, Schlüter and Widmer, ISMIR 2024, https://github.com/CPJKU/beat_this; written after their
// program, under the MIT licence in beat-net.LICENSE).
// Three rounds of attention along the bands, attention along the time and a convolution that halves
// the bands; then six layers of attention along the time. Only the arithmetic is here, its innermost
// loops are those of vector-loops.ts; the weights are the authors' and are downloaded.
import type { Tensors } from './drum-net.ts';
import { packedSize, packMatrix, Rooms, vectorLoops } from './vector-loops.ts';
import type { VectorLoops } from './vector-loops.ts';

/** Bands of the spectrogram the network reads. */
export const MELS = 128;
/** Frames it reads at once, 50 a second. It was taught with twice as many; that is much slower. */
export const PIECE = 768;
/** What it says for every frame, as log-odds. */
export const SAID = ['beat', 'first of a bar'] as const;

/** Channels and bands before each of the three rounds, and after the last one. */
const ROUNDS = [
  [32, 32],
  [64, 16],
  [128, 8],
] as const;
const LAST = [256, 4] as const;
/** Bands the first convolution takes together. */
const STEM = 4;
const LAYERS = 6;
const WIDTH = 128;
/** Numbers one head of attention compares. */
const HEAD = 32;
const HIDDEN = 4;
/** Rows of a matrix product done in one go, to stay in the processor's cache. */
const SLICE = 64;
const EPS = 1e-5;

/** Places in the memory of the loops, where nothing else is said. */
interface Attention {
  width: number;
  gamma: Float32Array;
  /** What it asks, what it offers and what it hands on, for all heads. */
  asks: number;
  gates: number;
  gateBias: Float32Array;
  out: number;
}
interface Forward {
  width: number;
  gamma: Float32Array;
  up: number;
  upBias: Float32Array;
  down: number;
  downBias: Float32Array;
}
/** A convolution with its normalisation folded in; one matrix for each band it takes together. */
interface Conv {
  outputs: number;
  bands: number[];
  shift: Float32Array;
}
interface Round {
  along: { bands: Attention; time: Attention };
  after: { bands: Forward; time: Forward };
  conv: Conv;
}

export interface BeatNet {
  loops: VectorLoops;
  /** The normalisation of the spectrogram, band by band. */
  scale: Float32Array;
  shift: Float32Array;
  stem: Conv;
  rounds: Round[];
  flat: { weights: number; bias: Float32Array };
  layers: { attention: Attention; forward: Forward }[];
  gamma: Float32Array;
  out: { weights: Float64Array; bias: Float64Array };
  /** Cosine and sine for each place and pair of numbers: how attention knows what lies where. */
  turns: { cos: Float32Array; sin: Float32Array };
  room: {
    pictures: [number, number];
    rows: number;
    asks: number;
    keys: number;
    values: number;
    scores: number;
    heard: number;
    gates: number;
    hidden: number;
    even: number;
  };
}

export function beatNet(tensor: Tensors): BeatNet {
  let index = 0;
  const next = (length: number) => tensor(index++, length);
  const numbers = (length: number) => Float32Array.from(next(length));
  const rooms = new Rooms();
  const later: ((memory: Float32Array) => void)[] = [];
  const matrix = (
    rows: number,
    columns: number,
    value: (row: number, column: number) => number,
  ) => {
    const at = rooms.take(packedSize(rows, columns));
    later.push((memory) => packMatrix(memory, at, rows, columns, value));
    return at;
  };
  /** A layer from `inputs` to `outputs` numbers. */
  const linear = (inputs: number, outputs: number) => {
    const raw = next(outputs * inputs);
    return matrix(inputs, outputs, (input, output) => raw[output * inputs + input]!);
  };
  /** A normalisation as a scale and a shift. The count of its lessons comes with it in the file. */
  const normal = (width: number) => {
    const [gamma, beta, mean, variance] = [next(width), next(width), next(width), next(width)];
    index++;
    const scale = gamma.map((g, i) => g / Math.sqrt(variance[i]! + EPS));
    return { scale, shift: beta.map((b, i) => b - mean[i]! * scale[i]!) };
  };
  /** `together` bands by three frames. */
  const conv = (inputs: number, outputs: number, together: number): Conv => {
    const raw = next(outputs * inputs * together * 3);
    const { scale, shift } = normal(outputs);
    const bands = Array.from({ length: together }, (_, band) =>
      matrix(3 * inputs, outputs, (k, output) => {
        const [frame, input] = [Math.floor(k / inputs), k % inputs];
        return raw[((output * inputs + input) * together + band) * 3 + frame]! * scale[output]!;
      }),
    );
    return { outputs, bands, shift: Float32Array.from(shift) };
  };
  const attention = (width: number): Attention => ({
    width,
    gamma: numbers(width),
    asks: linear(width, 3 * width),
    gates: linear(width, width / HEAD),
    gateBias: numbers(width / HEAD),
    out: linear(width, width),
  });
  const forward = (width: number): Forward => ({
    width,
    gamma: numbers(width),
    up: linear(width, HIDDEN * width),
    upBias: numbers(HIDDEN * width),
    down: linear(HIDDEN * width, width),
    downBias: numbers(width),
  });

  const { scale, shift } = normal(MELS);
  const stem = conv(1, ROUNDS[0][0], STEM);
  const speeds = next(HEAD / 2);
  const rounds = ROUNDS.map(([width]): Round => {
    const [bands, afterBands] = [attention(width), forward(width)];
    const [time, afterTime] = [attention(width), forward(width)];
    return {
      along: { bands, time },
      after: { bands: afterBands, time: afterTime },
      conv: conv(width, 2 * width, 2),
    };
  });
  const flat = { weights: linear(LAST[0] * LAST[1], WIDTH), bias: numbers(WIDTH) };
  const layers = Array.from({ length: LAYERS }, () => ({
    attention: attention(WIDTH),
    forward: forward(WIDTH),
  }));
  const gamma = numbers(WIDTH);
  const out = { weights: next(SAID.length * WIDTH), bias: next(SAID.length) };

  const angles = Array.from({ length: PIECE }, (_, at) => [...speeds].map((v) => at * v)).flat();
  const turns = {
    cos: Float32Array.from(angles, Math.cos),
    sin: Float32Array.from(angles, Math.sin),
  };
  const picture = () => rooms.take(ROUNDS[0][0] * ROUNDS[0][1] * (PIECE + 2));
  const room = {
    pictures: [picture(), picture()] as [number, number],
    rows: rooms.take(PIECE * WIDTH),
    asks: rooms.take(PIECE * 3 * WIDTH),
    keys: rooms.take(packedSize(HEAD, PIECE)),
    values: rooms.take(packedSize(PIECE, HEAD)),
    scores: rooms.take(SLICE * PIECE),
    heard: rooms.take(PIECE * WIDTH),
    gates: rooms.take(PIECE * 16),
    hidden: rooms.take(SLICE * Math.max(HIDDEN * WIDTH, LAST[0] * LAST[1])),
    even: rooms.take(1),
  };
  const loops = vectorLoops(rooms);
  for (const write of later) write(loops.memory);
  loops.memory[room.even] = 1 / Math.sqrt(HEAD);
  return {
    ...{ loops, stem, rounds, flat, layers, gamma, out, turns, room },
    ...{ scale: Float32Array.from(scale), shift: Float32Array.from(shift) },
  };
}

/** Rows of `width` numbers, `step` apart from `from` on, each made equally long and weighed. */
function normalised(
  memory: Float32Array,
  gamma: Float32Array,
  from: number,
  step: number,
  rows: number,
  to: number,
): void {
  const width = gamma.length;
  for (let row = 0; row < rows; row++) {
    const [a, b] = [from + row * step, to + row * width];
    let sum = 0;
    for (let i = 0; i < width; i++) sum += memory[a + i]! * memory[a + i]!;
    const by = Math.sqrt(width) / Math.max(Math.sqrt(sum), 1e-12);
    for (let i = 0; i < width; i++) memory[b + i] = memory[a + i]! * by * gamma[i]!;
  }
}

const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

/** Adds to each of `count` rows (`step` apart from `x` on) what it hears in all of them. */
function attend(net: BeatNet, part: Attention, x: number, step: number, count: number): void {
  const { memory, multiply, softmax } = net.loops;
  const { rows, asks, keys, values, scores, heard, gates, even } = net.room;
  const { width } = part;
  const wide = 3 * width;
  normalised(memory, part.gamma, x, step, count, rows);
  memory.fill(0, asks, asks + count * wide);
  multiply(asks, rows, part.asks, count, width, wide / 16, width, wide);
  for (let row = 0; row < count; row++) memory.set(part.gateBias, gates + row * 16);
  for (let row = 0; row < count; row++)
    memory.fill(0, gates + row * 16 + part.gateBias.length, gates + (row + 1) * 16);
  multiply(gates, rows, part.gates, count, width, 1, width, 16);

  const { cos, sin } = net.turns;
  for (let row = 0; row < count; row++) {
    // What is asked and what is offered, of every head, turned by how far along the row lies.
    for (let at = asks + row * wide; at < asks + row * wide + 2 * width; at += HEAD) {
      for (let i = 0; i < HEAD / 2; i++) {
        const [c, s] = [cos[(row * HEAD) / 2 + i]!, sin[(row * HEAD) / 2 + i]!];
        const [a, b] = [memory[at + 2 * i]!, memory[at + 2 * i + 1]!];
        memory[at + 2 * i] = a * c - b * s;
        memory[at + 2 * i + 1] = b * c + a * s;
      }
    }
  }
  memory.fill(0, heard, heard + count * width);
  const blocks = Math.ceil(count / 16);
  for (let head = 0; head < width; head += HEAD) {
    for (let row = 0; row < count; row++) {
      const [offer, hand] = [
        asks + row * wide + width + head,
        asks + row * wide + 2 * width + head,
      ];
      const key = keys + (row >> 4) * HEAD * 16 + (row & 15);
      for (let i = 0; i < HEAD; i++) memory[key + i * 16] = memory[offer + i]!;
      for (let block = 0; block < HEAD / 16; block++) {
        const value = values + (block * count + row) * 16;
        for (let i = 0; i < 16; i++) memory[value + i] = memory[hand + block * 16 + i]!;
      }
    }
    for (let row = 0; row < count; row += SLICE) {
      const some = Math.min(SLICE, count - row);
      const ask = asks + row * wide + head;
      memory.fill(0, scores, scores + some * blocks * 16);
      multiply(scores, ask, keys, some, HEAD, blocks, wide, blocks * 16);
      softmax(scores, some, count, blocks * 16, even);
      const into = heard + row * width + head;
      multiply(into, scores, values, some, count, HEAD / 16, blocks * 16, width);
    }
    for (let row = 0; row < count; row++) {
      const open = sigmoid(memory[gates + row * 16 + head / HEAD]!);
      const at = heard + row * width + head;
      for (let i = 0; i < HEAD; i++) memory[at + i]! *= open;
    }
  }
  multiply(x, heard, part.out, count, width, width / 16, width, step);
}

/** Adds to each of `count` rows, one after the other from `x` on, what its own numbers say. */
function think(net: BeatNet, part: Forward, x: number, count: number): void {
  const { memory, multiply, gelu } = net.loops;
  const { rows, hidden } = net.room;
  const { width, upBias, downBias } = part;
  const wide = upBias.length;
  for (let row = 0; row < count; row += SLICE) {
    const some = Math.min(SLICE, count - row);
    const at = x + row * width;
    normalised(memory, part.gamma, at, width, some, rows);
    for (let i = 0; i < some; i++) memory.set(upBias, hidden + i * wide);
    multiply(hidden, rows, part.up, some, width, wide / 16, width, wide);
    gelu(hidden, some * wide);
    multiply(at, hidden, part.down, some, wide, width / 16, wide, width);
    for (let i = 0; i < some; i++)
      for (let k = 0; k < width; k++) memory[at + i * width + k]! += downBias[k]!;
  }
}

/**
 * The log-odds of a beat and of the first beat of a bar (`[frame * 2 + SAID]`) in a piece of a
 * spectrogram, `[frame * MELS + band]`, whose frames are a multiple of 16 and not more than PIECE.
 */
export function hearBeats(net: BeatNet, spectrogram: Float32Array): Float32Array<ArrayBuffer> {
  const { loops, room } = net;
  const { memory, multiply, gelu } = loops;
  const frames = spectrogram.length / MELS;
  // A picture has all channels of a frame side by side, then the frames of a band, one of zeros
  // before and after them.
  const long = frames + 2;
  let [x, y] = room.pictures;
  memory.fill(0, x, x + MELS * long);
  for (let band = 0; band < MELS; band++)
    for (let t = 0; t < frames; t++)
      memory[x + band * long + 1 + t] =
        spectrogram[t * MELS + band]! * net.scale[band]! + net.shift[band]!;

  /** Every `conv.bands.length` bands of `x` become one of `y`; then the two change places. */
  const convolve = (conv: Conv, inputs: number, bands: number) => {
    const { outputs, shift } = conv;
    const together = conv.bands.length;
    memory.fill(0, y, y + (bands / together) * long * outputs);
    for (let band = 0; band < bands / together; band++) {
      const into = y + (band * long + 1) * outputs;
      for (let t = 0; t < frames; t++) memory.set(shift, into + t * outputs);
      for (const [i, weights] of conv.bands.entries()) {
        const from = x + (band * together + i) * long * inputs;
        multiply(into, from, weights, frames, 3 * inputs, outputs / 16, inputs, outputs);
      }
      gelu(into, frames * outputs);
    }
    [x, y] = [y, x];
  };
  convolve(net.stem, 1, MELS);
  for (const [i, { along, after, conv }] of net.rounds.entries()) {
    const [width, bands] = ROUNDS[i]!;
    const row = (band: number) => x + (band * long + 1) * width;
    for (let t = 0; t < frames; t++)
      attend(net, along.bands, row(0) + t * width, long * width, bands);
    for (let band = 0; band < bands; band++) think(net, after.bands, row(band), frames);
    for (let band = 0; band < bands; band++) attend(net, along.time, row(band), width, frames);
    for (let band = 0; band < bands; band++) think(net, after.time, row(band), frames);
    convolve(conv, width, bands);
  }

  // All bands of a frame side by side, for each channel one after the other.
  const [channels, bands] = LAST;
  const wide = channels * bands;
  for (let t = 0; t < frames; t++) memory.set(net.flat.bias, y + t * WIDTH);
  for (let first = 0; first < frames; first += SLICE) {
    const some = Math.min(SLICE, frames - first);
    for (let i = 0; i < some; i++)
      for (let band = 0; band < bands; band++) {
        const from = x + (band * long + 1 + first + i) * channels;
        const into = room.hidden + i * wide + band;
        for (let c = 0; c < channels; c++) memory[into + c * bands] = memory[from + c]!;
      }
    const into = y + first * WIDTH;
    multiply(into, room.hidden, net.flat.weights, some, wide, WIDTH / 16, wide, WIDTH);
  }
  for (const { attention, forward } of net.layers) {
    attend(net, attention, y, WIDTH, frames);
    think(net, forward, y, frames);
  }
  normalised(memory, net.gamma, y, WIDTH, frames, room.rows);
  const { weights, bias } = net.out;
  const said = new Float32Array(frames * SAID.length);
  for (let t = 0; t < frames; t++) {
    let [beat, first] = [bias[0]!, bias[1]!];
    for (let k = 0; k < WIDTH; k++) {
      const v = memory[room.rows + t * WIDTH + k]!;
      beat += weights[k]! * v;
      first += weights[WIDTH + k]! * v;
    }
    // Whatever begins a bar is a beat as well.
    said[2 * t] = beat + first;
    said[2 * t + 1] = first;
  }
  return said;
}
