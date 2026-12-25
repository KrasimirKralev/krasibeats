import { useEffect, useRef } from 'react';
import { SILENT_DB } from '../../../core/src/model/types.ts';
import { addPainter, meterDb } from '../api/live.ts';
import type { MetersEvent } from '../api/types.ts';
import { decayed, litSegments, meterLevel, segmentBand } from '../interaction/fader.ts';

interface Props {
  segments: number;
  /** Peak dBFS for this meter out of the latest meters event. */
  read: (m: MetersEvent) => number | undefined;
  className: 'vmeter' | 'hmeter';
}

/** Segment meter painted every frame from the live meters, never through React state. */
export function Meter({ segments, read, className }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cells = Array.from(el.children) as HTMLElement[];
    let shown = SILENT_DB;
    let last = performance.now();
    let lit = -1;
    return addPainter((now) => {
      shown = decayed(shown, meterDb(readRef.current, now), (now - last) / 1000);
      last = now;
      const n = litSegments(meterLevel(shown), segments);
      if (n === lit) return;
      lit = n;
      cells.forEach((cell, i) => {
        cell.className = i < n ? segmentBand(i, segments) : '';
      });
    });
  }, [segments]);

  return (
    <div ref={ref} className={className} aria-hidden="true">
      {Array.from({ length: segments }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}

export const maxPair = (pair: readonly number[] | undefined): number | undefined =>
  pair ? Math.max(pair[0] ?? SILENT_DB, pair[1] ?? SILENT_DB) : undefined;
