// The network that hears drums in a whole mix: the "Frame RNN" of ADTOF (Zehren, Alunno and
// Bientinesi, https://doi.org/10.3390/signals4040042). Two blocks of convolutions over a spectrogram
// of semitone bands, three layers of memory that run both ways, five curves 100 times a second.
// Only the arithmetic is here, so that nothing has to be installed for it; its innermost loops are
// those of vector-loops.ts. The weights are the authors' and are downloaded (drum-model.ts).
import { packedSize, packMatrix, Rooms, vectorLoops } from './vector-loops.ts';
import type { VectorLoops } from './vector-loops.ts';

/** Bands of the spectrogram the network reads. */
export const BANDS = 84;
/** What the five curves say: how sure a hit of each is, 0 to 1. */
export const HEARD = ['kick', 'snare', 'tom', 'hat', 'cymbal'] as const;
export type Heard = (typeof HEARD)[number];

/** Frames taken in one go: few enough to stay in the processor's cache. */
const BLOCK = 64;
/** Every output row of the convolutions depends on this many rows before and after it. */
const REACH = 4;
/** Inputs and outputs of the convolutions; after the second and the fourth one the bands are pooled. */
const CONVS = [
  [1, 32],
  [32, 32],
  [32, 64],
  [64, 64],
] as const;
/** Bands before, between and after the two times they are pooled. */
const POOLED = [BANDS, 28, 10] as const;
const UNITS = 60;
/** Reset, update and candidate of every unit, and what fills up a multiple of sixteen. */
const GATES = 3 * UNITS;
const GATES_WIDE = 192;
const EPS = 1e-3;

/** Everything below lies in the memory of the loops: numbers there are places. */
interface Conv {
  inputs: number;
  outputs: number;
  /** For the row before, the row itself and the row after: three bands of all inputs by outputs. */
  rows: number[];
  /** Its bias, then its normalisation folded into a scale and a shift. */
  after: number;
}

/** One direction of a recurrent layer. */
interface Gru {
  inputs: number;
  /** Inputs, and units, by gates. */
  fromInput: number;
  fromState: number;
  inputBias: Float32Array;
  stateBias: Float32Array;
}

export interface DrumNet {
  loops: VectorLoops;
  convs: Conv[];
  layers: { forward: Gru; backward: Gru }[];
  out: { weights: Float64Array; bias: Float64Array };
  /** Room for a block of the spectrogram and for what every convolution and pooling makes of it. */
  pictures: number[];
  /** Room for a block of inputs of a recurrent layer, for its gates, a state and the gates of that. */
  memory: { input: number; gates: number; state: number; stateGates: number };
}

/**
 * The weights in the order they lie in the file: a convolution by row, band, input and output, the
 * last one fastest; a matrix column by column.
 */
export type Tensors = (index: number, length: number) => Float64Array;

export function drumNet(tensor: Tensors): DrumNet {
  let index = 0;
  const next = (length: number) => tensor(index++, length);
  const rooms = new Rooms();
  /** What to write once there is a memory. */
  const later: ((loops: VectorLoops) => void)[] = [];
  /** A matrix as `multiply` reads it, `rows` by `columns`. */
  const matrix = (
    rows: number,
    columns: number,
    value: (row: number, column: number) => number,
  ) => {
    const at = rooms.take(packedSize(rows, columns));
    later.push(({ memory }) => packMatrix(memory, at, rows, columns, value));
    return at;
  };
  const conv = (inputs: number, outputs: number): Conv => {
    const raw = next(outputs * inputs * 9);
    const rows = [0, 1, 2].map((row) =>
      matrix(3 * inputs, outputs, (k, output) => {
        const [band, input] = [Math.floor(k / inputs), k % inputs];
        return raw[output + outputs * (input + inputs * (band + 3 * row))]!;
      }),
    );
    const bias = next(outputs);
    const [gamma, beta] = [next(outputs), next(outputs)];
    const [mean, variance] = [next(outputs), next(outputs)];
    const scale = gamma.map((g, o) => g / Math.sqrt(variance[o]! + EPS));
    const shift = beta.map((b, o) => b - mean[o]! * scale[o]!);
    const after = rooms.take(3 * outputs);
    later.push(({ memory }) => {
      for (const [i, values] of [bias, scale, shift].entries())
        memory.set(values, after + i * outputs);
    });
    return { inputs, outputs, rows, after };
  };
  const gru = (inputs: number): Gru => {
    const byGates = (rows: number) => {
      const raw = next(GATES * rows);
      return matrix(rows, GATES, (row, gate) => raw[gate + GATES * row]!);
    };
    return {
      inputs,
      fromInput: byGates(inputs),
      fromState: byGates(UNITS),
      inputBias: Float32Array.from(next(GATES)),
      stateBias: Float32Array.from(next(GATES)),
    };
  };
  const convs = CONVS.map(([inputs, outputs]) => conv(inputs, outputs));
  const read = [POOLED[2] * CONVS[3][1], 2 * UNITS, 2 * UNITS];
  const layers = read.map((inputs) => ({ forward: gru(inputs), backward: gru(inputs) }));
  const raw = next(HEARD.length * 2 * UNITS);
  const weights = raw.map(
    (_, k) => raw[Math.floor(k / (2 * UNITS)) + HEARD.length * (k % (2 * UNITS))]!,
  );
  const out = { weights, bias: next(HEARD.length) };

  const picture = (channels: number, bands: number) =>
    rooms.take(channels * (BLOCK + 2 * REACH + 2) * (bands + 2));
  const pictures = [picture(1, BANDS)];
  for (const [i, [, outputs]] of CONVS.entries()) {
    pictures.push(picture(outputs, POOLED[i >> 1]!));
    if (i % 2 === 1) pictures.push(picture(outputs, POOLED[(i >> 1) + 1]!));
  }
  const memory = {
    input: rooms.take(BLOCK * Math.max(...read)),
    gates: rooms.take(BLOCK * GATES_WIDE),
    state: rooms.take(UNITS),
    stateGates: rooms.take(2 * GATES_WIDE),
  };
  const loops = vectorLoops(rooms);
  for (const write of later) write(loops);
  return { loops, convs, layers, out, pictures, memory };
}

// ---- convolutions ------------------------------------------------------------------------

/** Rows `from` to `to` of a picture, all channels of a band side by side, and zeros around it. */
interface Picture {
  at: number;
  channels: number;
  bands: number;
  from: number;
  to: number;
}

/** Where a band of row `t` begins. */
const place = ({ at, channels, bands, from }: Picture, t: number, band: number) =>
  at + ((t - from + 1) * (bands + 2) + band + 1) * channels;

/** Sets all of a picture to zero, with the row and the band of zeros on each side of it. */
const clear = (memory: Float32Array, y: Picture) =>
  memory.fill(0, y.at, place(y, y.to, y.bands + 1));

/** Rows outside of `x` count as zeros: they are only read at the two ends of the music. */
function convolve({ loops, convs }: DrumNet, layer: number, x: Picture, y: Picture): Picture {
  const { inputs, outputs, rows, after } = convs[layer]!;
  clear(loops.memory, y);
  for (let t = y.from; t < y.to; t++) {
    for (const [i, weights] of rows.entries()) {
      const from = place(x, t + i - 1, -1);
      const blocks = outputs / 16;
      loops.multiply(place(y, t, 0), from, weights, y.bands, 3 * inputs, blocks, inputs, outputs);
    }
    loops.rectify(place(y, t, 0), after, y.bands, outputs);
  }
  return y;
}

/** The highest of every three bands; what is missing at the edges counts as zero, half on each. */
function pool({ loops }: DrumNet, x: Picture, y: Picture): Picture {
  const left = Math.floor((y.bands * 3 - x.bands) / 2);
  clear(loops.memory, y);
  for (let t = y.from; t < y.to; t++) {
    for (let band = 0; band < y.bands; band++) {
      // The zeros around a row stand for the missing bands.
      const [a, b, c] = [0, 1, 2].map((i) => place(x, t, Math.min(x.bands, band * 3 - left + i)));
      loops.highest(place(y, t, band), a!, b!, c!, x.channels);
    }
  }
  return y;
}

/** What the recurrent layers read: 640 numbers for each frame of the spectrogram. */
function features(net: DrumNet, spectrogram: Float32Array, frames: number): Float32Array {
  const { memory } = net.loops;
  const wide = net.layers[0]!.forward.inputs;
  const out = new Float32Array(frames * wide);
  for (let a = 0; a < frames; a += BLOCK) {
    const b = Math.min(frames, a + BLOCK);
    const pictures = net.pictures.values();
    /** The next picture, with so many rows around the block. */
    const picture = (channels: number, bands: number, around: number): Picture => ({
      ...{ at: pictures.next().value!, channels, bands },
      ...{ from: Math.max(0, a - around), to: Math.min(frames, b + around) },
    });
    let x = picture(1, BANDS, REACH);
    clear(memory, x);
    for (let t = x.from; t < x.to; t++)
      memory.set(spectrogram.subarray(t * BANDS, (t + 1) * BANDS), place(x, t, 0));
    for (const [i, [, outputs]] of CONVS.entries()) {
      const around = REACH - 1 - i;
      x = convolve(net, i, x, picture(outputs, x.bands, around));
      if (i % 2 === 1) x = pool(net, x, picture(outputs, POOLED[(i >> 1) + 1]!, around));
    }
    for (let t = a; t < b; t++)
      out.set(memory.subarray(place(x, t, 0), place(x, t, x.bands)), t * wide);
  }
  return out;
}

// ---- memory ------------------------------------------------------------------------------

const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

/** One direction of a layer over all frames; its states go to `out` from column `column` on. */
function remember(
  { loops, memory: room }: DrumNet,
  { inputs, ...gru }: Gru,
  x: Float32Array,
  frames: number,
  back: boolean,
  out: Float32Array,
  column: number,
): void {
  const { memory, multiply } = loops;
  const { input, gates, state, stateGates } = room;
  const blocks = GATES_WIDE / 16;
  memory.fill(0, state, state + UNITS);
  const step = back ? -1 : 1;
  for (let n = 0; n < frames; n += BLOCK) {
    // The next frames in the order they are read, and what they alone do to the gates.
    const count = Math.min(BLOCK, frames - n);
    for (let i = 0; i < count; i++) {
      const t = back ? frames - 1 - n - i : n + i;
      memory.set(x.subarray(t * inputs, (t + 1) * inputs), input + i * inputs);
      memory.set(gru.inputBias, gates + i * GATES_WIDE);
    }
    const even = count + (count % 2);
    multiply(gates, input, gru.fromInput, even, inputs, blocks, inputs, GATES_WIDE);
    let into = (back ? frames - 1 - n : n) * 2 * UNITS + column;
    for (let i = 0; i < count; i++, into += step * 2 * UNITS) {
      memory.set(gru.stateBias, stateGates);
      // The loop takes two rows: the second one is not used.
      multiply(stateGates, state, gru.fromState, 2, UNITS, blocks, 0, GATES_WIDE);
      const a = gates + i * GATES_WIDE;
      for (let u = 0; u < UNITS; u++) {
        const reset = sigmoid(memory[a + u]! + memory[stateGates + u]!);
        const keep = sigmoid(memory[a + UNITS + u]! + memory[stateGates + UNITS + u]!);
        const fresh = Math.tanh(
          memory[a + 2 * UNITS + u]! + reset * memory[stateGates + 2 * UNITS + u]!,
        );
        memory[state + u] = (1 - keep) * fresh + keep * memory[state + u]!;
      }
      out.set(memory.subarray(state, state + UNITS), into);
    }
  }
}

/** The five curves (`[frame * 5 + curve]`, in the order of HEARD) for a spectrogram. */
export function hearDrums(net: DrumNet, spectrogram: Float32Array): Float32Array {
  const frames = spectrogram.length / BANDS;
  let x = features(net, spectrogram, frames);
  for (const { forward, backward } of net.layers) {
    const y = new Float32Array(frames * 2 * UNITS);
    remember(net, forward, x, frames, false, y, 0);
    remember(net, backward, x, frames, true, y, UNITS);
    x = y;
  }
  const { weights, bias } = net.out;
  const curves = HEARD.length;
  const out = new Float32Array(frames * curves);
  for (let t = 0; t < frames; t++) {
    for (let c = 0; c < curves; c++) {
      let sum = bias[c]!;
      for (let u = 0; u < 2 * UNITS; u++)
        sum += weights[c * 2 * UNITS + u]! * x[t * 2 * UNITS + u]!;
      out[t * curves + c] = sigmoid(sum);
    }
  }
  return out;
}
