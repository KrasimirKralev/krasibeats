import { describe, expect, it } from 'vitest';
import { EFFECT_PARAMS } from '../../../core/src/model/effects.ts';
import { fromUnit, isLog, toUnit } from './param-scale.ts';

describe('param scale', () => {
  const freq = EFFECT_PARAMS.eq.highFreq!;
  const gain = EFFECT_PARAMS.eq.lowGain!;
  it('uses a log scale for wide Hz and ms ranges', () => {
    expect(isLog(freq)).toBe(true);
    expect(isLog(gain)).toBe(false);
    expect(isLog(EFFECT_PARAMS.delay.time!)).toBe(true);
    expect(isLog(EFFECT_PARAMS.delay.mix!)).toBe(false);
  });

  it('maps the range ends to 0 and 1 and round-trips', () => {
    expect(toUnit(freq.min, freq)).toBe(0);
    expect(toUnit(freq.max, freq)).toBeCloseTo(1, 9);
    expect(toUnit(0, gain)).toBe(0.5);
    for (const [name, spec] of Object.entries(EFFECT_PARAMS.compressor)) {
      const back = fromUnit(toUnit(spec.default, spec), spec);
      expect(Math.abs(back - spec.default), name).toBeLessThanOrEqual(
        Math.max(0.11, spec.default * 0.01),
      );
    }
  });

  it('clamps and rounds to readable steps', () => {
    expect(fromUnit(2, gain)).toBe(18);
    expect(fromUnit(-1, gain)).toBe(-18);
    expect(Number.isInteger(fromUnit(0.37, EFFECT_PARAMS.delay.mix!))).toBe(true);
    expect(fromUnit(0.5, freq) % 10).toBe(0);
  });
});
