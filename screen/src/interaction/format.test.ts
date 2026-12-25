import { describe, expect, it } from 'vitest';
import { EFFECT_PARAMS } from '../../../core/src/model/effects.ts';
import {
  barBeatSixteenth,
  barNumber,
  beatsPerBar,
  beatsToSeconds,
  formatBarBeat,
  formatDb,
  formatPan,
  formatParam,
  formatTime,
} from './format.ts';

describe('format', () => {
  it('prints bar.beat.sixteenth like the mockup', () => {
    expect(formatBarBeat(96, [4, 4])).toBe('25.1.1');
    expect(formatBarBeat(0, [4, 4])).toBe('1.1.1');
    expect(formatBarBeat(97.75, [4, 4])).toBe('25.2.4');
    expect(barBeatSixteenth(95.9999999, [4, 4])).toEqual([25, 1, 1]);
    expect(formatBarBeat(3, [3, 4])).toBe('2.1.1');
    // 6/8: a bar is 3 quarter notes, the beat unit is an eighth.
    expect(beatsPerBar([6, 8])).toBe(3);
    expect(formatBarBeat(3.5, [6, 8])).toBe('2.2.1');
    expect(barNumber(96, [4, 4])).toBe(25);
  });

  it('prints time as mm:ss.mmm', () => {
    expect(formatTime(beatsToSeconds(96, 120))).toBe('00:48.000');
    expect(formatTime(61.2345)).toBe('01:01.235');
    expect(formatTime(3725)).toBe('1:02:05.000');
    expect(formatTime(-1)).toBe('00:00.000');
  });

  it('prints dB, pan and parameter values', () => {
    expect(formatDb(-10.5)).toBe('-10.5');
    expect(formatDb(-60)).toBe('-INF');
    expect(formatDb(0)).toBe('0.0');
    expect(formatPan(1)).toBe('R100');
    expect(formatPan(-1)).toBe('L100');
    expect(formatPan(0.004)).toBe('C');
    expect(formatPan(-0.25)).toBe('L25');
    expect(formatParam(2500, EFFECT_PARAMS.eq.mid2Freq!)).toBe('2.50 kHz');
    expect(formatParam(100, EFFECT_PARAMS.eq.lowFreq!)).toBe('100 Hz');
    expect(formatParam(-18, EFFECT_PARAMS.compressor.threshold!)).toBe('-18.0 dB');
    expect(formatParam(4, EFFECT_PARAMS.compressor.ratio!)).toBe('4.0:1');
    expect(formatParam(1, EFFECT_PARAMS.gate.attack!)).toBe('1.0 ms');
    expect(formatParam(30, EFFECT_PARAMS.delay.feedback!)).toBe('30%');
  });
});
