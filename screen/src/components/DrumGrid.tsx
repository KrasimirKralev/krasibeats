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
  cellMap,
  columnCount,
  notesInCell,
  velocityFromDrag,
  type DrumRes,
} from '../interaction/drum-grid.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { findClip } from '../interaction/selection.ts';
import { DrumPlayLine } from './DrumPlayLine.tsx';
import { QuantizeMenu } from './QuantizeMenu.tsx';
import { useEscape } from './use-held.ts';

const LABEL_W = 116;
const MIN_CELL_W = 16;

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
  const wait = useStore(ui, (s) => s.drumWait);
  const rev = useStore(server, (s) => s.rev);
  const res = useStore(ui, (s) => s.drumRes);
  const scroll = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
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

  const ref = clipId ? findClip(song, clipId) : null;
  // Measured from when the grid shows: a clip the core just made may come after the first render.
  const shown = ref !== null;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      setHeight(el.clientHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);

  // A clip the core just made can reach the screen in a song event after the reply that opened
  // its grid: wait for the song of the reply's rev. Gone after that (undo, delete): the mixer.
  const waiting = !ref && wait?.clipId === clipId && rev < wait.rev;
  useEffect(() => {
    if (clipId && !ref && !waiting) setUi({ drumClipId: null });
  }, [clipId, ref, waiting]);
  if (!ref || ref.clip.kind !== 'drums') return null;
  const clip: DrumClip = ref.clip;

  const step = DRUM_STEPS[res];
  const cols = columnCount(clip.length, step);
  const cellW = Math.max(MIN_CELL_W, (width - LABEL_W - 3) / cols);
  const rowH = Math.max(16, Math.floor((height - 2) / DRUM_IDS.length));
  const hits = cellMap(clip.notes, step, cols);
  const perBeat = 1 / step;
  const perBar = (perBeat * song.timeSig[0] * 4) / song.timeSig[1];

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
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      e.stopPropagation();
      setFocus((f) => ({
        row: Math.min(DRUM_IDS.length - 1, Math.max(0, f.row + m[0])),
        col: Math.min(cols - 1, Math.max(0, f.col + m[1])),
      }));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const drum = DRUM_IDS[focus.row];
      if (drum) toggleCell(drum, focus.col);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      // In the grid these are about the focused cell, never the whole clip.
      e.preventDefault();
      e.stopPropagation();
      const drum = DRUM_IDS[focus.row];
      if (drum && notesInCell(clip.notes, drum, focus.col, step, cols).length > 0)
        toggleCell(drum, focus.col);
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
          aria-label="Drum hits: arrows move, Enter toggles a hit"
          style={{
            gridTemplateColumns: `${LABEL_W}px repeat(${cols}, ${cellW}px)`,
            gridAutoRows: `${rowH}px`,
          }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
          onKeyDown={keys}
        >
          {DRUM_IDS.map((drum, row) => (
            <div key={drum} className="drow" role="row">
              <div className="dlabel" role="rowheader">
                {DRUM_LABELS[drum]}
              </div>
              {Array.from({ length: cols }, (_, col) => {
                const hit = hits.get(`${drum}:${col}`);
                const v = hit && velocity?.noteId === hit.id ? velocity.v : hit?.velocity;
                const edge =
                  (col + 1) % perBar === 0 ? ' bar' : (col + 1) % perBeat === 0 ? ' beat' : '';
                const odd = Math.floor(col / perBeat) % 2 === 1 ? ' odd' : '';
                const focused = focus.row === row && focus.col === col ? ' focus' : '';
                return (
                  <div
                    key={col}
                    role="gridcell"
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
          <DrumPlayLine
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
