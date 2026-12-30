import { useEffect, useRef, useState } from 'react';
import { useKeyBurst } from '../api/key-burst.ts';
import { useMixPreview } from '../api/preview.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { formatDb } from '../interaction/format.ts';
import { SETTLE_MS } from './Fader.tsx';
import { useEscape } from './use-held.ts';

interface Props {
  /** The track or the group that is previewed while it is held. */
  target: string;
  name: string;
  db: number;
  /** The command of the release; its answer is null when the core refused. */
  send: (db: number) => Promise<unknown>;
  /** The mouse takes it. */
  onHold: () => void;
}

const inRange = (db: number) => Math.round(Math.min(6, Math.max(-60, db)) * 10) / 10;

/** A header's dB readout doubles as a small volume control: drag it up or down. */
export function LevelDrag({ target, name, db: level, send, onHold }: Props) {
  const [local, setLocal] = useState<number | null>(null);
  const drag = useRef<{ y: number; db: number; id: number; moved: boolean } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burst = useKeyBurst();
  // Not while it is held, as on a fader: the drag's value was wiped and its release sent nothing.
  useEffect(() => {
    if (!drag.current) setLocal(null);
  }, [level]);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );
  const shown = local ?? level;
  const live = useMixPreview({ target, kind: 'volume' });
  /** The song's own level is back, and nothing is sent. */
  const cancel = () => {
    drag.current = null;
    esc.end();
    setLocal(null);
    void live.finish();
  };
  const esc = useEscape(cancel);
  // As on the tempo box: a refused level goes at once, one the core left as it was after
  // SETTLE_MS, and a drag that is running keeps its value.
  const commit = (db: number) => {
    if (db === level) {
      setLocal(null);
      return null;
    }
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      if (!drag.current) setLocal(null);
    }, SETTLE_MS);
    return send(db).then((res) => {
      if (!res && !drag.current) setLocal(null);
      return res;
    });
  };
  return (
    <span
      className="hdb"
      role="slider"
      tabIndex={0}
      aria-label={`${name} volume`}
      aria-valuemin={-60}
      aria-valuemax={6}
      aria-valuenow={shown}
      aria-valuetext={`${formatDb(shown)} dB`}
      title="Drag up or down to change the volume"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Not a drag of the header, and never the start of a text selection or a text drag.
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus();
        onHold();
        if (settle.current) clearTimeout(settle.current);
        settle.current = null;
        // A key burst not sent yet goes: the drag goes on from the value shown.
        burst.take();
        drag.current = { y: e.clientY, db: shown, id: e.pointerId, moved: false };
        esc.begin();
        live.start();
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const up = d.y - e.clientY;
        if (!d.moved && !passedThreshold(0, up)) return;
        d.moved = true;
        const db = inRange(d.db + up * 0.25);
        setLocal(db);
        live.push(db);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        drag.current = null;
        esc.end();
        const value = local;
        void live.finish(value === null ? undefined : () => commit(value));
      }}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0;
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        // A drag that is running keeps its value; the arrow goes nowhere else either.
        if (drag.current) return;
        // Each press builds on the value shown, not on the song's: presses that came before the
        // core's answer were lost (three made +0.5 dB). One command once the keys settle, as on
        // a fader, so a held key is one undo step; each press is heard at once, as a drag is.
        const next = inRange(shown + step);
        setLocal(next);
        if (settle.current) clearTimeout(settle.current);
        settle.current = null;
        if (burst.press(e.currentTarget, () => void live.finish(() => commit(next)), cancel))
          live.start();
        live.push(next);
      }}
    >
      {formatDb(shown)} dB
    </span>
  );
}
