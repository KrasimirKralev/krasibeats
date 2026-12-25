import { useEffect, useRef } from 'react';
import { EFFECT_LABELS, EFFECT_PARAMS } from '../../../core/src/model/effects.ts';
import { EFFECT_TYPES, type Effect, type Song } from '../../../core/src/model/types.ts';
import { run, setUi, ui, useStore } from '../api/store.ts';
import { formatParam } from '../interaction/format.ts';
import { fromUnit, toUnit } from '../interaction/param-scale.ts';
import { EFFECT_WORDS, KNOB_WORDS } from '../interaction/signs.ts';
import { Knob } from './Knob.tsx';

const FX_COLOR: Record<Effect['type'], string> = {
  gate: 'var(--c-green)',
  eq: 'var(--c-blue)',
  compressor: 'var(--c-orange)',
  delay: 'var(--c-pink)',
  reverb: 'var(--c-yellow)',
  limiter: 'var(--c-orange)',
};

export function effectsOf(song: Song, target: string): Effect[] | null {
  if (target === 'reverb') return song.reverb.effects;
  if (target === 'master') return song.master.effects;
  return song.tracks.find((t) => t.id === target)?.effects ?? null;
}

function targetName(song: Song, target: string): string {
  if (target === 'reverb') return 'REVERB';
  if (target === 'master') return 'MASTER';
  return song.tracks.find((t) => t.id === target)?.name ?? '';
}

/** Keeps a popover inside the window. */
function place(x: number, y: number, w: number, h: number): { left: number; top: number } {
  return {
    left: Math.max(8, Math.min(x, window.innerWidth - w - 16)),
    top: Math.max(8, Math.min(y, window.innerHeight - h - 16)),
  };
}

function useClickOutside(onOutside: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current && !ref.current.contains(t) && !t.closest('.ins')) cb.current();
    };
    window.addEventListener('pointerdown', down);
    return () => window.removeEventListener('pointerdown', down);
  }, []);
  return ref;
}

/** The menu of the six effects for an empty slot. */
export function AddEffectMenu() {
  const add = useStore(ui, (s) => s.addFx);
  const ref = useClickOutside(() => setUi({ addFx: null }));
  if (!add) return null;
  const pos = place(add.x, add.y, 230, 250);
  return (
    <div ref={ref} className="pop menu box" role="menu" aria-label="Add an effect" style={pos}>
      <div className="sect lbl">Add effect</div>
      {EFFECT_TYPES.map((type, i) => (
        <button
          key={type}
          type="button"
          role="menuitem"
          className="item"
          autoFocus={i === 0}
          title={EFFECT_WORDS[type]}
          onClick={async () => {
            setUi({ addFx: null });
            const at = add.index === undefined ? {} : { index: add.index };
            const res = await run<{ effectId: string }>('effect.add', {
              target: add.target,
              type,
              ...at,
            });
            if (res?.result?.effectId)
              setUi({
                fx: { target: add.target, effectId: res.result.effectId, x: add.x, y: add.y },
              });
          }}
        >
          <i style={{ background: FX_COLOR[type] }} />
          {EFFECT_LABELS[type]}
        </button>
      ))}
    </div>
  );
}

/** One knob per parameter (effect.set on release), on/off, move and remove. */
export function EffectEditor({ song }: { song: Song }) {
  const fx = useStore(ui, (s) => s.fx);
  const ref = useClickOutside(() => setUi({ fx: null }));
  if (!fx) return null;
  const list = effectsOf(song, fx.target);
  const index = list?.findIndex((e) => e.id === fx.effectId) ?? -1;
  const effect = list && index >= 0 ? list[index] : undefined;
  if (!list || !effect) return null;
  const specs = Object.entries(EFFECT_PARAMS[effect.type]);
  const pos = place(fx.x, fx.y, 360, 300);
  const base = { target: fx.target, effectId: effect.id };

  return (
    <div
      ref={ref}
      className="pop fxed card box"
      role="dialog"
      aria-label={`${EFFECT_LABELS[effect.type]} on ${targetName(song, fx.target)}`}
      style={pos}
    >
      <div className="chead">
        <span>
          {targetName(song, fx.target)} · {EFFECT_LABELS[effect.type]}
        </span>
        <button
          type="button"
          className={`onoff${effect.on ? ' on' : ''}`}
          aria-pressed={effect.on}
          aria-label={`${EFFECT_LABELS[effect.type]} ${effect.on ? 'on' : 'off'}`}
          onClick={() => void run('effect.toggle', { ...base, on: !effect.on })}
        >
          {effect.on ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          className="onoff"
          aria-label="Close the effect editor"
          onClick={() => setUi({ fx: null })}
        >
          ✕
        </button>
      </div>
      <div className="cbody">
        {specs.map(([name, spec]) => (
          <Knob
            key={name}
            label={spec.label}
            title={KNOB_WORDS[effect.type][name]}
            size={42}
            value={toUnit(effect.params[name] ?? spec.default, spec)}
            display={(u) => formatParam(fromUnit(u, spec), spec)}
            resetTo={toUnit(spec.default, spec)}
            onCommit={(u) =>
              void run('effect.set', { ...base, params: { [name]: fromUnit(u, spec) } })
            }
          />
        ))}
      </div>
      <div className="facts">
        <button
          type="button"
          className="mini"
          disabled={index <= 0}
          aria-label="Move earlier in the chain"
          onClick={() => void run('effect.move', { ...base, toIndex: index - 1 })}
        >
          ◀ Earlier
        </button>
        <button
          type="button"
          className="mini"
          disabled={index >= list.length - 1}
          aria-label="Move later in the chain"
          onClick={() => void run('effect.move', { ...base, toIndex: index + 1 })}
        >
          Later ▶
        </button>
        <button
          type="button"
          className="mini"
          aria-label="Add an effect after this one"
          onClick={() =>
            setUi({ fx: null, addFx: { target: fx.target, x: fx.x, y: fx.y, index: index + 1 } })
          }
        >
          + Add
        </button>
        <button
          type="button"
          className="mini danger"
          style={{ marginLeft: 'auto' }}
          onClick={() => {
            setUi({ fx: null });
            void run('effect.remove', base);
          }}
        >
          Remove
        </button>
      </div>
    </div>
  );
}
