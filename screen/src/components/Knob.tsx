import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useKeyBurst } from '../api/key-burst.ts';
import { useMixPreview, type PreviewSpec } from '../api/preview.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { SETTLE_MS } from './Fader.tsx';
import { useEscape } from './use-held.ts';

interface Props {
  label: string;
  /** What it does, under the pointer. */
  title?: string;
  /** 0..1 position of the knob. */
  value: number;
  /** Text under the knob for a position. */
  display: (unit: number) => string;
  /** Called once when a turn ends (release, key up, double-click reset). */
  onCommit: (unit: number) => unknown;
  /** What the engine plays while the knob is held, and the value it gets for a position. */
  preview?: PreviewSpec & { value: (unit: number) => number };
  resetTo?: number;
  size?: number;
  ariaText?: (unit: number) => string;
}

const DRAG_PX = 160;

/**
 * The mockup's knob (an arc from -135°), turned by dragging: up or right is more, down or left
 * is less (the two add up, so a hand that expects either way of turning gets an answer).
 */
export function Knob({
  label,
  title,
  value,
  display,
  onCommit,
  preview,
  resetTo,
  size = 46,
  ariaText,
}: Props) {
  const live = useMixPreview(preview);
  const [local, setLocal] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; v: number; id: number; moved: boolean } | null>(null);
  const burst = useKeyBurst();
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = local ?? value;

  // The core's value replaces ours as soon as it changes, except in the hand (as on a fader).
  useEffect(() => {
    if (!drag.current) setLocal(null);
  }, [value]);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );

  const holdLocal = () => {
    if (settle.current) clearTimeout(settle.current);
    settle.current = null;
  };
  // A refused or unchanged value must not stay on screen as if it were the song's.
  const commit = (unit: number) => {
    const sent = onCommit(unit);
    holdLocal();
    settle.current = setTimeout(() => {
      if (!drag.current) setLocal(null);
    }, SETTLE_MS);
    return sent;
  };

  const cancel = () => {
    drag.current = null;
    esc.end();
    setLocal(null);
    void live.finish();
  };
  const esc = useEscape(cancel);

  const c = size / 2;
  const r = c - 3;
  const ar = r - 6;
  const a0 = -135;
  const a = a0 + 270 * shown;
  const pt = (ang: number, rr: number) => [
    c + rr * Math.sin((ang * Math.PI) / 180),
    c - rr * Math.cos((ang * Math.PI) / 180),
  ];
  const [sx, sy] = pt(a0, ar);
  const [ex, ey] = pt(a, ar);
  const [lx, ly] = pt(a, ar - 2);
  const large = a - a0 > 180 ? 1 : 0;

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    holdLocal();
    burst.take();
    drag.current = { x: e.clientX, y: e.clientY, v: shown, id: e.pointerId, moved: false };
    esc.begin();
    live.start();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && !passedThreshold(e.clientX - d.x, e.clientY - d.y)) return;
    d.moved = true;
    const fine = e.shiftKey ? 0.25 : 1;
    const travel = d.y - e.clientY + (e.clientX - d.x);
    const next = Math.min(1, Math.max(0, d.v + (travel / DRAG_PX) * fine));
    setLocal(next);
    if (preview) live.push(preview.value(next));
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    esc.end();
    if (local !== null && Math.abs(local - value) > 1e-6) {
      const unit = local;
      void live.finish(() => commit(unit));
    } else {
      setLocal(null);
      void live.finish();
    }
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    // Alt+← and Alt+→ move the chosen clips, wherever the focus was left.
    if (e.altKey) return;
    const step = e.shiftKey ? 0.01 : 0.04;
    const delta =
      e.key === 'ArrowUp' || e.key === 'ArrowRight'
        ? step
        : e.key === 'ArrowDown' || e.key === 'ArrowLeft'
          ? -step
          : 0;
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    // A drag that is running keeps its value.
    if (drag.current) return;
    const next = Math.min(1, Math.max(0, shown + delta));
    setLocal(next);
    holdLocal();
    burst.press(
      e.currentTarget,
      () => commit(next),
      () => setLocal(null),
    );
  };

  return (
    <div
      className="knob"
      role="slider"
      tabIndex={0}
      aria-label={label}
      title={title}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(shown * 100)}
      aria-valuetext={ariaText ? ariaText(shown) : display(shown)}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onDoubleClick={() => {
        if (resetTo !== undefined) void commit(resetTo);
      }}
      onKeyDown={key}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={c}
          cy={c}
          r={r - 1}
          style={{ fill: 'var(--panel)', stroke: 'var(--ink)', strokeWidth: 3 }}
        />
        {shown > 0.001 && (
          <path
            d={`M${sx} ${sy} A${ar} ${ar} 0 ${large} 1 ${ex} ${ey}`}
            style={{ fill: 'none', stroke: 'var(--knob)', strokeWidth: 5 }}
          />
        )}
        <line
          x1={c}
          y1={c}
          x2={lx}
          y2={ly}
          style={{ stroke: 'var(--ink)', strokeWidth: 3, strokeLinecap: 'square' }}
        />
      </svg>
      <b className="disp">{display(shown)}</b>
      <span className="lbl">{label}</span>
    </div>
  );
}
