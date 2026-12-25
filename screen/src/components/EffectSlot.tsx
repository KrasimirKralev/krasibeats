import type { MouseEvent } from 'react';
import { EFFECT_LABELS } from '../../../core/src/model/effects.ts';
import type { Effect } from '../../../core/src/model/types.ts';
import { setUi } from '../api/store.ts';
import { EFFECT_WORDS } from '../interaction/signs.ts';

const SHORT: Record<Effect['type'], string> = {
  gate: 'GATE',
  eq: 'EQ',
  compressor: 'COMP',
  delay: 'DELAY',
  reverb: 'REVERB',
  limiter: 'LIMITER',
};

function anchor(e: MouseEvent<HTMLElement>): { x: number; y: number } {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 6 };
}

/**
 * The strip's insert slots: one per effect, then dashed "+" slots up to three rows. A full strip
 * shows no "+" (as in the mockup); its effects' editors offer "+ Add after".
 */
export function EffectSlots({
  target,
  effects,
  slots = 3,
}: {
  target: string;
  effects: Effect[];
  slots?: number;
}) {
  const empties = Math.max(0, slots - effects.length);
  return (
    <div className="ins">
      {effects.map((fx) => (
        <button
          key={fx.id}
          type="button"
          className={fx.on ? '' : 'off'}
          aria-label={`${EFFECT_LABELS[fx.type]}${fx.on ? '' : ' (off)'}: open the editor`}
          title={`${EFFECT_LABELS[fx.type]}: ${EFFECT_WORDS[fx.type]}`}
          onClick={(e) => setUi({ fx: { target, effectId: fx.id, ...anchor(e) }, addFx: null })}
        >
          {SHORT[fx.type]}
        </button>
      ))}
      {Array.from({ length: empties }, (_, i) => (
        <button
          key={`empty-${i}`}
          type="button"
          className="empty"
          aria-label="Add an effect"
          onClick={(e) => setUi({ addFx: { target, ...anchor(e) }, fx: null })}
        >
          +
        </button>
      ))}
    </div>
  );
}
