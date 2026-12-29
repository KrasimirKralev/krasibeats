import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  DRUM_IDS,
  type DrumClip,
  type DrumNote,
  type Song,
} from '../../../core/src/model/types.ts';
import { addNoteArgs } from '../api/contract.ts';
import { run, server, setUi, ui, useStore } from '../api/store.ts';
import {
  DRUM_LABELS,
  DRUM_STEPS,
  NEW_HIT_VELOCITY,
  barsOver,
  cellMap,
  columnByKey,
  columnCount,
  columnInSight,
  columnsBefore,
  drawnColumns,
  notesInCell,
  velocityFromDrag,
  type DrumRes,
} from '../interaction/drum-grid.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { beatsPerBar } from '../interaction/format.ts';
import { isReplacing, placeTakenBy } from '../interaction/record-job.ts';
import { findClip, type ClipRef } from '../interaction/selection.ts';
import { GridPlayLine } from './GridPlayLine.tsx';
import { QuantizeMenu } from './QuantizeMenu.tsx';
import { useEscape } from './use-held.ts';

const LABEL_W = 116;
const MIN_CELL_W = 16;
/** The row with the numbers of the bars. */
const HEAD_H = 18;

type Press = {
  note: DrumNote | null;
  drum: DrumNote['drum'];
  col: number;
  y0: number;
  x0: number;
  id: number;
  moved: boolean;
};

/** The clip's hits on a grid: click adds or removes, drag a hit up/down for velocity. */
export function DrumGrid({ song }: { song: Song }) {
  const clipId = useStore(ui, (s) => s.drumClipId);
  const wait = useStore(ui, (s) => s.clipWait);
  const rev = useStore(server, (s) => s.rev);
  const res = useStore(ui, (s) => s.drumRes);
  const records = useStore(ui, (s) => s.records);
  const last = useRef<ClipRef | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [drawn, setDrawn] = useState({ from: 0, to: 0 });
  const [velocity, setVelocity] = useState<{ noteId: string; v: number } | null>(null);
  const [focus, setFocus] = useState({ row: 0, col: 0 });
  const press = useRef<Press | null>(null);
  /** The hit in the hand stays as it was, and the release neither adds nor removes one. */
  const cancel = () => {
    press.current = null;
    esc.end();
    setVelocity(null);
  };
  const esc = useEscape(cancel);

  const found = clipId ? findClip(song, clipId) : null;
  // A record that is counted another way gets a new clip in the place of this one, and Ctrl+Z
  // brings the old one back: the grid goes on with it, at the same spot. Until the core has said
  // which one it is, this one stays as it was drawn last.
  const replacing = !found && isReplacing(records, clipId);
  const next = found || replacing || !clipId ? null : placeTakenBy(records, song, clipId);
  const ref = found ?? (replacing ? last.current : next ? findClip(song, next) : null);
  useLayoutEffect(() => {
    if (ref) last.current = ref;
  });
  // Measured from when the grid shows: a clip the core just made may come after the first render.
  const shown = ref !== null;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setHeight(el.clientHeight);
    };
    // Now, before anything is drawn: the observer comes a frame later, and the hits would jump.
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);

  // A clip the core just made can reach the screen in a song event after the reply that opened
  // its grid: wait for the song of the reply's rev. Gone after that (undo, delete): the mixer.
  const waiting = !ref && wait?.clipId === clipId && rev < wait.rev;
  const gone = clipId !== null && !found && !replacing && !waiting;
  useEffect(() => {
    if (gone) setUi({ drumClipId: next });
  }, [gone, next]);

  const step = DRUM_STEPS[res];
  const cols = ref ? columnCount(ref.clip.length, step) : 1;
  const cellW = Math.max(MIN_CELL_W, (width - LABEL_W - 3) / cols);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const look = () => {
      const next = drawnColumns(el.scrollLeft, width - LABEL_W, cellW, cols);
      setDrawn((d) => (d.from === next.from && d.to === next.to ? d : next));
    };
    look();
    el.addEventListener('scroll', look, { passive: true });
    return () => el.removeEventListener('scroll', look);
  }, [shown, width, cellW, cols]);
  if (!ref || ref.clip.kind !== 'drums') return null;
  const clip: DrumClip = ref.clip;

  const rowH = Math.max(16, Math.floor((height - 2 - HEAD_H) / DRUM_IDS.length));
  const hits = cellMap(clip.notes, step, cols);
  const perBeat = 1 / step;
  const barBeats = beatsPerBar(song.timeSig);
  const perBar = perBeat * barBeats;
  // The lines are those of the song, also over a clip that starts within a bar.
  const under = { start: clip.start, step, barBeats };
  const lead = columnsBefore(under);
  const bars = barsOver(under, drawn.from, drawn.to);
  // A shorter clip can have come in the place of the one it was set in.
  const at = { row: focus.row, col: Math.min(focus.col, cols - 1) };

  const toggleCell = (drum: DrumNote['drum'], col: number) => {
    const inCell = notesInCell(clip.notes, drum, col, step, cols);
    if (inCell.length > 0) {
      for (const n of inCell) void run('drums.removeNote', { clipId: clip.id, noteId: n.id });
    } else {
      void run('drums.addNote', addNoteArgs(clip.id, col, step, drum, NEW_HIT_VELOCITY));
    }
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    const cell = (e.target as Element).closest<HTMLElement>('[data-col]');
    if (!cell || e.button !== 0) return;
    const drum = cell.dataset.drum as DrumNote['drum'];
    const col = Number(cell.dataset.col);
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = {
      note: hits.get(`${drum}:${col}`) ?? null,
      drum,
      col,
      y0: e.clientY,
      x0: e.clientX,
      id: e.pointerId,
      moved: false,
    };
    setFocus({ row: DRUM_IDS.indexOf(drum), col });
    esc.begin();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId || !p.note) return;
    if (!p.moved && !passedThreshold(e.clientX - p.x0, e.clientY - p.y0)) return;
    p.moved = true;
    setVelocity({ noteId: p.note.id, v: velocityFromDrag(p.note.velocity, e.clientY - p.y0) });
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    esc.end();
    if (p.moved && p.note && velocity && velocity.noteId === p.note.id) {
      if (velocity.v !== p.note.velocity) {
        void run('drums.setVelocity', {
          clipId: clip.id,
          noteId: p.note.id,
          velocity: velocity.v,
        }).finally(() => setVelocity(null));
      } else setVelocity(null);
      return;
    }
    toggleCell(p.drum, p.col);
  };

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const toRow = { ArrowUp: at.row - 1, ArrowDown: at.row + 1 }[e.key];
    const toCol = columnByKey(e.key, at.col, perBar, cols);
    if (toRow !== undefined || toCol !== null) {
      e.preventDefault();
      e.stopPropagation();
      const row = Math.min(DRUM_IDS.length - 1, Math.max(0, toRow ?? at.row));
      const col = toCol ?? at.col;
      setFocus({ row, col });
      const el = scroll.current;
      if (el) el.scrollLeft = columnInSight(col, el.scrollLeft, width - LABEL_W, cellW);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const drum = DRUM_IDS[at.row];
      if (drum) toggleCell(drum, at.col);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      // In the grid these are about the focused cell, never the whole clip.
      e.preventDefault();
      e.stopPropagation();
      const drum = DRUM_IDS[at.row];
      if (drum && notesInCell(clip.notes, drum, at.col, step, cols).length > 0)
        toggleCell(drum, at.col);
    }
  };

  const resButtons: DrumRes[] = ['1/8', '1/16', '1/32'];

  return (
    <section className="drums box" aria-label={`Drum grid for ${clip.name}`}>
      <div className="ptitle">
        <span className="disp">
          {ref.track.name} · {clip.name}
        </span>
        <span className="lbl hint">
          Click adds · click a hit removes · drag a hit up or down for loudness
        </span>
        <span role="group" aria-label="Grid" style={{ display: 'flex', gap: 6 }}>
          {resButtons.map((r) => (
            <button
              key={r}
              type="button"
              className={`mini${r === res ? ' on' : ''}`}
              aria-pressed={r === res}
              onClick={() => setUi({ drumRes: r })}
            >
              {r}
            </button>
          ))}
        </span>
        <QuantizeMenu clip={clip} />
        <button type="button" className="mini" onClick={() => setUi({ drumClipId: null })}>
          Close
        </button>
      </div>
      <div ref={scroll} className="dscroll">
        <div
          className="dgrid"
          role="grid"
          tabIndex={0}
          aria-label="Drum hits: arrows move, Page Up and Page Down by a bar, Enter toggles a hit"
          aria-colcount={cols + 1}
          style={{
            // As wide as all of its columns: the names of the drums stay in sight only so far.
            width: LABEL_W + cols * cellW,
            gridTemplateColumns: `${LABEL_W}px repeat(${cols}, ${cellW}px)`,
            gridTemplateRows: `${HEAD_H}px`,
            gridAutoRows: `${rowH}px`,
          }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
          onKeyDown={keys}
        >
          <div className="drow" role="row">
            <div
              className="dbars"
              role="columnheader"
              aria-colindex={1}
              style={{ gridColumn: 1, gridRow: 1 }}
            >
              BAR
            </div>
            {bars.map(({ bar, from, to }) => (
              <div
                key={bar}
                className="dbar"
                role="columnheader"
                aria-colindex={from + 2}
                aria-colspan={to - from}
                style={{ gridColumn: `${from + 2} / ${to + 2}`, gridRow: 1 }}
              >
                {/* In sight as long as some of its bar is. */}
                <span style={{ left: LABEL_W + 4 }}>{bar}</span>
              </div>
            ))}
          </div>
          {DRUM_IDS.map((drum, row) => (
            <div key={drum} className="drow" role="row">
              <div
                className="dlabel"
                role="rowheader"
                aria-colindex={1}
                style={{ gridColumn: 1, gridRow: row + 2 }}
              >
                {DRUM_LABELS[drum]}
              </div>
              {Array.from({ length: Math.max(0, drawn.to - drawn.from) }, (_, i) => {
                const col = drawn.from + i;
                const hit = hits.get(`${drum}:${col}`);
                const v = hit && velocity?.noteId === hit.id ? velocity.v : hit?.velocity;
                const inBar = col + lead;
                const edge =
                  (inBar + 1) % perBar === 0 ? ' bar' : (inBar + 1) % perBeat === 0 ? ' beat' : '';
                const odd = Math.floor(inBar / perBeat) % 2 === 1 ? ' odd' : '';
                const focused = at.row === row && at.col === col ? ' focus' : '';
                return (
                  <div
                    key={col}
                    role="gridcell"
                    aria-colindex={col + 2}
                    // Its own column: those before the first one drawn are not in the page.
                    style={{ gridColumn: col + 2, gridRow: row + 2 }}
                    aria-selected={hit !== undefined}
                    className={`dcell${edge}${odd}${focused}`}
                    data-drum={drum}
                    data-col={col}
                    data-velocity={v ?? ''}
                  >
                    {v !== undefined && (
                      <div
                        className="dhit"
                        style={{
                          height: `${Math.max(18, (v / 127) * 100)}%`,
                          opacity: 0.45 + (0.55 * v) / 127,
                        }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <GridPlayLine
            clip={clip}
            step={step}
            cellW={cellW}
            labelW={LABEL_W}
            box={scroll}
            width={width}
            held={press}
          />
        </div>
      </div>
    </section>
  );
}
