import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useKeyBurst } from '../api/key-burst.ts';
import { useMixPreview, type PreviewSpec } from '../api/preview.ts';
import { pastThreshold } from '../interaction/drag.ts';
import { FADER_MARKS, faderDb, faderPos } from '../interaction/fader.ts';
import { formatDb } from '../interaction/format.ts';
import { useEscape } from './use-held.ts';

/** How long a committed value waits for the core before the fader shows the core's value again. */
export const SETTLE_MS = 2000;

interface Props {
  label: string;
  db: number;
  /** The one command of a drag; its promise tells when the core has answered. */
  onCommit: (db: number) => unknown;
  /** Shows the value being dragged next to the strip. */
  onLive?: (db: number | null) => void;
  /** Whose level the engine plays while the thumb is held. */
  preview?: PreviewSpec;
  meter: ReactNode;
}

/**
 * The mockup's fader: scale, slot, thumb and a 16-segment meter. The sound follows the thumb
 * while it is dragged; the song gets one command per drag, on release.
 */
export function Fader({ label, db, onCommit, onLive, preview, meter }: Props) {
  const live = useMixPreview(preview);
  const [local, setLocal] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y0: number; db0: number } | null>(null);
  const burst = useKeyBurst();
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = local ?? db;

  // A thumb in the hand keeps the hand's value: a level that came meanwhile (the agent, a key
  // burst's own command) must not wipe it, or a release without another move sends nothing.
  useEffect(() => {
    if (!drag.current) setLocal(null);
  }, [db]);
  useEffect(() => onLive?.(local), [local, onLive]);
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
  const commit = (value: number) => {
    const sent = onCommit(value);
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

  // The level follows the pointer's travel from wherever it was pressed, once that is more than a
  // shaking hand's: a stray click on the slot never changes a level in the middle of a take.
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    holdLocal();
    burst.take();
    drag.current = { id: e.pointerId, y0: e.clientY, db0: shown };
    esc.begin();
    live.start();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const height = ref.current?.getBoundingClientRect().height ?? 0;
    if (!d || d.id !== e.pointerId || height <= 0) return;
    const travel = pastThreshold(e.clientY - d.y0);
    if (local === null && travel === 0) return;
    const next = travel === 0 ? d.db0 : faderDb(faderPos(d.db0) + travel / height);
    setLocal(next);
    live.push(next);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    esc.end();
    if (local !== null && local !== db) {
      const value = local;
      void live.finish(() => commit(value));
    } else {
      setLocal(null);
      void live.finish();
    }
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.5;
    const delta = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    // A drag that is running keeps its value.
    if (drag.current) return;
    const next = Math.round(Math.min(6, Math.max(-60, shown + delta)) * 10) / 10;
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
      ref={ref}
      className="fader"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={-60}
      aria-valuemax={6}
      aria-valuenow={shown}
      aria-valuetext={`${formatDb(shown)} dB`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onDoubleClick={() => void commit(0)}
      onKeyDown={key}
    >
      <div className="scale" aria-hidden="true">
        {FADER_MARKS.map((v) => (
          <span key={v} style={{ top: `${(faderPos(v) * 100).toFixed(1)}%` }}>
            {v > 0 ? `+${v}` : v}
          </span>
        ))}
      </div>
      <div className="slot" />
      <div
        className="thumb"
        style={{ top: `calc(${(faderPos(shown) * 100).toFixed(2)}% - 10px)` }}
      />
      {meter}
    </div>
  );
}
