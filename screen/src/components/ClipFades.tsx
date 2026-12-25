import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import type { Clip } from '../../../core/src/model/types.ts';
import { setClipFades } from '../actions-arrange.ts';
import { draggedFade, formatSeconds, maxFade, type FadeEdge } from '../interaction/clip-edit.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { useHeld } from './use-held.ts';

export interface Fades {
  fadeIn: number;
  fadeOut: number;
}

const KEY = { in: 'fadeIn', out: 'fadeOut' } as const;
const NO_FADES: Fades = { fadeIn: 0, fadeOut: 0 };

/** Narrower clips have no room for two handles between their trim edges. */
export const FADES_MIN_W = 48;
const GRIP = 12;

interface Grab {
  edge: FadeEdge;
  x0: number;
  y0: number;
  from: number;
  /** The newest value of the drag, null before it is one. The release sends this one: the last
      move may not have been drawn yet when it comes. */
  seconds: number | null;
  id: number;
}

/**
 * A clip's fades as the screen shows them: the song's own, or the one in the hand, which stays
 * where it was let go until the song says the same (or refuses it).
 */
export function useFades(clip: Clip, length: number, tempo: number, pxPerBeat: number) {
  const song: Fades = clip.kind === 'audio' ? clip : NO_FADES;
  const hands = { in: useHeld(song.fadeIn), out: useHeld(song.fadeOut) };
  const [held, setHeld] = useState<FadeEdge | null>(null);
  const grab = useRef<Grab | null>(null);
  const fades: Fades = { fadeIn: hands.in.shown, fadeOut: hands.out.shown };

  const commit = (edge: FadeEdge, seconds: number) =>
    hands[edge].release(seconds, (v) =>
      setClipFades(clip.id, edge === 'in' ? { fadeIn: v } : { fadeOut: v }),
    );
  const cancel = () => {
    const g = grab.current;
    grab.current = null;
    setHeld(null);
    if (g?.seconds != null) hands[g.edge].drop();
  };

  // Esc lets go of a handle and of nothing else: the clip stays selected.
  const back = useRef(cancel);
  back.current = cancel;
  useEffect(() => {
    if (!held) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      back.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [held]);

  const lost = (e: PointerEvent) => {
    if (grab.current?.id === e.pointerId) cancel();
  };
  const grip = (edge: FadeEdge) => ({
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      // Not a press on the clip: that would trim it or put the cursor there.
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const { clientX: x0, clientY: y0, pointerId: id } = e;
      grab.current = { edge, x0, y0, id, from: hands[edge].shown, seconds: null };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const g = grab.current;
      if (!g || g.id !== e.pointerId) return;
      e.stopPropagation();
      if (g.seconds === null && !passedThreshold(e.clientX - g.x0, e.clientY - g.y0)) return;
      g.seconds = draggedFade({
        edge,
        from: g.from,
        dx: e.clientX - g.x0,
        pxPerSecond: (pxPerBeat * tempo) / 60,
        max: maxFade({ length, ...fades }, edge, tempo),
      });
      setHeld(edge);
      hands[edge].hold(g.seconds);
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const g = grab.current;
      if (!g || g.id !== e.pointerId) return;
      e.stopPropagation();
      grab.current = null;
      setHeld(null);
      if (g.seconds !== null) commit(edge, g.seconds);
    },
    onPointerCancel: lost,
    onLostPointerCapture: lost,
    /** As on a fader: back to nothing. */
    onDoubleClick(e: MouseEvent) {
      e.stopPropagation();
      commit(edge, 0);
    },
  });

  return { fades, held, grip };
}

/**
 * The two fade handles, in the upper corners of a recording under its bar: the bar's own corners
 * trim the clip and hold the repeat grip. A handle sits where its fade ends. The keyboard has the
 * same two in the clip's menu.
 */
export function ClipFades({
  shown,
  tempo,
  pxPerBeat,
  width,
}: {
  shown: ReturnType<typeof useFades>;
  tempo: number;
  pxPerBeat: number;
  /** The clip's inside, px. */
  width: number;
}) {
  const { fades, held, grip } = shown;
  const px = (seconds: number) => (seconds * tempo * pxPerBeat) / 60;
  const most = Math.max(0, width - GRIP);
  const x = {
    in: Math.min(most, px(fades.fadeIn)),
    out: Math.max(0, width - px(fades.fadeOut) - GRIP),
  };
  return (
    <>
      {(['in', 'out'] as const).map((edge) => (
        <div
          key={edge}
          className="fadegrip"
          data-fade-grip={edge}
          aria-hidden="true"
          title={edge === 'in' ? 'Drag right: fade in' : 'Drag left: fade out'}
          style={{ left: x[edge] }}
          {...grip(edge)}
        />
      ))}
      {held && (
        <span
          className="fadetag"
          aria-hidden="true"
          style={
            held === 'in'
              ? { left: Math.min(x.in + GRIP + 4, Math.max(0, width - 44)) }
              : { right: Math.min(width - x.out + 4, Math.max(0, width - 44)) }
          }
        >
          {`${formatSeconds(fades[KEY[held]])} s`}
        </span>
      )}
    </>
  );
}
