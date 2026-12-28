// The innermost loops of the drum reader, four numbers at a time. JavaScript can only take them one
// by one; WebAssembly takes four, which makes a record ready in a tenth of the time. The module is
// so small that it is written down here, instruction by instruction, and put together when it is
// needed: nothing has to be built, and there is no file of bytes that nobody can read.
// https://webassembly.github.io/spec/core/appendix/index-instructions.html

type Code = readonly number[];

// ---- how WebAssembly is written ----------------------------------------------------------

const [I32, V128] = [0x7f, 0x7b];

/** A whole number from 0 on, seven bits a byte. */
function unsigned(n: number): number[] {
  const bytes: number[] = [];
  do {
    const low = n & 0x7f;
    n >>>= 7;
    bytes.push(n ? low | 0x80 : low);
  } while (n);
  return bytes;
}

/** One that may be below 0. */
function signed(n: number): number[] {
  const bytes: number[] = [];
  for (;;) {
    const low = n & 0x7f;
    n >>= 7;
    if (n === (low & 0x40 ? -1 : 0)) return [...bytes, low];
    bytes.push(low | 0x80);
  }
}

const get = (local: number): Code => [0x20, ...unsigned(local)];
const set = (local: number, value: Code): Code => [...value, 0x21, ...unsigned(local)];
const int = (n: number): Code => [0x41, ...signed(n)];
const plus = (a: Code, b: Code): Code => [...a, ...b, 0x6a];
const times = (a: Code, b: Code): Code => [...a, ...b, 0x6c];
const move = (local: number, by: Code): Code => set(local, plus(get(local), by));

/** Four numbers at once: `vector(0xe4, a, b)` is f32x4.add. */
const vector = (instruction: number, ...values: Code[]): Code => [
  ...values.flat(),
  0xfd,
  ...unsigned(instruction),
];
/** Numbers lie at whole multiples of 4 bytes: the 2 says so. */
const load = (at: number, offset = 0): Code => [...vector(0x00, get(at)), 2, ...unsigned(offset)];
/** One number of the memory, four times. */
const spread = (at: number): Code => [...vector(0x09, get(at)), 2, 0];
const store = (at: number, offset: number, value: Code): Code => [
  ...vector(0x0b, get(at), value),
  2,
  ...unsigned(offset),
];
/** The same number four times. */
const four = (n: number): Code => {
  const bytes = [...new Uint8Array(Float32Array.of(n).buffer)];
  return [0xfd, 0x0c, ...bytes, ...bytes, ...bytes, ...bytes];
};
const fourInts = (n: number): Code => vector(0x11, int(n));
const add = (a: Code, b: Code) => vector(0xe4, a, b);
const minus = (a: Code, b: Code) => vector(0xe5, a, b);
const mul = (a: Code, b: Code) => vector(0xe6, a, b);
const divide = (a: Code, b: Code) => vector(0xe7, a, b);
const higher = (a: Code, b: Code) => vector(0xeb, a, b);
const isHigher = (a: Code, b: Code) => vector(0x44, a, b);
const nearest = (a: Code) => vector(0x6a, a);
const whole = (a: Code) => vector(0xf8, a);
const addInts = (a: Code, b: Code) => vector(0xae, a, b);
const shift = (a: Code, bits: number): Code => [...a, ...int(bits), 0xfd, ...unsigned(0xab)];
/** `a` where the mask is set, `b` elsewhere. */
const choose = (a: Code, b: Code, mask: Code) => vector(0x52, a, b, mask);
/** The four numbers moved round by `places`. */
const round = (a: Code, places: number): Code => [
  ...[...a, ...a, 0xfd, 0x0d],
  ...Array.from({ length: 16 }, (_, i) => (i + 4 * places) % 16),
];
/** Makes one of the four numbers in a local, their sum or the highest, and spreads it again. */
const together = (local: number, both: (a: Code, b: Code) => Code): Code => [
  ...set(local, both(get(local), round(get(local), 2))),
  ...set(local, both(get(local), round(get(local), 1))),
];
/** e to the power of the numbers in `x`, none above 80; it works in the local `n`. */
const powers = (x: number, n: number): Code => [
  ...set(x, higher(get(x), four(-87))),
  ...set(n, nearest(mul(get(x), four(Math.LOG2E)))),
  // What is left is at most half of ln 2, taken off in two parts to stay exact.
  ...set(x, minus(get(x), mul(get(n), four(0.693359375)))),
  ...set(x, minus(get(x), mul(get(n), four(-2.1219444e-4)))),
  ...mul(
    [720, 120, 24, 6, 2, 1, 1].reduce<Code>(
      (sum, by) => (sum.length ? add(mul(sum, get(x)), four(1 / by)) : four(1 / by)),
      [],
    ),
    shift(addInts(whole(get(n)), fourInts(127)), 23),
  ),
];

/** `body` again and again until `counter`, less `by` each time, is used up; at least once. */
const repeat = (counter: number, by: number, ...body: Code[]): Code => [
  ...[0x03, 0x40, ...body.flat()],
  ...set(counter, [...get(counter), ...int(by), 0x6b]),
  ...[...get(counter), ...int(0), 0x4a, 0x0d, 0, 0x0b],
];

interface Loop {
  name: string;
  takes: number;
  /** The whole numbers it works with besides, then its vectors. */
  ints: number;
  vectors: number;
  body: Code;
}

const VECTORS = [0, 1, 2, 3];

// ---- the loops ---------------------------------------------------------------------------

function multiplyLoop(): Loop {
  const [y, a, b, rows, n, blocks, aStep, yStep] = [0, 1, 2, 3, 4, 5, 6, 7];
  const [y0, y1, a0, a1, w, k, block] = [8, 9, 10, 11, 12, 13, 14];
  const [v0, v1, sum0, sum1] = [15, 16, 17, 21];
  const row = (sum: number, v: number) =>
    VECTORS.flatMap((i) => set(sum + i, add(get(sum + i), mul(get(v), load(w, 16 * i)))));
  const body = repeat(
    rows,
    2,
    set(y0, get(y)),
    set(y1, plus(get(y), get(yStep))),
    set(w, get(b)),
    set(block, get(blocks)),
    repeat(
      block,
      1,
      set(a0, get(a)),
      set(a1, plus(get(a), get(aStep))),
      VECTORS.flatMap((i) => [
        ...set(sum0 + i, load(y0, 16 * i)),
        ...set(sum1 + i, load(y1, 16 * i)),
      ]),
      set(k, get(n)),
      repeat(
        k,
        1,
        ...[set(v0, spread(a0)), set(v1, spread(a1))],
        ...[row(sum0, v0), row(sum1, v1)],
        ...[move(a0, int(4)), move(a1, int(4)), move(w, int(64))],
      ),
      VECTORS.flatMap((i) => [
        ...store(y0, 16 * i, get(sum0 + i)),
        ...store(y1, 16 * i, get(sum1 + i)),
      ]),
      ...[move(y0, int(64)), move(y1, int(64))],
    ),
    move(a, times(get(aStep), int(2))),
    move(y, times(get(yStep), int(2))),
  );
  return { name: 'multiply', takes: 8, ints: 7, vectors: 10, body };
}

function rectifyLoop(): Loop {
  const [y, p, rows, vectors, width] = [0, 1, 2, 3, 4];
  const [bias, scale, shifted, k] = [5, 6, 7, 8];
  const body = repeat(
    rows,
    1,
    set(bias, get(p)),
    set(scale, plus(get(bias), get(width))),
    set(shifted, plus(get(scale), get(width))),
    set(k, get(vectors)),
    repeat(
      k,
      1,
      store(y, 0, add(mul(higher(add(load(y), load(bias)), four(0)), load(scale)), load(shifted))),
      ...[y, bias, scale, shifted].map((at) => move(at, int(16))),
    ),
  );
  return { name: 'rectify', takes: 5, ints: 4, vectors: 0, body };
}

function highestLoop(): Loop {
  const [y, a, b, c, vectors] = [0, 1, 2, 3, 4];
  const body = repeat(
    vectors,
    1,
    store(y, 0, higher(higher(load(a), load(b)), load(c))),
    ...[y, a, b, c].map((at) => move(at, int(16))),
  );
  return { name: 'highest', takes: 5, ints: 0, vectors: 0, body };
}

function climbLoop(): Loop {
  const [y, came, x, cost, vectors, ways, step] = [0, 1, 2, 3, 4, 5, 6];
  const [from, price, n] = [7, 8, 9];
  const [best, who, now, value] = [10, 11, 12, 13];
  const body = repeat(
    vectors,
    1,
    set(from, get(x)),
    set(price, get(cost)),
    set(best, four(-Infinity)),
    ...[set(who, fourInts(0)), set(now, fourInts(0)), set(n, get(ways))],
    repeat(
      n,
      1,
      set(value, minus(load(from), load(price))),
      set(who, choose(get(now), get(who), isHigher(get(value), get(best)))),
      set(best, higher(get(best), get(value))),
      set(now, addInts(get(now), fourInts(1))),
      ...[move(from, int(4)), move(price, get(step))],
    ),
    ...[store(y, 0, get(best)), store(came, 0, get(who))],
    ...[y, came, x, cost].map((at) => move(at, int(16))),
  );
  return { name: 'climb', takes: 7, ints: 3, vectors: 4, body };
}

function softmaxLoop(): Loop {
  const [p, rows, vectors, step, scale] = [0, 1, 2, 3, 4];
  const [at, n] = [5, 6];
  const [top, x, power, sum] = [7, 8, 9, 10];
  const along = (...body: Code[]) => [
    ...set(at, get(p)),
    ...set(n, get(vectors)),
    ...repeat(n, 1, ...body, move(at, int(16))),
  ];
  const body = repeat(
    rows,
    1,
    set(top, four(-Infinity)),
    along(set(top, higher(get(top), load(at)))),
    together(top, higher),
    set(sum, four(0)),
    along(
      set(x, mul(minus(load(at), get(top)), spread(scale))),
      set(x, powers(x, power)),
      set(sum, add(get(sum), get(x))),
      store(at, 0, get(x)),
    ),
    together(sum, add),
    set(sum, divide(four(1), get(sum))),
    along(store(at, 0, mul(load(at), get(sum)))),
    move(p, get(step)),
  );
  return { name: 'softmax', takes: 5, ints: 2, vectors: 4, body };
}

function geluLoop(): Loop {
  const [p, vectors] = [0, 1];
  const [x, t, power, rest] = [2, 3, 4, 5];
  // erf after Abramowitz and Stegun 7.1.26, right to 1.5e-7.
  const series = [1.061405429, -1.453152027, 1.421413741, -0.284496736, 0.254829592];
  const size = (value: Code) => vector(0xe0, value);
  const body = repeat(
    vectors,
    1,
    set(x, load(p)),
    set(t, divide(four(1), add(four(1), mul(size(get(x)), four(0.3275911 * Math.SQRT1_2))))),
    set(rest, four(series[0]!)),
    ...series.slice(1).map((k) => set(rest, add(mul(get(rest), get(t)), four(k)))),
    set(rest, mul(mul(get(rest), get(t)), four(0.5))),
    set(t, mul(mul(get(x), get(x)), four(-0.5))),
    set(t, powers(t, power)),
    set(rest, mul(mul(get(rest), get(t)), get(x))),
    store(p, 0, choose(minus(get(x), get(rest)), get(rest), isHigher(get(x), four(0)))),
    move(p, int(16)),
  );
  return { name: 'gelu', takes: 2, ints: 0, vectors: 4, body };
}

const LOOPS = [
  ...[multiplyLoop(), rectifyLoop(), highestLoop(), climbLoop()],
  ...[softmaxLoop(), geluLoop()],
];

// ---- the module --------------------------------------------------------------------------

function moduleOf(loops: readonly Loop[]): Uint8Array<ArrayBuffer> {
  const text = (name: string): Code => [name.length, ...Buffer.from(name)];
  const list = (items: Code[]): Code => [...unsigned(items.length), ...items.flat()];
  const sized = (bytes: Code): Code => [...unsigned(bytes.length), ...bytes];
  const section = (id: number, items: Code[]): Code => [id, ...sized(list(items))];
  return Uint8Array.from([
    ...[0, ...Buffer.from('asm'), 1, 0, 0, 0],
    ...section(
      1,
      loops.map(({ takes }) => [0x60, takes, ...Array<number>(takes).fill(I32), 0]),
    ),
    ...section(2, [[...text('js'), ...text('memory'), 0x02, 0, 0]]),
    ...section(
      3,
      loops.map((_, i) => [i]),
    ),
    ...section(
      7,
      loops.map(({ name }, i) => [...text(name), 0, i]),
    ),
    ...section(
      10,
      loops.map(({ ints, vectors, body }) =>
        sized([
          ...list([
            [ints, I32],
            [vectors, V128],
          ]),
          ...body,
          0x0b,
        ]),
      ),
    ),
  ]);
}

/** Plans where everything lies in the memory of the loops, before there is one. */
export class Rooms {
  count = 0;
  /** Room for so many numbers: where the first of them lies, always a multiple of 16. */
  take(numbers: number): number {
    const at = this.count;
    this.count += Math.ceil(numbers / 16) * 16;
    return at;
  }
}

/** All places are counted in numbers of `memory`, steps too. */
export interface VectorLoops {
  memory: Float32Array<ArrayBuffer>;
  /** The same places as whole numbers. */
  whole: Int32Array<ArrayBuffer>;
  /**
   * A product of matrices, added to what is there: `y[row][column] += sum of a[row][k] ·
   * b[k][column]` over `n` of them. An even number of rows, `aStep` and `yStep` apart; the columns in
   * blocks of sixteen, for each block the `n` rows of `b` one after the other (`packMatrix`).
   */
  multiply(
    ...[y, a, b, rows, n, blocks, aStep, yStep]: [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
  ): void;
  /** `y = max(0, y + bias) · scale + shift` for rows of `width` numbers; those three follow at `p`. */
  rectify(...[y, p, rows, width]: [number, number, number, number]): void;
  /** `y = max(a, b, c)`, number by number, for `count` of them. */
  highest(...[y, a, b, c, count]: [number, number, number, number, number]): void;
  /**
   * For each of `count` places the best of `ways` neighbours: `y[i] = max of x[i + n] - cost[n *
   * step + i]`, and in `came` (whole numbers) which n it was.
   */
  climb(
    ...[y, came, x, cost, count, ways, step]: [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
  ): void;
  /** Every row of `count` numbers, `step` apart, becomes shares: e^(p · scale), adding up to 1. */
  softmax(...[p, rows, count, step, scale]: [number, number, number, number, number]): void;
  /** The gaussian error linear unit, p · Φ(p), of `count` numbers. */
  gelu(...[p, count]: [number, number]): void;
}

let ready: WebAssembly.Module | undefined;

export function vectorLoops(rooms: Rooms): VectorLoops {
  ready ??= new WebAssembly.Module(moduleOf(LOOPS));
  const pages = Math.ceil((rooms.count * 4) / 65536);
  const memory = new WebAssembly.Memory({ initial: pages });
  const { exports } = new WebAssembly.Instance(ready, { js: { memory } });
  const run = exports as Record<string, (...numbers: number[]) => void>;
  const [multiply, rectify, highest, climb, softmax, gelu] = LOOPS.map(({ name }) => run[name]!);
  return {
    memory: new Float32Array(memory.buffer),
    whole: new Int32Array(memory.buffer),
    multiply: (y, a, b, rows, n, blocks, aStep, yStep) =>
      multiply!(4 * y, 4 * a, 4 * b, rows, n, blocks, 4 * aStep, 4 * yStep),
    rectify: (y, p, rows, width) => rectify!(4 * y, 4 * p, rows, width / 4, 4 * width),
    highest: (y, a, b, c, count) => highest!(4 * y, 4 * a, 4 * b, 4 * c, count / 4),
    climb: (y, came, x, cost, count, ways, step) =>
      climb!(4 * y, 4 * came, 4 * x, 4 * cost, count / 4, ways, 4 * step),
    softmax: (p, rows, count, step, scale) => softmax!(4 * p, rows, count / 4, 4 * step, 4 * scale),
    gelu: (p, count) => gelu!(4 * p, count / 4),
  };
}

/** Writes `rows` by `columns` numbers at `at` the way `multiply` reads its second matrix. */
export function packMatrix(
  memory: Float32Array,
  at: number,
  rows: number,
  columns: number,
  value: (row: number, column: number) => number,
): void {
  for (let column = 0; column < columns; column++) {
    const block = at + (column >> 4) * rows * 16 + (column & 15);
    for (let row = 0; row < rows; row++) memory[block + row * 16] = value(row, column);
  }
}
/** How many numbers `packMatrix` writes. */
export const packedSize = (rows: number, columns: number) => rows * Math.ceil(columns / 16) * 16;
