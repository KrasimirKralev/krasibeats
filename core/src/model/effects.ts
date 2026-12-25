// One table of effect parameters, shared by the core, the screen and the engine (by name).
import type { EffectType } from './types.ts';

export interface ParamSpec {
  label: string;
  min: number;
  max: number;
  default: number;
  unit: 'dB' | 'Hz' | 'ms' | '%' | ':1' | 'q' | '';
}

export const EFFECT_PARAMS: Record<EffectType, Record<string, ParamSpec>> = {
  gate: {
    threshold: { label: 'THRESH', min: -80, max: 0, default: -50, unit: 'dB' },
    attack: { label: 'ATTACK', min: 0.1, max: 50, default: 1, unit: 'ms' },
    release: { label: 'RELEASE', min: 5, max: 1000, default: 120, unit: 'ms' },
  },
  eq: {
    lowFreq: { label: 'LOW', min: 20, max: 500, default: 100, unit: 'Hz' },
    lowGain: { label: 'LOW GAIN', min: -18, max: 18, default: 0, unit: 'dB' },
    mid1Freq: { label: 'MID 1', min: 100, max: 4000, default: 500, unit: 'Hz' },
    mid1Gain: { label: 'MID 1 GAIN', min: -18, max: 18, default: 0, unit: 'dB' },
    mid1Q: { label: 'MID 1 Q', min: 0.3, max: 8, default: 1, unit: 'q' },
    mid2Freq: { label: 'MID 2', min: 500, max: 10000, default: 2500, unit: 'Hz' },
    mid2Gain: { label: 'MID 2 GAIN', min: -18, max: 18, default: 0, unit: 'dB' },
    mid2Q: { label: 'MID 2 Q', min: 0.3, max: 8, default: 1, unit: 'q' },
    highFreq: { label: 'HIGH', min: 2000, max: 18000, default: 8000, unit: 'Hz' },
    highGain: { label: 'HIGH GAIN', min: -18, max: 18, default: 0, unit: 'dB' },
  },
  compressor: {
    threshold: { label: 'THRESH', min: -60, max: 0, default: -18, unit: 'dB' },
    ratio: { label: 'RATIO', min: 1, max: 20, default: 4, unit: ':1' },
    attack: { label: 'ATTACK', min: 0.3, max: 200, default: 10, unit: 'ms' },
    release: { label: 'RELEASE', min: 10, max: 1000, default: 120, unit: 'ms' },
    output: { label: 'OUTPUT', min: -12, max: 24, default: 0, unit: 'dB' },
  },
  delay: {
    time: { label: 'TIME', min: 10, max: 2000, default: 375, unit: 'ms' },
    feedback: { label: 'FEEDBACK', min: 0, max: 95, default: 30, unit: '%' },
    mix: { label: 'MIX', min: 0, max: 100, default: 25, unit: '%' },
  },
  reverb: {
    size: { label: 'SIZE', min: 0, max: 100, default: 60, unit: '%' },
    damping: { label: 'DAMP', min: 0, max: 100, default: 50, unit: '%' },
    width: { label: 'WIDTH', min: 0, max: 100, default: 100, unit: '%' },
    mix: { label: 'MIX', min: 0, max: 100, default: 30, unit: '%' },
  },
  limiter: {
    ceiling: { label: 'CEILING', min: -12, max: 0, default: -1, unit: 'dB' },
    release: { label: 'RELEASE', min: 1, max: 500, default: 60, unit: 'ms' },
  },
};

export const EFFECT_LABELS: Record<EffectType, string> = {
  gate: 'NOISE GATE',
  eq: 'EQ',
  compressor: 'COMPRESSOR',
  delay: 'DELAY',
  reverb: 'REVERB',
  limiter: 'LIMITER',
};

export function defaultParams(type: EffectType): Record<string, number> {
  return Object.fromEntries(
    Object.entries(EFFECT_PARAMS[type]).map(([name, spec]) => [name, spec.default]),
  );
}

/** Clamps every known param into its range and drops unknown names. */
export function sanitizeParams(
  type: EffectType,
  params: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, spec] of Object.entries(EFFECT_PARAMS[type])) {
    const value = params[name];
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[name] = Math.min(spec.max, Math.max(spec.min, value));
    }
  }
  return out;
}
