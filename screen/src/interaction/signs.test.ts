import { describe, expect, it } from 'vitest';
import { EFFECT_PARAMS } from '../../../core/src/model/effects.ts';
import { EFFECT_TYPES } from '../../../core/src/model/types.ts';
import { EFFECT_WORDS, KNOB_WORDS } from './signs.ts';

describe('the words under the pointer', () => {
  it.each(EFFECT_TYPES)('%s: the effect and every knob it has say what they do', (type) => {
    expect(EFFECT_WORDS[type]).toMatch(/\S/);
    expect(Object.keys(KNOB_WORDS[type])).toEqual(Object.keys(EFFECT_PARAMS[type]));
    for (const words of Object.values(KNOB_WORDS[type])) expect(words).toMatch(/^\S.{8,70}\S$/);
  });
});
