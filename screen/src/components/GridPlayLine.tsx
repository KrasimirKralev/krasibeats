import { useEffect, useRef, type RefObject } from 'react';
import type { Clip } from '../../../core/src/model/types.ts';
import { addPainter, live, shownBeat } from '../api/live.ts';
import { setUi, ui } from '../api/store.ts';
import { columnCount, gridPage, playLineX } from '../interaction/drum-grid.ts';

interface Props {
  clip: Pick<Clip, 'start' | 'length'>;
  step: number;
  cellW: number;
  /** The names of the rows, which stay in sight at the left when the columns scroll. */
  labelW: number;
  /** What scrolls when the columns are wider than the window, and its width. */
  box: RefObject<HTMLDivElement | null>;
  width: number;
  /** Set while a hit or a note is in the hand: the columns do not move under it. */
  held: RefObject<unknown>;
}

/**
 * The song's play line over the hits or the notes, while the song is in this clip. A grid wider than its window
 * runs after it under the one FOLLOW of the song: scrolled by hand while the song plays, it lets go.
 */
export function GridPlayLine({ clip, step, cellW, labelW, box, width, held }: Props) {
  const line = useRef<HTMLDivElement>(null);
  /** Where the columns are scrolled to, as far as the line knows. */
  const left = useRef(0);
  const { start, length } = clip;
  const all = columnCount(length, step) * cellW;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onScroll = () => {
      const from = left.current;
      const to = el.scrollLeft;
      left.current = to;
      // The line's own page, or up and down.
      if (Math.abs(to - from) < 1) return;
      // The columns or the window changed, and the browser took back what was too far: only then
      // does a way to the left end at the right end.
      if (to < from && to > el.scrollWidth - el.clientWidth - 1) return;
      const { playing, recording, countIn } = live.transport;
      if (playing || recording || countIn) setUi({ follow: false });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [box]);

  // Every frame outside React, as the line in the song.
  useEffect(
    () =>
      addPainter((now) => {
        const el = line.current;
        if (!el) return;
        const { transport, tempo, loop } = live;
        const { cursor, follow } = ui.get();
        const beat = shownBeat(transport, tempo, loop, now, cursor);
        const x = playLineX(beat, { start, length }, step, cellW);
        el.hidden = x === null;
        if (x === null) return;
        el.style.transform = `translateX(${x}px)`;

        const rolling = transport.playing || transport.recording;
        if (!rolling || !follow || held.current || !box.current) return;
        const to = gridPage(x, left.current, width - labelW, all);
        // A count-in runs through what is before the take: the take's place stays in sight.
        if (to === left.current || (transport.countIn && to < left.current)) return;
        box.current.scrollLeft = to;
        left.current = box.current.scrollLeft;
      }),
    [box, held, start, length, step, cellW, labelW, width, all],
  );

  return (
    <div className="dplays" style={{ left: labelW, width: all }} aria-hidden="true">
      <div ref={line} className="dplay" hidden />
    </div>
  );
}
