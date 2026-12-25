import { describe, expect, it } from 'vitest';
import { GRIDS } from '../../../core/src/model/time.ts';
import { DRUM_STEPS } from './drum-grid.ts';
import { GRID_WORDS, quantizeText, staysAtEnd } from './quantize.ts';

describe('QUANTIZE', () => {
  it('offers every grid of the core, in its order, and every one the drum grid shows', () => {
    expect(Object.keys(GRID_WORDS)).toEqual(Object.keys(GRIDS));
    expect(Object.keys(GRID_WORDS)).toEqual(expect.arrayContaining(Object.keys(DRUM_STEPS)));
    expect(GRID_WORDS['1/16']).toBe('1/16');
    expect(GRID_WORDS['1/8T']).toBe('1/8 TRIPLET');
  });

  it('says what became of the hits', () => {
    expect(quantizeText('1/16', 12, 0)).toBe('Quantized to 1/16: 12 hits moved · CTRL+Z undoes it');
    expect(quantizeText('1/8T', 1, 0)).toBe(
      'Quantized to 1/8 TRIPLET: 1 hit moved · CTRL+Z undoes it',
    );
    // The core keeps the louder of two that come to lie on one line.
    expect(quantizeText('1/8', 5, 2)).toBe(
      'Quantized to 1/8: 5 hits moved, 2 dropped where two met · CTRL+Z undoes it',
    );
    expect(quantizeText('1/4', 0, 0)).toBe('Every hit is on the 1/4 grid already');
  });

  it('tells of the hits it leaves: those played just before the end belong to the next bar', () => {
    const at = (beat: number) => ({ id: `n${beat}`, beat, drum: 'kick' as const, velocity: 100 });
    const clip = { start: 80, length: 16, notes: [at(0), at(4.02), at(15.8), at(15.96)] };
    expect(staysAtEnd(clip, '1/16')).toBe(1);
    expect(staysAtEnd(clip, '1/4')).toBe(2);
    expect(staysAtEnd({ ...clip, notes: [at(0), at(15.75)] }, '1/16')).toBe(0);
    expect(quantizeText('1/16', 5, 0, 1)).toBe(
      'Quantized to 1/16: 5 hits moved, 1 just before the end stays · CTRL+Z undoes it',
    );
    expect(quantizeText('1/16', 0, 0, 2)).toBe('No hit moved: 2 just before the end stay');
  });
});
