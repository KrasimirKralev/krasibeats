import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import type { Beats, Song } from '../../../core/src/model/types.ts';
import { markerIsHere } from '../actions-arrange.ts';
import { addPainter, live, shownBeat } from '../api/live.ts';
import { run, setUi, ui } from '../api/store.ts';
import { beatToX, xToBeat, type View } from '../interaction/coords.ts';
import { barNumber, beatsPerBar } from '../interaction/format.ts';
import { gridStep, snapBeat } from '../interaction/snap.ts';
import { Markers } from './Markers.tsx';

interface Props {
  song: Song;
  view: View;
  width: number;
}

/** The markers stand under the bar numbers, from this far down (px). */
const MARKER_ROW = 14;
const HINT = 'CLICK: CURSOR · DRAG: LOOP';
const MARKER_HINT = `DOUBLE-CLICK: NEW MARKER · ${HINT}`;

/** Past this many pixels a press on the ruler is a drag that makes the loop, not a click. */
const DRAG_PX = 4;

/** The loop brace's edges are this wide, but never more than a third of the brace. */
const EDGE_PX = 8;

type Zone = 'range' | 'move' | 'start' | 'end';

interface LoopDrag {
  /** `range` draws a new loop; the others move the brace or one of its edges. */
  zone: Zone;
  beat0: number;
  x0: number;
  /** The loop as it was when the press began. */
  start: number;
  end: number;
  id: number;
  moved: boolean;
}

/** Labels every 1, 2, 4… bars so numbers never overlap when zoomed out. */
function labelEvery(barPx: number): number {
  let k = 1;
  while (barPx * k < 30) k *= 2;
  return k;
}

export function Ruler({ song, view, width }: Props) {
  const flag = useRef<HTMLDivElement>(null);
  const drag = useRef<LoopDrag | null>(null);
  // The click that ends a drag (or a cancelled one) must not also move the cursor.
  const swallowClick = useRef(false);
  const [preview, setPreview] = useState<{ start: number; end: number } | null>(null);
  /** The beat of a marker whose name is being typed; it is not in the song before that. */
  const [draft, setDraft] = useState<Beats | null>(null);
  const perBar = beatsPerBar(song.timeSig);
  const barPx = perBar * view.pxPerBeat;
  const every = labelEvery(barPx);
  const firstBar = Math.max(0, Math.floor(view.start / perBar));
  const lastBar = Math.ceil(xToBeat(view, width) / perBar);
  const loop = song.session.loop;
  const unit = 4 / song.timeSig[1];
  const beatPx = unit * view.pxPerBeat;

  const bars: React.ReactNode[] = [];
  for (let b = firstBar; b <= lastBar; b++) {
    if (b % every !== 0 && barPx < 5) continue;
    const x = beatToX(view, b * perBar);
    bars.push(<div key={`t${b}`} className="tick" style={{ left: x }} />);
    if (b % every === 0) {
      const beat = b * perBar;
      const inLoop = loop.on && beat >= loop.start && beat < loop.end;
      bars.push(
        <span
          key={`n${b}`}
          className={`bnum disp${inLoop ? ' inloop' : ''}`}
          style={{ left: x + 5 }}
        >
          {b + 1}
        </span>,
      );
    }
    if (beatPx >= 6) {
      for (let k = 1; k < song.timeSig[0]; k++) {
        bars.push(<div key={`m${b}.${k}`} className="mtick" style={{ left: x + k * beatPx }} />);
      }
    }
  }

  // The flag shows the bar of the play position; it moves with the play line, outside React.
  useEffect(() => {
    let lastText = '';
    return addPainter((now) => {
      const el = flag.current;
      if (!el) return;
      const u = ui.get();
      const t = live.transport;
      const beat = shownBeat(t, live.tempo, live.loop, now, u.cursor);
      const x = beatToX(u.view, beat);
      el.style.transform = `translateX(${Math.round(x - 3)}px)`;
      el.style.visibility = x < -40 || x > u.laneWidth + 4 ? 'hidden' : 'visible';
      const text = `▶${barNumber(beat, song.timeSig)}`;
      if (text !== lastText) {
        el.textContent = text;
        lastText = text;
      }
    });
  }, [song.timeSig]);

  // Esc drops a drag in progress, and only that (not the selection as well).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      drag.current = null;
      swallowClick.current = true;
      setPreview(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const snapped = (beat: number) => {
    const u = ui.get();
    return Math.max(0, snapBeat(beat, gridStep(u.grid, song.timeSig), u.snap));
  };
  const beatAt = (e: { clientX: number; currentTarget: Element }) =>
    xToBeat(ui.get().view, e.clientX - e.currentTarget.getBoundingClientRect().left);

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    setUi({ cursor: snapped(beatAt(e)), selection: null });
  };

  const inMarkerRow = (e: { clientY: number; currentTarget: Element }) =>
    e.clientY - e.currentTarget.getBoundingClientRect().top >= MARKER_ROW;
  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    const beat = snapped(beatAt(e));
    if (inMarkerRow(e) && !markerIsHere(beat)) setDraft(beat);
  };

  /**
   * On the brace of a loop that is on: its edges resize, its body moves. Anywhere else, and over
   * the dashed brace of a loop that is off, a drag draws a new loop and turns it on.
   */
  const zoneAt = (e: { clientX: number; currentTarget: Element }): Zone => {
    if (!loop.on || loop.end <= loop.start) return 'range';
    const u = ui.get();
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const x0 = beatToX(u.view, loop.start);
    const x1 = beatToX(u.view, loop.end);
    if (x < x0 || x > x1) return 'range';
    const edge = Math.min(EDGE_PX, (x1 - x0) / 3);
    if (x - x0 <= edge) return 'start';
    if (x1 - x <= edge) return 'end';
    return 'move';
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    swallowClick.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      zone: zoneAt(e),
      beat0: beatAt(e),
      x0: e.clientX,
      start: loop.start,
      end: loop.end,
      id: e.pointerId,
      moved: false,
    };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) {
      const zone = zoneAt(e);
      e.currentTarget.style.cursor = zone === 'move' ? 'grab' : zone === 'range' ? '' : 'ew-resize';
      const hint = inMarkerRow(e) ? MARKER_HINT : HINT;
      if (ui.get().hint !== hint) setUi({ hint });
      return;
    }
    if (d.id !== e.pointerId) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) <= DRAG_PX) return;
    d.moved = true;
    swallowClick.current = true;
    if (d.zone === 'range') {
      const a = snapped(d.beat0);
      const b = snapped(beatAt(e));
      setPreview({ start: Math.min(a, b), end: Math.max(a, b) });
      return;
    }
    // The brace follows the pointer's travel, so grabbing it off its edge does not make it jump.
    const u = ui.get();
    const travel = (e.clientX - d.x0) / u.view.pxPerBeat;
    const shortest = u.snap ? gridStep(u.grid, song.timeSig) : 1 / 16;
    if (d.zone === 'move') {
      const start = snapped(d.start + travel);
      setPreview({ start, end: start + (d.end - d.start) });
    } else if (d.zone === 'start') {
      setPreview({ start: Math.min(snapped(d.start + travel), d.end - shortest), end: d.end });
    } else {
      setPreview({ start: d.start, end: Math.max(snapped(d.end + travel), d.start + shortest) });
    }
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) return;
    const range = preview;
    const same = range && range.start === d.start && range.end === d.end;
    if (!range || range.end <= range.start || (d.zone !== 'range' && same)) {
      setPreview(null);
      return;
    }
    // One command on release. The brace stays where it was dropped until the answer: a refusal
    // (the core refuses while it records) puts it back.
    const args =
      d.zone === 'range'
        ? { on: true, start: range.start, end: range.end }
        : { start: range.start, end: range.end };
    void run('loop.set', args).finally(() => setPreview(null));
  };
  const onPointerCancel = () => {
    drag.current = null;
    setPreview(null);
  };

  const shown = preview ?? (loop.end > loop.start ? loop : null);
  const lx0 = shown ? beatToX(view, shown.start) : 0;
  const lx1 = shown ? beatToX(view, shown.end) : 0;

  return (
    <div
      className="ruler"
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={() => {
        if (ui.get().hint) setUi({ hint: null });
      }}
      onDoubleClick={onDoubleClick}
      aria-label="Ruler: click to place the cursor, drag to make the loop or move its brace"
    >
      {shown && lx1 > -10 && lx0 < width + 10 && (
        <div
          className={`loopr${loop.on || preview ? '' : ' off'}`}
          style={{ left: lx0, width: Math.max(6, lx1 - lx0) }}
        />
      )}
      {bars}
      <Markers
        song={song}
        view={view}
        width={width}
        draft={draft}
        onDraftDone={() => setDraft(null)}
      />
      <div ref={flag} className="playhead disp" aria-hidden="true" />
    </div>
  );
}
