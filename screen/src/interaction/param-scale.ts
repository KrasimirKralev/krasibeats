// Knob travel for effect parameters: frequencies and times feel right on a log scale.
import type { ParamSpec } from '../../../core/src/model/effects.ts';

export function isLog(spec: ParamSpec): boolean {
  return (spec.unit === 'Hz' || spec.unit === 'ms') && spec.min > 0 && spec.max / spec.min >= 8;
}

/** Value -> 0..1 knob position. */
export function toUnit(value: number, spec: ParamSpec): number {
  const v = Math.min(spec.max, Math.max(spec.min, value));
  if (isLog(spec)) return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
  return (v - spec.min) / (spec.max - spec.min);
}

/** 0..1 knob position -> value, rounded to a step that reads well. */
export function fromUnit(unit: number, spec: ParamSpec): number {
  const u = Math.min(1, Math.max(0, unit));
  const raw = isLog(spec)
    ? spec.min * Math.pow(spec.max / spec.min, u)
    : spec.min + u * (spec.max - spec.min);
  return Math.min(spec.max, Math.max(spec.min, roundParam(raw, spec)));
}

export function roundParam(value: number, spec: ParamSpec): number {
  const step = stepFor(value, spec);
  return Math.round(value / step) * step;
}

function stepFor(value: number, spec: ParamSpec): number {
  switch (spec.unit) {
    case 'Hz':
      return value >= 1000 ? 10 : 1;
    case 'ms':
      return value < 10 ? 0.1 : 1;
    case 'dB':
    case ':1':
      return 0.1;
    case 'q':
      return 0.01;
    case '%':
      return 1;
    default:
      return 0.01;
  }
}
