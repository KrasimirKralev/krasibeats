// Horizontal view of the song: which beat sits at the left edge and how wide a beat is.
import type { Beats, Song } from '../../../core/src/model/types.ts';
import { beatsPerBar } from './format.ts';

export interface View {
  start: Beats;
  pxPerBeat: number;
}

export const MIN_PX_PER_BEAT = 0.75;
export const MAX_PX_PER_BEAT = 640;
export const ZOOM_STEP = 1.5;

export function beatToX(view: View, beat: Beats): number {
  return (beat - view.start) * view.pxPerBeat;
}

export function xToBeat(view: View, x: number): Beats {
  return view.start + x / view.pxPerBeat;
}

export function clampZoom(pxPerBeat: number): number {
  return Math.min(MAX_PX_PER_BEAT, Math.max(MIN_PX_PER_BEAT, pxPerBeat));
}

/** The song never scrolls left of bar 1. */
export function clampView(view: View): View {
  return { start: Math.max(0, view.start), pxPerBeat: clampZoom(view.pxPerBeat) };
}

/** Zooms by factor keeping the beat under anchorX where it is. */
export function zoomAt(view: View, factor: number, anchorX: number): View {
  const anchorBeat = xToBeat(view, anchorX);
  const pxPerBeat = clampZoom(view.pxPerBeat * factor);
  return clampView({ start: anchorBeat - anchorX / pxPerBeat, pxPerBeat });
}

export function panBy(view: View, dx: number): View {
  return clampView({ start: view.start + dx / view.pxPerBeat, pxPerBeat: view.pxPerBeat });
}

/** A view showing [start, end) across width px with a small margin on both sides. */
export function fitRange(start: Beats, end: Beats, width: number, margin = 0.03): View {
  const span = Math.max(end - start, 0.25);
  const pad = span * margin;
  const pxPerBeat = clampZoom(Math.max(1, width) / (span + 2 * pad));
  return clampView({ start: start - pad, pxPerBeat });
}

/** Last beat that holds anything, rounded up to a whole bar; at least 8 bars. */
export function songEnd(song: Song): Beats {
  const bar = beatsPerBar(song.timeSig);
  let end = 8 * bar;
  for (const track of song.tracks) {
    for (const clip of track.clips) end = Math.max(end, clip.start + clip.length);
  }
  for (const marker of song.markers) end = Math.max(end, marker.beat);
  if (song.session.loop.on) end = Math.max(end, song.session.loop.end);
  return Math.ceil(end / bar) * bar;
}

/**
 * Keeps beat visible, scrolling by whole pages like a tape running past the window. A view that
 * cannot move (bar 1 is already at the left edge) comes back as the same object, so a painter
 * calling this every frame does not re-render the song every frame.
 */
export function follow(view: View, beat: Beats, width: number): View {
  const x = beatToX(view, beat);
  if (x >= 0 && x <= width - 24) return view;
  const next = clampView({ start: beat - 24 / view.pxPerBeat, pxPerBeat: view.pxPerBeat });
  return next.start === view.start && next.pxPerBeat === view.pxPerBeat ? view : next;
}

/** This much of a clip in sight is enough to see which one a menu or a note is about. */
const IN_SIGHT_PX = 40;

/**
 * The view with the span from `start` to `end` in sight: the same object when enough of it shows
 * already, else scrolled (never zoomed) so that its start is a little inside the left edge.
 */
export function viewShowing(view: View, start: Beats, end: Beats, width: number): View {
  const seen = Math.min(width, beatToX(view, end)) - Math.max(0, beatToX(view, start));
  // Half a pixel of slack: a short clip that shows whole must not fail on float math.
  if (seen >= Math.min(IN_SIGHT_PX, (end - start) * view.pxPerBeat) - 0.5) return view;
  return clampView({
    start: start - (width * 0.15) / view.pxPerBeat,
    pxPerBeat: view.pxPerBeat,
  });
}

/** Bars of empty song the scroll bar leaves after the last clip, so a take can run past it. */
export const SCROLL_ROOM_BARS = 2;

/** The thumb is never thinner than this, so a long song still leaves something to grab. */
export const THUMB_MIN_PX = 28;

/** What the scroll bar under the song works in, in beats. */
export interface Scroll {
  /** How much of the song the lanes show. */
  visible: Beats;
  /** The furthest the left edge goes: the song's end and its room then stand at the right edge. */
  max: Beats;
}

/**
 * The scrollable stretch for a view `width` px wide. A left edge already beyond the song (a take
 * that ran past its end, a wheel that went on) still counts, so the thumb never leaves its track.
 */
export function scrollOf(view: View, width: number, end: Beats, perBar: Beats): Scroll {
  const visible = width > 0 ? width / view.pxPerBeat : 0;
  const room = SCROLL_ROOM_BARS * perBar;
  return { visible, max: Math.max(0, view.start, end + room - visible) };
}

/** The thumb inside a track `trackPx` wide: as long as the shown part is of the whole stretch. */
export function thumbOf(
  s: Scroll,
  start: Beats,
  trackPx: number,
  minPx = THUMB_MIN_PX,
): { left: number; width: number } {
  if (!(trackPx > 0)) return { left: 0, width: 0 };
  const whole = s.max + s.visible;
  const width =
    whole > 0 ? Math.min(trackPx, Math.max(minPx, (trackPx * s.visible) / whole)) : trackPx;
  if (!(s.max > 0)) return { left: 0, width };
  const at = Math.min(s.max, Math.max(0, start));
  return { left: ((trackPx - width) * at) / s.max, width };
}

/**
 * The left edge once the thumb has moved dx px from where it stood at `start0`: the inverse of
 * `thumbOf`, so the thumb stays under the pointer. Nothing to scroll leaves the view as it is.
 */
export function startAfterDrag(
  s: Scroll,
  start0: Beats,
  dx: number,
  trackPx: number,
  minPx = THUMB_MIN_PX,
): Beats {
  const room = trackPx - thumbOf(s, start0, trackPx, minPx).width;
  if (!(room > 0) || !(s.max > 0)) return start0;
  return Math.min(s.max, Math.max(0, start0 + (dx * s.max) / room));
}

/** The view with its left edge at `start` (kept inside the stretch); the same object if it stays. */
export function scrolledTo(view: View, start: Beats, s: Scroll): View {
  const at = Math.min(s.max, Math.max(0, start));
  return at === view.start ? view : { start: at, pxPerBeat: view.pxPerBeat };
}

/** A page: whole bars, one bar of the old page stays in sight; never less than a bar. */
export function pageBeats(s: Scroll, perBar: Beats): Beats {
  return Math.max(perBar, Math.floor(s.visible / perBar - 1) * perBar);
}

/** An arrow's step: a quarter page in whole bars, never less than a bar. */
export function stepBeats(s: Scroll, perBar: Beats): Beats {
  return Math.max(perBar, Math.round(s.visible / 4 / perBar) * perBar);
}
