// The strip under the song: FOLLOW and FIT under the track headers, a scroll bar under the lanes.
// Shift+wheel and a sideways swipe scrolled the song before, with nothing on screen to say so.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Song } from '../../../core/src/model/types.ts';
import {
  scrollNow,
  scrollPage,
  scrollStep,
  scrollTo,
  scrollToEnd,
  toggleFollow,
  zoomToSong,
} from '../actions.ts';
import { server, ui, useStore } from '../api/store.ts';
import { scrollOf, songEnd, startAfterDrag, thumbOf, type Scroll } from '../interaction/coords.ts';
import { beatsPerBar } from '../interaction/format.ts';

interface Drag {
  id: number;
  /** Where the pointer was, and the view's left edge, when the thumb was taken. */
  x0: number;
  start0: number;
  /** The track's width and the stretch as they were then: the thumb follows one fixed map. */
  track: number;
  scroll: Scroll;
}

export function ScrollStrip({ song }: { song: Song }) {
  const view = useStore(ui, (s) => s.view);
  const laneWidth = useStore(ui, (s) => s.laneWidth);
  const following = useStore(ui, (s) => s.follow);
  const rolling = useStore(
    server,
    (s) => s.transport.playing || s.transport.recording || s.transport.countIn,
  );
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [trackPx, setTrackPx] = useState(0);

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => setTrackPx(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const perBar = beatsPerBar(song.timeSig);
  const scroll = scrollOf(view, laneWidth, songEnd(song), perBar);
  const thumb = thumbOf(scroll, view.start, trackPx);
  const firstBar = Math.floor(view.start / perBar) + 1;
  const lastBar = Math.max(firstBar, Math.ceil((view.start + scroll.visible) / perBar));

  // A press on the empty track pages toward it, like a native scroll bar.
  const onTrackDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left - e.currentTarget.clientLeft;
    scrollPage(x < thumb.left ? -1 : 1);
  };

  const onThumbDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const n = scrollNow();
    if (!n) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      return;
    }
    drag.current = {
      id: e.pointerId,
      x0: e.clientX,
      start0: n.view.start,
      track: trackPx,
      scroll: n.scroll,
    };
  };
  const onThumbMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    scrollTo(startAfterDrag(d.scroll, d.start0, e.clientX - d.x0, d.track));
  };
  // Up, cancelled by the browser, or capture lost: any of them ends the drag, so the thumb never
  // keeps following a pointer that is no longer pressed.
  const onThumbEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };
  // A mouse press puts the focus on the thumb; letting go hands the keys back, so ←/→ keep moving
  // the cursor as before. Tab still lands on the thumb, and there its arrows and pages are its own.
  const onThumbUp = (e: PointerEvent<HTMLDivElement>) => {
    onThumbEnd(e);
    e.currentTarget.blur();
  };

  const onThumbKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const go: Record<string, () => void> = {
      ArrowLeft: () => scrollStep(-1),
      ArrowRight: () => scrollStep(1),
      PageUp: () => scrollPage(-1),
      PageDown: () => scrollPage(1),
      End: scrollToEnd,
    };
    const act = go[e.code];
    if (!act) return;
    e.preventDefault();
    act();
  };

  return (
    <div className="hstrip">
      <div className="hs-left">
        <button
          type="button"
          className={`sq hs-follow${rolling && following ? ' on-mon' : ''}`}
          aria-pressed={following}
          disabled={!rolling}
          title="While the song plays, the view runs after the play line. Scrolling by hand lets go of it."
          onClick={toggleFollow}
        >
          FOLLOW
        </button>
        <button type="button" className="sq hs-fit" title="The whole song (W)" onClick={zoomToSong}>
          FIT
        </button>
      </div>
      <div className="hs-bar">
        <button
          type="button"
          className="sq hs-arrow"
          aria-label="Scroll left"
          onClick={() => scrollStep(-1)}
        >
          ◀
        </button>
        <div className="hs-track" ref={trackRef} onPointerDown={onTrackDown}>
          <div
            className="hs-thumb"
            role="scrollbar"
            tabIndex={0}
            aria-label="Scroll the song sideways"
            aria-orientation="horizontal"
            aria-controls="song-lanes"
            aria-valuemin={1}
            aria-valuemax={Math.floor(scroll.max / perBar) + 1}
            aria-valuenow={firstBar}
            aria-valuetext={`Bars ${firstBar} to ${lastBar}`}
            style={{ left: thumb.left, width: thumb.width }}
            onPointerDown={onThumbDown}
            onPointerMove={onThumbMove}
            onPointerUp={onThumbUp}
            onPointerCancel={onThumbEnd}
            onLostPointerCapture={onThumbEnd}
            onKeyDown={onThumbKey}
          />
        </div>
        <button
          type="button"
          className="sq hs-arrow"
          aria-label="Scroll right"
          onClick={() => scrollStep(1)}
        >
          ▶
        </button>
      </div>
    </div>
  );
}
