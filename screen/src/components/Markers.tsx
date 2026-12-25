import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type { Beats, Marker, Song } from '../../../core/src/model/types.ts';
import { addMarker, jumpTo, moveMarker, removeMarker, renameMarker } from '../actions-arrange.ts';
import { server, setUi, ui } from '../api/store.ts';
import { beatToX, type View } from '../interaction/coords.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { markerRooms, nextMarkerName } from '../interaction/markers.ts';
import { gridStep, snapBeat } from '../interaction/snap.ts';
import { useHeld } from './use-held.ts';

const HINT = 'DRAG: MOVE · DOUBLE-CLICK: NAME · RIGHT-CLICK: REMOVE';
/** Room the name box needs; it stays inside the ruler. */
const BOX_W = 150;
/** The core's limit of a marker's name. */
const NAME_MAX = 100;

/** The box a marker's name is typed in: Enter or a click elsewhere keeps it, Esc does not. */
function MarkerName({
  name,
  x,
  width,
  onDone,
}: {
  name: string;
  x: number;
  width: number;
  onDone: (name: string | null) => void;
}) {
  const over = useRef(false);
  const songDir = useRef(server.get().songDir);
  const done = (text: string | null) => {
    if (over.current) return;
    over.current = true;
    // A copy of the song has a marker with the same id: the name was typed for the other one.
    const sameSong = server.get().songDir === songDir.current;
    onDone(text === null || !sameSong ? null : text.trim());
  };
  const own = (e: { stopPropagation(): void }) => e.stopPropagation();
  return (
    <input
      className="marker-edit"
      aria-label="Marker name"
      defaultValue={name}
      maxLength={NAME_MAX}
      autoFocus
      style={{ left: Math.max(0, Math.min(x, width - BOX_W)), width: BOX_W }}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => done(e.currentTarget.value)}
      // The text's own: not a press on the ruler, which would place the cursor or draw a loop.
      onPointerDown={own}
      onPointerMove={own}
      onClick={own}
      onDoubleClick={own}
      onContextMenu={own}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(e.currentTarget.value);
        else if (e.key === 'Escape') done(null);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
}

/** Which clips and time were selected: a newer selection is what Delete means then. */
const chosen = () => {
  const { selectedClips, selection } = ui.get();
  return { selectedClips, selection };
};

function MarkerFlag({
  marker,
  song,
  view,
  width,
  room,
}: {
  marker: Marker;
  song: Song;
  view: View;
  width: number;
  /** Px its name may take: up to the next marker. */
  room: number;
}) {
  const [naming, setNaming] = useState(false);
  const place = useHeld(marker.beat);
  const drag = useRef<{ id: number; x0: number; y0: number; to: Beats | null } | null>(null);
  const swallowClick = useRef(false);
  const focused = useRef(chosen());
  const x = beatToX(view, place.shown);

  const cancel = () => {
    drag.current = null;
    place.drop();
  };
  // Esc puts a marker in the hand back, and does nothing else.
  const back = useRef(cancel);
  back.current = cancel;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || drag.current?.to == null) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      back.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The box stays inside the ruler, also when the view runs on under it.
  if (naming)
    return (
      <MarkerName
        name={marker.name}
        x={x}
        width={width}
        onDone={(name) => {
          setNaming(false);
          if (name && name !== marker.name) void renameMarker(marker.id, name);
        }}
      />
    );
  // One in the hand stays drawn wherever it is: taken away it would lose the pointer.
  if (!drag.current && (x < -200 || x > width)) return null;

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    // Never the ruler's: a press here is not the start of a loop.
    e.stopPropagation();
    if (e.button !== 0) return;
    swallowClick.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, to: null };
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const d = drag.current;
    if (!d) {
      if (ui.get().hint !== HINT) setUi({ hint: HINT });
      return;
    }
    if (d.id !== e.pointerId) return;
    if (d.to === null && !passedThreshold(e.clientX - d.x0, e.clientY - d.y0)) return;
    const u = ui.get();
    const travel = (e.clientX - d.x0) / u.view.pxPerBeat;
    d.to = Math.max(0, snapBeat(marker.beat + travel, gridStep(u.grid, song.timeSig), u.snap));
    swallowClick.current = true;
    place.hold(d.to);
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.to !== null) place.release(d.to, (beat) => moveMarker(marker.id, beat));
  };
  const click = (e: MouseEvent) => {
    e.stopPropagation();
    if (swallowClick.current) swallowClick.current = false;
    // The second click of a double-click is for the name; the first one went there.
    else if (e.detail < 2) {
      jumpTo(marker.beat);
      // Going there lets go of selected time: that is not a newer choice.
      focused.current = chosen();
    }
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'F2') setNaming(true);
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      // Clips or time selected after the marker was: Delete means those.
      const now = chosen();
      const then = focused.current;
      if (now.selectedClips !== then.selectedClips || now.selection !== then.selection) return;
      void removeMarker(marker);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <button
      type="button"
      className={`marker${place.shown === marker.beat ? '' : ' moved'}`}
      data-marker-id={marker.id}
      aria-label={`Marker ${marker.name}: Enter goes there, F2 renames, Delete removes`}
      style={{ left: x, ...(Number.isFinite(room) ? { maxWidth: room } : {}) }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onClick={click}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setNaming(true);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!drag.current) void removeMarker(marker);
      }}
      onFocus={() => {
        focused.current = chosen();
      }}
      onKeyDown={key}
    >
      <span>{marker.name}</span>
    </button>
  );
}

/**
 * The markers in the ruler's lower half, and the name box of a new one: a double-click there asks
 * for the name first, so a marker with its name is one undo step.
 */
export function Markers({
  song,
  view,
  width,
  draft,
  onDraftDone,
}: {
  song: Song;
  view: View;
  width: number;
  /** The beat of the marker being made; null: none. */
  draft: Beats | null;
  onDraftDone: () => void;
}) {
  const markers = [...song.markers].sort((a, b) => a.beat - b.beat);
  const rooms = markerRooms(markers.map((m) => beatToX(view, m.beat)));
  const name = nextMarkerName(markers);
  return (
    <>
      {markers.map((m, i) => (
        <MarkerFlag
          key={m.id}
          marker={m}
          song={song}
          view={view}
          width={width}
          room={rooms[i] ?? Infinity}
        />
      ))}
      {draft !== null && (
        <MarkerName
          name={name}
          x={beatToX(view, draft)}
          width={width}
          onDone={(typed) => {
            onDraftDone();
            // An empty name is not a wish for a nameless marker.
            if (typed !== null) void addMarker(draft, typed || name);
          }}
        />
      )}
    </>
  );
}
