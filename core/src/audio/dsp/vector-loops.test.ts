import { describe, expect, it } from 'vitest';
import { madeUpNumbers } from '../fixtures/made-up-net.ts';
import { packedSize, packMatrix, Rooms, vectorLoops } from './vector-loops.ts';

/** Loops with some rooms of these sizes, all filled with numbers from -1 to 1. */
function made(...sizes: number[]) {
  const rooms = new Rooms();
  const places = sizes.map((size) => rooms.take(size));
  const loops = vectorLoops(rooms);
  const number = madeUpNumbers(1);
  for (let i = 0; i < loops.memory.length; i++) loops.memory[i] = 2 * number() - 1;
  return { loops, memory: loops.memory, places };
}

/** The largest difference between numbers of the memory and what they should be. */
function furthest(memory: Float32Array, at: number, wanted: readonly number[]): number {
  return wanted.reduce((most, v, i) => Math.max(most, Math.abs(memory[at + i]! - v)), 0);
}

describe('Rooms', () => {
  it('gives places that do not touch, four numbers apart from each other', () => {
    const rooms = new Rooms();
    const places = [5, 16, 1, 33].map((count) => rooms.take(count));
    for (const place of places) expect(place % 4).toBe(0);
    expect(places[1]! - places[0]!).toBeGreaterThanOrEqual(5);
    expect(places[3]! - places[2]!).toBeGreaterThanOrEqual(1);
    expect(rooms.count).toBeGreaterThanOrEqual(places[3]! + 33);
  });
});

describe('vectorLoops', () => {
  it('multiplies matrices and adds to what is there', () => {
    const [rows, n, columns, aStep, yStep] = [6, 37, 40, 41, 56];
    const { loops, memory, places } = made(rows * aStep, packedSize(n, columns), rows * yStep);
    const [a, b, y] = places as [number, number, number];
    const number = madeUpNumbers(2);
    const weights = Array.from({ length: n * columns }, () => number() - 0.5);
    packMatrix(memory, b, n, columns, (row, column) => weights[row * columns + column]!);
    const before = memory.slice(y, y + rows * yStep);
    loops.multiply(y, a, b, rows, n, Math.ceil(columns / 16), aStep, yStep);
    for (let row = 0; row < rows; row++) {
      const wanted = Array.from({ length: columns }, (_, column) => {
        let sum = before[row * yStep + column]!;
        for (let k = 0; k < n; k++)
          sum += memory[a + row * aStep + k]! * weights[k * columns + column]!;
        return sum;
      });
      expect(furthest(memory, y + row * yStep, wanted)).toBeLessThan(1e-5);
      // Between two rows lies something else.
      const between = [...before.subarray(row * yStep + 48, (row + 1) * yStep)];
      expect(furthest(memory, y + row * yStep + 48, between)).toBe(0);
    }
  });

  it('lets through what is above 0, moved and scaled', () => {
    const [rows, width] = [3, 20];
    const { loops, memory, places } = made(rows * width, 3 * width);
    const [y, p] = places as [number, number];
    const wanted = Array.from({ length: rows * width }, (_, i) => {
      const [bias, scale, shift] = [0, 1, 2].map((k) => memory[p + k * width + (i % width)]!);
      return Math.max(0, memory[y + i]! + bias!) * scale! + shift!;
    });
    loops.rectify(y, p, rows, width);
    expect(furthest(memory, y, wanted)).toBeLessThan(1e-6);
  });

  it('takes the highest of three', () => {
    const { loops, memory, places } = made(24, 24, 24, 24);
    const [y, a, b, c] = places as [number, number, number, number];
    const wanted = Array.from({ length: 24 }, (_, i) =>
      Math.max(memory[a + i]!, memory[b + i]!, memory[c + i]!),
    );
    loops.highest(y, a, b, c, 24);
    expect(furthest(memory, y, wanted)).toBe(0);
  });

  it('finds the best of some neighbours, and which one it was', () => {
    const [count, ways, step] = [28, 7, 32];
    const { loops, memory, places } = made(count, count, count + ways, ways * step);
    const [y, came, x, cost] = places as [number, number, number, number];
    // Where nothing leads to, nothing is found.
    memory.fill(-Infinity, x + 20, x + count + ways);
    const best = Array.from({ length: count }, (_, i) => {
      let [top, who] = [-Infinity, 0];
      for (let n = 0; n < ways; n++) {
        const value = Math.fround(memory[x + i + n]! - memory[cost + n * step + i]!);
        if (value > top) [top, who] = [value, n];
      }
      return { top, who };
    });
    loops.climb(y, came, x, cost, count, ways, step);
    expect([...memory.subarray(y, y + count)]).toEqual(best.map((b) => b.top));
    expect([...loops.whole.subarray(came, came + count)]).toEqual(best.map((b) => b.who));
  });

  it('makes shares of numbers however large they are', () => {
    const [rows, count, step] = [4, 48, 52];
    const { loops, memory, places } = made(rows * step, 1);
    const [p, scale] = places as [number, number];
    for (let i = 0; i < rows * step; i++) memory[p + i]! *= [1, 30, 500, 0][Math.floor(i / step)]!;
    memory[scale] = 0.25;
    const before = memory.slice(p, p + rows * step);
    loops.softmax(p, rows, count, step, scale);
    for (let row = 0; row < rows; row++) {
      const own = [...before.subarray(row * step, row * step + count)];
      const most = Math.max(...own);
      const raised = own.map((v) => Math.exp((v - most) * 0.25));
      const sum = raised.reduce((a, b) => a + b, 0);
      const wanted = raised.map((v) => v / sum);
      expect(furthest(memory, p + row * step, wanted)).toBeLessThan(1e-6);
      expect(memory[p + row * step + count]).toBe(before[row * step + count]);
    }
  });

  it('bends numbers like the gaussian error linear unit', () => {
    const { loops, memory, places } = made(8);
    const [p] = places as [number];
    // From a table of the normal distribution.
    const known = [
      [-3, -0.0040497],
      [-1, -0.1586553],
      [-0.5, -0.1542688],
      [0, 0],
      [0.5, 0.3457312],
      [1, 0.8413447],
      [3, 2.9959503],
      [20, 20],
    ] as const;
    memory.set(
      known.map(([x]) => x),
      p,
    );
    loops.gelu(p, 8);
    const wanted = known.map(([, y]) => y);
    expect(furthest(memory, p, wanted)).toBeLessThan(1e-6);
  });
});
