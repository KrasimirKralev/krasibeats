import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type { Beats, Clip, Song, Track, TrackSession } from '../../../core/src/model/types.ts';
import { addPainter, interpolateBeat, live, shownBeat } from '../api/live.ts';
import {
  commitPreview,
  notify,
  run,
  server,
  setUi,
  ui,
  useStore,
  type Preview,
} from '../api/store.ts';
import { liveTake } from '../api/take.ts';
import { addTrack, bassOpen, chooseLater, scrollByPx, zoom } from '../actions.ts';
import { moveRow, openFor, openGroup } from '../actions-groups.ts';
import { isWrittenBass } from '../interaction/bass-roll.ts';
import { rightClickPatch } from '../interaction/context-menu.ts';
import { beatToX, follow, xToBeat, type View } from '../interaction/coords.ts';
import {
  DRAG_THRESHOLD,
  clipZone,
  freeSpan,
  hopTracks,
  landingOf,
  moveDelta,
  passedThreshold,
  placeClip,
  trimEdge,
  type ClipZone,
} from '../interaction/drag.ts';
import { beatsPerBar } from '../interaction/format.ts';
import { groupWith } from '../interaction/groups.ts';
import {
  idOf,
  isGroup,
  placeAt,
  placesOf,
  rowAt,
  rowIndex,
  rowOf,
  songRows,
  tracksBetween,
  type Place,
} from '../interaction/rows.ts';
import {
  dragGroup,
  findClip,
  rangeSelection,
  sweptClips,
  toggleClip,
} from '../interaction/selection.ts';
import { SIGNS } from '../interaction/signs.ts';
import { gridStep, snapBeat } from '../interaction/snap.ts';
import { jobBadge, type TrackJob } from '../interaction/track-menu.ts';
import { ClipView, TakeLabel } from './ClipView.tsx';
import { EmptySong } from './EmptySong.tsx';
import { GroupHeader } from './GroupHeader.tsx';
import { GroupLane } from './GroupLane.tsx';
import { ImportDrop } from './ImportDrop.tsx';
import { Ruler } from './Ruler.tsx';
import { ScrollStrip } from './ScrollStrip.tsx';
import { SongMenu } from './SongMenu.tsx';
import { TrackHeader } from './TrackHeader.tsx';

/** The plain wheel over the ruler or the scroll bar scrolls this many px for each px it turns. */
const RULER_WHEEL = 2;

const NO_SESSION: TrackSession = {
  input: 'none',
  armed: false,
  monitor: false,
  mute: false,
  solo: false,
};
const BAR_ZONE_H = 21;

type Gesture =
  | {
      kind: 'pending';
      zone: ClipZone | 'lane';
      clipId: string | null;
      /** The track or the group it is on: another hand may move or fold rows meanwhile. */
      on: string | null;
      x0: number;
      y0: number;
      beat0: Beats;
      shift: boolean;
      ctrl: boolean;
      id: number;
    }
  | {
      kind: 'move';
      clipIds: string[];
      grabbed: Clip;
      fromRow: number;
      /** Tracks the hand is below the one it started on. */
      rows: number;
      minStart: Beats;
      x0: number;
      y0: number;
      id: number;
    }
  | { kind: 'trim'; clip: Clip; edge: 'start' | 'end'; x0: number; id: number }
  | { kind: 'select'; beat0: Beats; on: string | null; id: number }
  | { kind: 'repeat'; clipIds: string[]; first: Beats; last: Beats; n: number; id: number };

/** The clips a gesture is about. */
function clipsOf(g: Gesture | null): string[] {
  if (g?.kind === 'move' || g?.kind === 'repeat') return g.clipIds;
  if (g?.kind === 'trim') return [g.clip.id];
  return g?.kind === 'pending' && g.clipId ? [g.clipId] : [];
}

/** The ghost copies a repeat-grip drag shows: n spans of the selection, end to end. */
interface RepeatPreview {
  clipIds: string[];
  span: Beats;
  n: number;
}

const MAX_REPEATS = 64;

/** Copies under the hand, or on their way: where they will lie. */
interface Ghost {
  key: string;
  trackId: string;
  name: string;
  start: Beats;
  length: Beats;
}

type MovePreview = Extract<Preview, { kind: 'move' }>;

/** On Linux the window manager may keep Super for itself; where it comes through it is Ctrl. */
const withCtrl = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey;

interface Placed {
  clip: Clip;
  track: Track;
  start: Beats;
  length: Beats;
  anchor: Beats;
}

/** Where every clip shows this frame: the drops the song has not shown, the nudge, the drag. */
function placeClips(song: Song, previews: readonly (Preview | null)[]): Map<string, Placed[]> {
  const byTrack = new Map<string, Placed[]>(song.tracks.map((t) => [t.id, []]));
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      const at = { start: clip.start, length: clip.length, anchor: clip.start, trackId: track.id };
      const { start, length, anchor, trackId } = placeClip(clip.id, at, previews);
      const targetTrack = song.tracks.find((t) => t.id === trackId) ?? track;
      byTrack.get(targetTrack.id)?.push({ clip, track: targetTrack, start, length, anchor });
    }
  }
  return byTrack;
}

function GridCanvas({
  view,
  width,
  height,
  timeSig,
  styleKey,
}: {
  view: View;
  width: number;
  height: number;
  timeSig: [number, number];
  styleKey: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv || width <= 0 || height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(height * dpr);
    const g = cv.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const css = getComputedStyle(cv);
    const perBar = beatsPerBar(timeSig);
    const unit = 4 / timeSig[1];
    const barPx = perBar * view.pxPerBeat;
    let every = 1;
    while (barPx * every < 6) every *= 2;
    const first = Math.max(0, Math.floor(view.start / perBar));
    const last = Math.ceil(xToBeat(view, width) / perBar);
    const beatLines = unit * view.pxPerBeat >= 6;
    for (let b = first; b <= last; b++) {
      const x = Math.round(beatToX(view, b * perBar));
      if (b % every === 0) {
        g.fillStyle = css.getPropertyValue('--gridbar');
        g.fillRect(x, 0, 1, height);
      }
      if (beatLines) {
        g.fillStyle = css.getPropertyValue('--grid');
        for (let k = 1; k < timeSig[0]; k++)
          g.fillRect(Math.round(x + k * unit * view.pxPerBeat), 0, 1, height);
      }
    }
  }, [view, width, height, timeSig, styleKey]);
  return <canvas ref={ref} className="gridcv" style={{ width, height }} aria-hidden="true" />;
}

/** LISTENING… / JOINING… on a track a long command works on (`jobBadge`). */
function JobTag({ jobs, tracks }: { jobs: readonly TrackJob[]; tracks: readonly Track[] }) {
  const [job] = tracks.flatMap((track) => jobBadge(jobs, track.id, track.name) ?? []);
  if (!job) return null;
  return (
    <span className="jobbadge" role="status" aria-label={job.label}>
      {job.text}
    </span>
  );
}

export function Timeline({ song }: { song: Song }) {
  const view = useStore(ui, (s) => s.view);
  const laneWidth = useStore(ui, (s) => s.laneWidth);
  const selection = useStore(ui, (s) => s.selection);
  const selectedClips = useStore(ui, (s) => s.selectedClips);
  const selTrackId = useStore(ui, (s) => s.selTrackId);
  const cursor = useStore(ui, (s) => s.cursor);
  const drag = useStore(ui, (s) => s.drag);
  const nudge = useStore(ui, (s) => s.nudge);
  const pending = useStore(ui, (s) => s.pending);
  const styleKey = useStore(ui, (s) => s.style);
  const songDir = useStore(server, (s) => s.songDir);
  const recording = useStore(server, (s) => s.recording);
  const transport = useStore(server, (s) => s.transport);
  const takeView = useStore(server, (s) => s.takeView);
  const revealTrack = useStore(ui, (s) => s.revealTrack);
  const jobs = useStore(ui, (s) => s.jobs);

  const arrRef = useRef<HTMLElement>(null);
  const tracksRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const playRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [lanesH, setLanesH] = useState(0);
  /** The track or the group whose header the mouse holds, and where it would go. */
  const [reorder, setReorder] = useState<{
    held: string;
    place: Place | null;
    id: number;
    x0: number;
    y0: number;
    on: boolean;
  } | null>(null);
  const [repeat, setRepeat] = useState<RepeatPreview | null>(null);

  const step = () => gridStep(ui.get().grid, song.timeSig);
  const rows = songRows(song);

  // Lane size drives culling, the grid canvas and zoom-to-fit.
  useLayoutEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const measure = () => {
      setUi({ laneWidth: el.clientWidth });
      setLanesH(el.clientHeight);
    };
    // Measure now, so the first zoom-to-fit of a song uses the real width.
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A track chosen outside the song (a new one, or one picked in the mixer) comes into view: only
  // the track list scrolls, by hand, since scrollIntoView may move the page too. A click in the
  // song never asks, so the view never moves under the user's hand. A new track's song event can
  // come after the reply that chose it: the request waits for the track. In a closed group it waits
  // for that to be open.
  useLayoutEffect(() => {
    const el = tracksRef.current;
    const row = rowOf(rows, revealTrack);
    if (!el || !row || !revealTrack) return;
    if (row.open === false && row.groupId !== revealTrack)
      return openFor(row.groupId!, revealTrack);
    const { top } = row;
    const bottom = top + row.height;
    if (top < el.scrollTop || bottom - top > el.clientHeight) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    setUi({ revealTrack: null });
  }, [revealTrack, song]);

  // Wheel: Ctrl zooms at the pointer, Shift (or a sideways swipe) scrolls the song. Over the ruler
  // and the scroll bar there is nothing to scroll up or down, so the plain wheel scrolls it too.
  useEffect(() => {
    const el = arrRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const lanes = lanesRef.current?.getBoundingClientRect();
      if (!lanes) return;
      const over = e.target instanceof Element ? e.target : null;
      // The corner and the strip's left end hold buttons and a name: the wheel is not theirs.
      if (over?.closest('.corner, .hs-left')) return;
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoom(Math.exp(-e.deltaY * 0.0025), e.clientX - lanes.left);
      } else if (e.shiftKey || sideways) {
        e.preventDefault();
        scrollByPx(sideways ? e.deltaX : e.deltaY);
      } else if (over?.closest('.ruler, .hs-bar')) {
        // A mouse notch is about 100 px, three beats at a close zoom: twice that crosses a song.
        e.preventDefault();
        scrollByPx(e.deltaY * RULER_WHEEL);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /** What the mouse holds goes back to its place, and the release sends nothing. */
  const letGo = () => {
    gesture.current = null;
    setReorder(null);
    setRepeat(null);
    setUi({ drag: null });
    if (lanesRef.current) lanesRef.current.dataset.cursor = 'text';
  };

  // Esc drops what the mouse holds before the song shortcuts see it, so the chosen clips stay and
  // so does an open panel. A press that is no drag yet is a click: Esc has nothing to drop.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const g = gesture.current;
      if (e.key !== 'Escape' || (!reorder?.on && (!g || g.kind === 'pending'))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (g?.kind === 'select') setUi({ selection: null });
      letGo();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [reorder]);

  const showMove = (drag: MovePreview) => {
    setUi({ drag });
    if (lanesRef.current) lanesRef.current.dataset.cursor = drag.copy ? 'copy' : 'grabbing';
  };

  // Ctrl makes a move a copy, and back, while the hand holds still too.
  useEffect(() => {
    const onCtrl = (e: KeyboardEvent) => {
      const { drag } = ui.get();
      if (e.key !== 'Control' && e.key !== 'Meta') return;
      if (gesture.current?.kind !== 'move' || drag?.kind !== 'move') return;
      showMove({ ...drag, copy: e.type === 'keydown' || withCtrl(e) });
    };
    window.addEventListener('keydown', onCtrl);
    window.addEventListener('keyup', onCtrl);
    return () => {
      window.removeEventListener('keydown', onCtrl);
      window.removeEventListener('keyup', onCtrl);
    };
  }, []);

  // What the mouse holds ends with its song (a copied one has the same ids), and when an agent or
  // a key takes it out of the song.
  const heldIn = useRef(songDir);
  useLayoutEffect(() => {
    const another = heldIn.current !== songDir;
    heldIn.current = songDir;
    if (!gesture.current && !reorder) return;
    const swept = gesture.current?.kind === 'select' ? gesture.current.on : null;
    const gone =
      clipsOf(gesture.current).some((id) => !findClip(song, id)) ||
      (swept !== null && rowOf(rows, swept) === null) ||
      (reorder !== null && rowOf(rows, reorder.held) === null);
    if (another || gone) letGo();
  }, [song, songDir, reorder]);

  // The pink play line: at the cursor when stopped, running with the song when playing. During a
  // count-in it runs through the pre-roll the engine plays, but never left of bar 1, and the view
  // never scrolls back to chase it: the take's start stays where the player put it.
  useEffect(() => {
    let wasRolling = false;
    return addPainter((now) => {
      const el = playRef.current;
      if (!el) return;
      const u = ui.get();
      const t = live.transport;
      const on = t.playing || t.recording;
      // A new run follows the line again, even when the last one was left by scrolling by hand.
      const rolling = on || t.countIn;
      if (rolling && !wasRolling && !u.follow) setUi({ follow: true });
      wasRolling = rolling;
      const beat = shownBeat(t, live.tempo, live.loop, now, u.cursor);
      const x = beatToX(u.view, beat);
      el.style.transform = `translateX(${x}px)`;
      el.style.visibility = x < -4 || x > u.laneWidth + 4 ? 'hidden' : 'visible';
      const back = x < 0 && !t.countIn;
      if (on && u.follow && !gesture.current && (x > u.laneWidth - 8 || back)) {
        const view = follow(u.view, beat, u.laneWidth);
        if (view !== u.view) setUi({ view });
      }
    });
  }, []);

  // The take blocks: a red block from the take's start to the play line, grown every frame
  // outside React like the play line. In the count-in it is a mark where the take will start;
  // after the stop it stays where the take got to until the take's clip shows.
  useEffect(
    () =>
      addPainter((now) => {
        const lanes = lanesRef.current;
        if (!lanes) return;
        const blocks = lanes.querySelectorAll<HTMLElement>('.takeblock');
        if (blocks.length === 0) return;
        const { view } = ui.get();
        const take = liveTake.state;
        const loop = live.loop;
        let phase = 'wait';
        let start = 0;
        let end = 0;
        if (take.from !== null && take.active && !take.recording) {
          phase = 'count';
          start = end = take.from;
        } else if (take.from !== null && take.recording) {
          phase = 'rec';
          const beat = interpolateBeat(live.transport, live.tempo, loop, now);
          // The play line may wrap at the loop end a frame before the engine reports it.
          const wrapped = take.wrapped || (take.last !== null && beat < take.last - 1e-3);
          start = wrapped ? loop.start : take.from;
          end = wrapped ? loop.end : Math.max(take.from, beat);
        } else if (take.from !== null) {
          phase = 'landing';
          start = take.wrapped ? loop.start : take.from;
          end = Math.max(start, take.reach ?? start);
        }
        const x0 = beatToX(view, start);
        const left = `${Math.round(x0 * 10) / 10}px`;
        const width = `${Math.round(Math.max(0, (end - start) * view.pxPerBeat) * 10) / 10}px`;
        // The label stays readable when the take started left of the window.
        const pad = `${Math.max(0, Math.round(-x0)) + 6}px`;
        for (const el of blocks) {
          if (el.dataset.phase !== phase) el.dataset.phase = phase;
          if (el.style.left !== left) el.style.left = left;
          if (el.style.width !== width) el.style.width = width;
          const label = el.firstElementChild as HTMLElement | null;
          if (label && label.style.paddingLeft !== pad) label.style.paddingLeft = pad;
        }
      }),
    [],
  );

  const placed = placeClips(song, [...pending.map((p) => p.preview), nudge, drag]);
  const waiting = () => ui.get().pending.map((p) => p.preview);

  /**
   * A clip as the screen shows it now, drops still waiting for their song event included, so a
   * drag started right after a drop builds on where the clip shows, not where the song had it.
   */
  const shown = (clipId: string) => {
    const ref = findClip(song, clipId);
    if (!ref) return null;
    const { clip, track } = ref;
    const at = { start: clip.start, length: clip.length, anchor: clip.start, trackId: track.id };
    const p = placeClip(clipId, at, waiting());
    const row = song.tracks.findIndex((t) => t.id === p.trackId);
    return {
      clip: { ...clip, start: p.start, length: p.length },
      trackId: p.trackId,
      row: row < 0 ? ref.trackIndex : row,
    };
  };

  /** The clips a drag from here takes along; null: it selects time. */
  const groupAt = (clipId: string, bar: boolean, shift: boolean, ctrl: boolean) => {
    const { selection, selectedClips: selected, picked } = ui.get();
    const swept = sweptClips(selection, (id) => placed.get(id) ?? []);
    return dragGroup({ clipId, bar, shift, ctrl, selected, picked, swept });
  };

  const pointerPos = (e: { clientX: number; clientY: number }) => {
    const rect = lanesRef.current?.getBoundingClientRect();
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
  };

  const hover = (e: PointerEvent<HTMLDivElement>) => {
    const el = lanesRef.current;
    if (!el) return;
    const clipEl = (e.target as Element).closest<HTMLElement>('[data-clip-id]');
    let mode = 'text';
    let hint: string | null = null;
    const fade = (e.target as Element).closest<HTMLElement>('[data-fade-grip]');
    if (fade) {
      mode = 'resize';
      hint = `DRAG: FADE ${fade.dataset.fadeGrip === 'in' ? 'IN' : 'OUT'} · DOUBLE-CLICK: NONE`;
    } else if ((e.target as Element).closest('[data-repeat-grip]')) {
      mode = 'resize';
      hint = 'DRAG RIGHT: REPEAT · ESC CANCELS';
    } else if ((e.target as Element).closest('.takebadge')) {
      mode = '';
      hint = 'CLICK: NEXT TAKE';
    } else if (clipEl) {
      const r = clipEl.getBoundingClientRect();
      const zone = clipZone(e.clientX - r.left, r.width, e.clientY - r.top, BAR_ZONE_H);
      const clipId = clipEl.dataset.clipId ?? '';
      const group = groupAt(clipId, zone === 'bar', e.shiftKey, withCtrl(e));
      if (zone === 'start' || zone === 'end') {
        mode = 'resize';
        hint = 'DRAG: TRIM THE CLIP';
      } else if (group) {
        mode = 'grab';
        hint =
          group.length > 1
            ? `DRAG: MOVE ALL ${group.length} · CTRL+DRAG: COPY · ESC: NONE`
            : 'DRAG: MOVE · CTRL+DRAG: COPY · SHIFT+CLICK: ADD';
      } else hint = 'CLICK: CURSOR · DRAG: SELECT TIME · RIGHT-CLICK: MENU';
    } else if ((e.target as Element).closest('.glane')) {
      const open = rows.list[rowAt(rows, pointerPos(e).y)]?.open;
      hint = `DRAG: SELECT TIME ON ALL · DOUBLE-CLICK: ${open ? 'CLOSE' : 'OPEN'} THE GROUP`;
    } else hint = 'CLICK: CURSOR · DRAG: SELECT TIME · RIGHT-CLICK: PASTE';
    if (el.dataset.cursor !== mode) el.dataset.cursor = mode;
    if (ui.get().hint !== hint) setUi({ hint });
  };

  /** The repeat grip: the selection, as the screen shows it, repeats from its end. */
  const startRepeat = (e: PointerEvent<HTMLDivElement>) => {
    const refs = ui
      .get()
      .selectedClips.map((id) => shown(id))
      .filter((r) => r !== null);
    const first = Math.min(...refs.map((r) => r.clip.start));
    const last = Math.max(...refs.map((r) => r.clip.start + r.clip.length));
    if (refs.length === 0 || !(last > first)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const clipIds = refs.map((r) => r.clip.id);
    gesture.current = { kind: 'repeat', clipIds, first, last, n: 0, id: e.pointerId };
    if (lanesRef.current) lanesRef.current.dataset.cursor = 'resize';
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('.takebadge')) return;
    if ((e.target as Element).closest('[data-repeat-grip]')) {
      startRepeat(e);
      return;
    }
    const { x, y } = pointerPos(e);
    const row = rowAt(rows, y);
    if (row < 0 || y > rows.height) {
      setUi({
        cursor: Math.max(0, snapBeat(xToBeat(view, x), step(), ui.get().snap)),
        selection: null,
        selectedClips: [],
      });
      return;
    }
    const clipEl = (e.target as Element).closest<HTMLElement>('[data-clip-id]');
    let zone: ClipZone | 'lane' = 'lane';
    if (clipEl) {
      const r = clipEl.getBoundingClientRect();
      zone = clipZone(e.clientX - r.left, r.width, e.clientY - r.top, BAR_ZONE_H);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = {
      kind: 'pending',
      zone,
      clipId: clipEl?.dataset.clipId ?? null,
      on: idOf(rows.list[row]),
      x0: x,
      y0: y,
      beat0: xToBeat(view, x),
      shift: e.shiftKey,
      ctrl: withCtrl(e),
      id: e.pointerId,
    };
  };

  const startDrag = (g: Extract<Gesture, { kind: 'pending' }>): Gesture | null => {
    if (g.clipId && (g.zone === 'start' || g.zone === 'end')) {
      const ref = shown(g.clipId);
      return ref ? { kind: 'trim', clip: ref.clip, edge: g.zone, x0: g.x0, id: g.id } : null;
    }
    const group = g.clipId ? groupAt(g.clipId, g.zone === 'bar', g.shift, g.ctrl) : null;
    if (g.clipId && group) {
      const ref = shown(g.clipId);
      if (!ref) return null;
      const { selectedClips: was } = ui.get();
      if (!was.includes(g.clipId))
        setUi({
          selection: null,
          selectedClips: group,
          // Added to what was chosen, so picked by hand; the clips of a stretch of time are not.
          picked: was.length > 0 && group.length > 1 ? group : null,
          selTrackId: ref.trackId,
        });
      const groupClips = group.map((id) => shown(id)).filter((r) => r !== null);
      const minStart = Math.min(...groupClips.map((r) => r.clip.start));
      const { x0, y0, id } = g;
      return {
        kind: 'move',
        clipIds: group,
        grabbed: ref.clip,
        fromRow: ref.row,
        rows: 0,
        minStart,
        x0,
        y0,
        id,
      };
    }
    return { kind: 'select', beat0: g.beat0, on: g.on, id: g.id };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    let g = gesture.current;
    if (!g) {
      hover(e);
      return;
    }
    if (g.id !== e.pointerId) return;
    const { x, y } = pointerPos(e);
    if (g.kind === 'repeat') {
      // Whole spans only: a copy shows once all of it fits left of the pointer.
      const span = g.last - g.first;
      const fit = Math.floor((xToBeat(view, x) - g.last) / span + 1e-9);
      const n = Math.min(MAX_REPEATS, Math.max(0, fit));
      if (n !== g.n || !repeat) {
        g.n = n;
        setRepeat({ clipIds: g.clipIds, span, n });
      }
      return;
    }
    if (g.kind === 'pending') {
      if (!passedThreshold(x - g.x0, y - g.y0)) return;
      g = startDrag(g);
      gesture.current = g;
      if (!g) return;
      if (lanesRef.current) lanesRef.current.dataset.cursor = g.kind === 'trim' ? 'resize' : 'text';
    }
    const u = ui.get();
    if (g.kind === 'move') {
      const { clipIds, grabbed, minStart } = g;
      const far = x - g.x0;
      // Straight down is no move in time, even for a clip that does not start on the grid.
      const delta =
        Math.abs(far) < DRAG_THRESHOLD
          ? 0
          : moveDelta(grabbed.start, far / view.pxPerBeat, minStart, step(), u.snap);
      // Over the row of a group they stay on their tracks: which of its own would they be for?
      const over = rows.list[rowAt(rows, y)];
      g.rows = over && over.groupId === undefined ? over.index - g.fromRow : 0;
      const group = clipIds.map((clipId) => ({ clipId, row: shown(clipId)?.row ?? -1 }));
      const hop = hopTracks(song.tracks, group, g.rows);
      // Nor does one of several land in a closed group, where nobody would see it.
      const seen = (id: string) => rowOf(rows, id)?.groupId === undefined;
      const tracks = hop && Object.values(hop).every(seen) ? hop : null;
      const [toTrackId = null, ...others] = new Set(Object.values(tracks ?? {}));
      const onto = tracks && others.length > 0 ? { toTrackId: null, tracks } : { toTrackId };
      showMove({ kind: 'move', clipIds, delta, ...onto, copy: withCtrl(e) });
    } else if (g.kind === 'trim') {
      // The edge follows the pointer's travel, so grabbing it 10 px inside does not make it jump.
      const edgeBeat = g.edge === 'start' ? g.clip.start : g.clip.start + g.clip.length;
      const to = trimEdge(g.clip, g.edge, edgeBeat + (x - g.x0) / view.pxPerBeat, step(), u.snap);
      setUi({ drag: { kind: 'trim', clipId: g.clip.id, edge: g.edge, to } });
    } else if (g.kind === 'select') {
      const on = tracksBetween(rows, rowIndex(rows, g.on), rowAt(rows, y));
      const sel = rangeSelection(g.beat0, xToBeat(view, x), on, step(), u.snap);
      setUi({
        selection: sel,
        selectedClips: [],
        cursor: sel.start,
        selTrackId: sel.trackIds[0] ?? u.selTrackId,
      });
    }
  };

  const click = (g: Extract<Gesture, { kind: 'pending' }>) => {
    const u = ui.get();
    const selTrackId = rowOf(rows, g.on)?.trackIds[0] ?? null;
    const beat = Math.max(0, snapBeat(g.beat0, step(), u.snap));
    const adds = g.shift || g.ctrl;
    if (g.clipId) {
      const selectedClips = toggleClip(u.selectedClips, g.clipId, adds);
      setUi({
        selectedClips,
        picked: adds ? selectedClips : null,
        selTrackId,
        selection: null,
        ...(g.zone === 'body' ? { cursor: beat } : {}),
      });
    } else if (!adds || u.selectedClips.length === 0) {
      setUi({ cursor: beat, selTrackId, selection: null, selectedClips: [] });
    }
  };

  /** Dropped with Ctrl held: the ghosts stay until the copies are there, and those are chosen. */
  const dropCopies = async (preview: MovePreview, args: object) => {
    const { picked } = ui.get();
    const byHand = picked !== null && preview.clipIds.every((id) => picked.includes(id));
    const choose = chooseLater();
    const res = await run<{ created: string[]; note?: string }>('clip.move', {
      ...args,
      copy: true,
    });
    setUi((s) => (s.drag === preview ? { drag: null } : {}));
    if (!res) return;
    const { created, note } = res.result;
    // The hand goes on with the copies as it held the clips.
    choose({ selectedClips: created, picked: byHand ? created : null });
    if (note) notify(note);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    if (lanesRef.current) lanesRef.current.dataset.cursor = 'text';
    const preview = ui.get().drag;
    if (g.kind === 'repeat') {
      // Back left of the selection's end is no repeat: nothing is sent.
      if (g.n < 1) setRepeat(null);
      else
        void run('clip.duplicate', { clipIds: g.clipIds, count: g.n }).finally(() =>
          setRepeat(null),
        );
    } else if (g.kind === 'pending') {
      click(g);
    } else if (g.kind === 'move' && preview?.kind === 'move') {
      const { clipIds, delta, toTrackId, tracks } = preview;
      const landsOn = tracks?.[g.grabbed.id] ?? toTrackId;
      if (Math.abs(delta) < 1e-9 && !landsOn) setUi({ drag: null });
      else {
        const args = {
          clipIds,
          delta,
          ...(toTrackId ? { toTrackId } : {}),
          ...(tracks ? { rows: g.rows } : {}),
        };
        if (landsOn) setUi({ selTrackId: landsOn });
        if (preview.copy) void dropCopies(preview, args);
        else void commitPreview(preview, 'clip.move', args, landingOf(song, waiting(), preview));
      }
    } else if (g.kind === 'trim' && preview?.kind === 'trim') {
      const old = preview.edge === 'start' ? g.clip.start : g.clip.start + g.clip.length;
      if (Math.abs(preview.to - old) < 1e-9) setUi({ drag: null });
      else {
        const args = { clipId: preview.clipId, edge: preview.edge, to: preview.to };
        void commitPreview(preview, 'clip.trim', args, landingOf(song, waiting(), preview));
      }
    } else {
      setUi({ drag: null });
    }
  };

  /** Right-click: first the selection the click means, then the menu at the pointer. */
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    // In the middle of a drag the right button does nothing.
    if (gesture.current) return;
    const { x, y } = pointerPos(e);
    const row = y <= rows.height ? rows.list[rowAt(rows, y)] : undefined;
    const clipEl = (e.target as Element).closest<HTMLElement>('[data-clip-id]');
    const u = ui.get();
    const rawBeat = Math.max(0, xToBeat(view, x));
    const hit = {
      trackId: row?.trackIds[0] ?? null,
      beat: Math.max(0, snapBeat(rawBeat, step(), u.snap)),
      rawBeat,
      clipId: clipEl?.dataset.clipId ?? null,
    };
    setUi({
      ...rightClickPatch(u, hit),
      ctxMenu: { x: e.clientX, y: e.clientY },
      trackMenu: null,
      groupMenu: null,
    });
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    // The lanes held pointer capture for the click: the event's target is the lanes, not the clip.
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    if (hit?.closest('[data-repeat-grip]')) return;
    const clipEl = hit?.closest<HTMLElement>('[data-clip-id]');
    if (clipEl) {
      const ref = findClip(song, clipEl.dataset.clipId ?? '');
      if (ref?.clip.kind === 'drums')
        setUi({ drumClipId: ref.clip.id, bassClipId: null, selectedClips: [ref.clip.id] });
      else if (ref && isWrittenBass(ref.clip)) setUi(bassOpen(ref.clip.id));
      return;
    }
    const { x, y } = pointerPos(e);
    const row = y <= rows.height ? rows.list[rowAt(rows, y)] : undefined;
    if (row?.groupId !== undefined) return void openGroup(row.groupId, !row.open);
    const track = song.tracks[row?.index ?? -1];
    if (track?.kind !== 'drums') return;
    // An empty spot on a drum track: a new clip of four bars, or as long as there is room.
    const bar = beatsPerBar(song.timeSig);
    const beat = Math.max(0, xToBeat(view, x));
    const span = freeSpan(beat, placed.get(track.id) ?? [], bar, 4 * bar);
    const choose = chooseLater();
    void run<{ clipId: string }>('drums.addClip', { trackId: track.id, ...span }).then((res) => {
      if (!res?.result?.clipId) return;
      const clipId = res.result.clipId;
      choose({
        drumClipId: clipId,
        bassClipId: null,
        clipWait: { clipId, rev: res.rev },
        selectedClips: [clipId],
      });
    });
  };

  // Reorder: drag a track or a group by its header (a threshold, then pointer capture and an
  // insertion line). The header's own controls keep their presses.
  const onHeaderPointerDown = (e: PointerEvent<HTMLElement>, id: string) => {
    const row = rowOf(rows, id);
    if (!row) return;
    setUi({ selTrackId: isGroup(song, id) ? row.trackIds[0] : id });
    if (e.button !== 0) return;
    if ((e.target as Element).closest('button, select, input, [role="slider"]')) return;
    // The track alone is chosen: Delete must not take a clip chosen before on another one.
    setUi({ selection: null, selectedClips: [] });
    setReorder({
      held: id,
      place: null,
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      on: false,
    });
  };
  /** The rows of now: tracks may have come or gone since the press. */
  const placeUnder = (e: PointerEvent, id: string) => {
    const top = headRef.current?.getBoundingClientRect().top ?? 0;
    return placeAt(placesOf(song, rows, id), e.clientY - top);
  };
  const onHeadPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!reorder || reorder.id !== e.pointerId) return;
    // A release this column never saw (outside the window): a hover must not move a track.
    if ((e.buttons & 1) === 0) {
      setReorder(null);
      return;
    }
    if (!reorder.on && !passedThreshold(e.clientX - reorder.x0, e.clientY - reorder.y0)) return;
    // Captured only once it is a drag: a click or a double-click keeps its own target (the
    // name's rename), and the drag goes on when the pointer leaves the header column.
    if (!reorder.on) e.currentTarget.setPointerCapture(e.pointerId);
    const place = placeUnder(e, reorder.held);
    const same = place?.top === reorder.place?.top && place?.groupId === reorder.place?.groupId;
    if (!reorder.on || !same) setReorder({ ...reorder, place, on: true });
  };
  const onHeadPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!reorder || reorder.id !== e.pointerId) return;
    setReorder(null);
    if (reorder.on) moveRow(reorder.held, placeUnder(e, reorder.held));
  };

  const loop = song.session.loop;
  const rollingTake = transport.recording || transport.countIn;
  const takingOf = (trackIds: readonly string[]) =>
    rollingTake && trackIds.some((id) => recording?.tracks.includes(id))
      ? transport.countIn
        ? ('count' as const)
        : ('rec' as const)
      : null;
  const blockTracks = takeView ? takeView.tracks.filter((id) => !takeView.landed.includes(id)) : [];
  const contentH = Math.max(lanesH, rows.height);
  const cursorRow = rowOf(rows, selTrackId);
  const selRows = rows.list.filter((r) =>
    r.trackIds.every((id) => selection?.trackIds.includes(id)),
  );
  const tracksIn = (trackIds: readonly string[]) =>
    song.tracks.filter((track) => trackIds.includes(track.id));
  const isDragged = (id: string) => reorder?.on === true && reorder.held === id;
  const into = groupWith(song, reorder?.place?.groupId ?? undefined);
  const selX0 = selection ? beatToX(view, selection.start) : 0;
  const selX1 = selection ? beatToX(view, selection.end) : 0;
  const hasLoop = loop.on && loop.end > loop.start;
  // The repeat grip sits on the selected clip that ends last: the end a repeat grows from.
  let gripClipId: string | null = null;
  let gripEnd = -Infinity;
  for (const list of placed.values())
    for (const p of list)
      if (selectedClips.includes(p.clip.id) && p.start + p.length > gripEnd) {
        gripEnd = p.start + p.length;
        gripClipId = p.clip.id;
      }
  const ghosts: Ghost[] = (repeat?.clipIds ?? []).flatMap((id) => {
    const ref = shown(id);
    if (!ref || !repeat) return [];
    return Array.from({ length: repeat.n }, (_, i) => ({
      key: `${id}:${i + 1}`,
      trackId: ref.trackId,
      name: ref.clip.name,
      start: ref.clip.start + (i + 1) * repeat.span,
      length: ref.clip.length,
    }));
  });
  const move = drag?.kind === 'move' ? drag : null;
  if (move?.copy)
    for (const id of move.clipIds) {
      const ref = shown(id);
      if (!ref) continue;
      const { start, length, name } = ref.clip;
      const at = { start, length, anchor: start, trackId: ref.trackId };
      const to = placeClip(id, at, [{ ...move, copy: false }]);
      ghosts.push({ key: `${id}:copy`, trackId: to.trackId, name, start: to.start, length });
    }
  const dropsOn = new Set(move?.tracks ? Object.values(move.tracks) : [move?.toTrackId]);

  return (
    <section className="arr" aria-label="Song" ref={arrRef}>
      <div className="corner">
        <SongMenu song={song} />
        <div className="addtrack">
          <button
            type="button"
            className="sq"
            aria-label="Add an audio track"
            title={SIGNS.addAudio}
            onClick={() => void addTrack('audio')}
          >
            + AUDIO
          </button>
          <button
            type="button"
            className="sq"
            aria-label="Add a drum track"
            title={SIGNS.addDrums}
            onClick={() => void addTrack('drums')}
          >
            + DRUMS
          </button>
        </div>
      </div>
      <Ruler key={songDir} song={song} view={view} width={laneWidth} />
      <div className="tracks" ref={tracksRef}>
        <div className="tracks-inner">
          <div
            className={`headcol${reorder?.on ? ' reordering' : ''}`}
            ref={headRef}
            onPointerMove={onHeadPointerMove}
            onPointerUp={onHeadPointerUp}
            onPointerCancel={() => setReorder(null)}
            onPointerLeave={() => {
              // Not yet a drag (so not captured) and already outside: it was not a reorder.
              if (reorder && !reorder.on) setReorder(null);
            }}
          >
            {rows.list.map((row) => {
              // By the song's folder too: a copied folder keeps the song's id and its track
              // ids, and a key burst still waiting on a header must end with its song, not
              // land on the copy.
              const key = `${songDir}:${row.groupId ?? row.trackIds[0]}`;
              const track = song.tracks[row.index]!;
              const group = groupWith(song, track.groupId);
              // An open group leaves it to the track itself to say that it is recording.
              const taking = row.open ? null : takingOf(row.trackIds);
              const common = { taking, onHeaderPointerDown };
              if (group && row.groupId !== undefined)
                return (
                  <GroupHeader
                    key={key}
                    group={group}
                    tracks={tracksIn(row.trackIds)}
                    open={row.open === true}
                    selected={!row.open && row.trackIds.some((id) => id === selTrackId)}
                    dragging={isDragged(group.id)}
                    {...common}
                  />
                );
              return (
                <TrackHeader
                  key={key}
                  track={track}
                  session={song.session.tracks[track.id] ?? NO_SESSION}
                  group={group}
                  selected={track.id === selTrackId}
                  dragging={isDragged(track.id) || (group !== null && isDragged(group.id))}
                  {...common}
                />
              );
            })}
            {reorder?.on && reorder.place && (
              <div
                className={`reorderline${into ? ' into' : ''}`}
                style={{
                  top: reorder.place.top,
                  ...(into && { background: `var(--c-${into.color})` }),
                }}
              />
            )}
          </div>
          <div
            className="lanes"
            id="song-lanes"
            ref={lanesRef}
            data-cursor="text"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={letGo}
            onContextMenu={onContextMenu}
            onPointerLeave={() => {
              if (!gesture.current && ui.get().hint) setUi({ hint: null });
            }}
            onDoubleClick={onDoubleClick}
          >
            <GridCanvas
              view={view}
              width={laneWidth}
              height={contentH}
              timeSig={song.timeSig}
              styleKey={styleKey}
            />
            {hasLoop && (
              <div
                className="loopl"
                style={{
                  left: beatToX(view, loop.start),
                  width: (loop.end - loop.start) * view.pxPerBeat,
                }}
              />
            )}
            {rows.list.map((row) => {
              // By the folder too, as the headers are: a name being typed or a fade in the
              // hand belongs to the song it was begun on, not to its copy.
              const key = `${songDir}:${row.groupId ?? row.trackIds[0]}`;
              const track = song.tracks[row.index]!;
              const taken =
                row.open !== true && row.trackIds.some((id) => blockTracks.includes(id));
              const take = takeView && taken && (
                <div className="takeblock" data-take-track={track.id} aria-hidden="true">
                  <TakeLabel
                    className="tbar"
                    front="● REC ·"
                    take={{ word: 'TAKE', num: String(takeView.takeNumber) }}
                  />
                </div>
              );
              if (row.groupId !== undefined)
                return (
                  <GroupLane
                    key={key}
                    groupId={row.groupId}
                    color={groupWith(song, row.groupId)?.color ?? track.color}
                    tracks={tracksIn(row.trackIds)}
                    clipsOn={(id) => placed.get(id) ?? []}
                    chosen={selectedClips}
                    view={view}
                    laneWidth={laneWidth}
                  >
                    {!row.open && <JobTag jobs={jobs} tracks={tracksIn(row.trackIds)} />}
                    {take}
                  </GroupLane>
                );
              return (
                <div
                  key={key}
                  className={`lane${dropsOn.has(track.id) ? ' drop' : ''}`}
                  data-lane={track.id}
                >
                  <div className="lanesep" />
                  {(placed.get(track.id) ?? []).map((p) => {
                    const x0 = beatToX(view, p.start);
                    if (x0 > laneWidth + 20 || x0 + p.length * view.pxPerBeat < -20) return null;
                    return (
                      <ClipView
                        key={p.clip.id}
                        clip={p.clip}
                        track={p.track}
                        start={p.start}
                        length={p.length}
                        anchor={p.anchor}
                        view={view}
                        laneWidth={laneWidth}
                        selected={selectedClips.includes(p.clip.id)}
                        grip={p.clip.id === gripClipId}
                        tempo={song.tempo}
                        styleKey={styleKey}
                      />
                    );
                  })}
                  {/* A part being made from it, or its clips joined: said at the lane's left
                    edge, beside the header, whose row has no room left at any width. */}
                  <JobTag jobs={jobs} tracks={[track]} />
                  {take}
                  {ghosts
                    .filter((g) => g.trackId === track.id)
                    .map((g) => (
                      <div
                        key={g.key}
                        className="clip ghost"
                        aria-hidden="true"
                        style={{
                          left: beatToX(view, g.start),
                          width: Math.max(2, g.length * view.pxPerBeat),
                          background: `var(--c-${track.color})`,
                        }}
                      >
                        <div className="cbar">{g.name}</div>
                      </div>
                    ))}
                </div>
              );
            })}
            {selection &&
              selX1 > selX0 &&
              selRows.map((row) => (
                <div
                  key={row.groupId ?? row.trackIds[0]}
                  className="selrect"
                  style={{ left: selX0, width: selX1 - selX0, top: row.top, height: row.height }}
                />
              ))}
            <ImportDrop song={song} view={view} width={laneWidth} />
            {cursorRow && (
              <div
                className="cursorline"
                style={{
                  left: beatToX(view, cursor) - 1,
                  top: cursorRow.top + 1,
                  height: cursorRow.height - 2,
                }}
              />
            )}
          </div>
        </div>
      </div>
      <EmptySong song={song} />
      <ScrollStrip song={song} />
      <div ref={playRef} className="playline" />
    </section>
  );
}
