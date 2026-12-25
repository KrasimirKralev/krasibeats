import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import {
  beatToX,
  clampView,
  fitRange,
  follow,
  pageBeats,
  panBy,
  scrolledTo,
  scrollOf,
  songEnd,
  startAfterDrag,
  stepBeats,
  thumbOf,
  viewShowing,
  xToBeat,
  zoomAt,
  MAX_PX_PER_BEAT,
  THUMB_MIN_PX,
  type View,
} from './coords.ts';

const view = { start: 64, pxPerBeat: 15.5 };

describe('coords', () => {
  it('maps beats to x and back', () => {
    expect(beatToX(view, 96)).toBe(496);
    expect(xToBeat(view, 496)).toBe(96);
    expect(xToBeat(view, beatToX(view, 123.37))).toBeCloseTo(123.37, 9);
  });

  it('zooms around the anchor without moving the beat under it', () => {
    const z = zoomAt(view, 2, 496);
    expect(z.pxPerBeat).toBe(31);
    expect(xToBeat(z, 496)).toBeCloseTo(96, 9);
  });

  it('never scrolls before bar 1 and keeps zoom in range', () => {
    expect(clampView({ start: -5, pxPerBeat: 10 }).start).toBe(0);
    expect(clampView({ start: 0, pxPerBeat: 1e6 }).pxPerBeat).toBe(MAX_PX_PER_BEAT);
    expect(panBy({ start: 1, pxPerBeat: 10 }, -100).start).toBe(0);
    expect(panBy({ start: 1, pxPerBeat: 10 }, 100).start).toBe(11);
  });

  it('fits a range into a width with a small margin', () => {
    const v = fitRange(64, 144, 1240, 0);
    expect(v.start).toBe(64);
    expect(v.pxPerBeat).toBeCloseTo(15.5, 9);
    const m = fitRange(10, 110, 1000);
    expect(beatToX(m, 10)).toBeGreaterThan(0);
    expect(beatToX(m, 110)).toBeLessThan(1000);
    // From bar 1 there is no room on the left: the view starts at beat 0.
    expect(fitRange(0, 100, 1000).start).toBe(0);
  });

  it('pages forward when the play position leaves the window', () => {
    expect(follow(view, 100, 1240)).toBe(view);
    const next = follow(view, 150, 1240);
    expect(beatToX(next, 150)).toBeCloseTo(24, 9);
  });

  it('keeps the same view when following cannot move it (no re-render every frame)', () => {
    // A count-in at bar 1 runs through negative beats: the view cannot scroll left of bar 1.
    const atStart = { start: 0, pxPerBeat: 20 };
    expect(follow(atStart, -3.5, 1240)).toBe(atStart);
    const near = { start: 0.5, pxPerBeat: 20 };
    expect(follow(near, -3.5, 1240)).toEqual({ start: 0, pxPerBeat: 20 });
  });

  it('measures the song to whole bars, at least eight', () => {
    const song = {
      timeSig: [4, 4],
      tracks: [{ clips: [{ start: 64, length: 80.5 }] }],
      markers: [],
      session: { loop: { on: false, start: 0, end: 0 } },
    } as unknown as Song;
    expect(songEnd(song)).toBe(148);
    const empty = { ...song, tracks: [] } as unknown as Song;
    expect(songEnd(empty)).toBe(32);
  });
});

// The scroll bar under the song: how far the left edge can go, where the thumb stands, and what
// a drag, a page or a step does. All in beats and px, so the strip itself only draws.
describe('scroll bar', () => {
  const perBar = 4;
  // 40 bars of song across a 1480 px lane at 37 px a beat: ten bars show at a time.
  const end = 160;
  const view = { start: 18, pxPerBeat: 37 };

  it('reaches the song end plus two bars of room at the right edge', () => {
    const s = scrollOf(view, 1480, end, perBar);
    expect(s.visible).toBe(40);
    expect(s.max).toBe(128);
  });

  it('puts the thumb where the shown part sits in the whole', () => {
    const s = scrollOf({ ...view, start: 64 }, 1480, end, perBar);
    const t = thumbOf(s, 64, 1000);
    expect(t.width).toBeCloseTo((1000 * 40) / 168, 6);
    expect(t.left).toBeCloseTo((1000 - t.width) / 2, 6);
    expect(thumbOf(s, 0, 1000).left).toBe(0);
    const last = thumbOf(s, s.max, 1000);
    expect(last.left + last.width).toBeCloseTo(1000, 6);
  });

  it('keeps a grabbable thumb on a very long song', () => {
    const s = scrollOf({ start: 0, pxPerBeat: 37 }, 1480, 40000, perBar);
    expect(thumbOf(s, 0, 1000).width).toBe(THUMB_MIN_PX);
  });

  it('has nothing to scroll when the view shows more than the song', () => {
    // Minimum zoom: the whole lane is far longer than the song.
    const s = scrollOf({ start: 0, pxPerBeat: 0.75 }, 1480, end, perBar);
    expect(s.max).toBe(0);
    const t = thumbOf(s, 0, 1000);
    expect(t).toEqual({ left: 0, width: 1000 });
    expect(startAfterDrag(s, 0, 300, 1000)).toBe(0);
  });

  it('shows a view that is past the song end instead of hiding the thumb', () => {
    const past = { start: 200, pxPerBeat: 37 };
    const s = scrollOf(past, 1480, end, perBar);
    expect(s.max).toBe(200);
    const t = thumbOf(s, 200, 1000);
    expect(t.left + t.width).toBeCloseTo(1000, 6);
  });

  it('survives a lane that is not measured yet (width 0)', () => {
    const s = scrollOf(view, 0, end, perBar);
    const t = thumbOf(s, view.start, 1000);
    expect(Number.isFinite(s.visible + s.max + t.left + t.width)).toBe(true);
    expect(t.width).toBeLessThanOrEqual(1000);
    expect(thumbOf(s, view.start, 0)).toEqual({ left: 0, width: 0 });
    expect(Number.isFinite(startAfterDrag(s, view.start, 50, 1000))).toBe(true);
  });

  it('makes the thumb follow the pointer exactly, and stops at both ends', () => {
    const s = scrollOf(view, 1480, end, perBar);
    const t0 = thumbOf(s, 18, 1000);
    const start = startAfterDrag(s, 18, 120, 1000);
    expect(thumbOf(s, start, 1000).left).toBeCloseTo(t0.left + 120, 6);
    expect(startAfterDrag(s, 18, 1e6, 1000)).toBe(s.max);
    expect(startAfterDrag(s, 18, -1e6, 1000)).toBe(0);
  });

  it('scrolls to a left edge inside the range, and returns the same view when nothing moves', () => {
    const s = scrollOf(view, 1480, end, perBar);
    expect(scrolledTo(view, 40, s)).toEqual({ start: 40, pxPerBeat: 37 });
    expect(scrolledTo(view, -5, s).start).toBe(0);
    expect(scrolledTo(view, 1e6, s).start).toBe(s.max);
    expect(scrolledTo(view, 18, s)).toBe(view);
    const atEnd = { start: s.max, pxPerBeat: 37 };
    expect(scrolledTo(atEnd, s.max + 50, s)).toBe(atEnd);
  });

  it('pages by whole bars and keeps a bar of the old page in sight', () => {
    expect(pageBeats(scrollOf(view, 1480, end, perBar), perBar)).toBe(36);
    // A view of one bar and a half still moves, by one bar.
    expect(pageBeats({ visible: 6, max: 100 }, perBar)).toBe(4);
    expect(pageBeats({ visible: 0, max: 100 }, perBar)).toBe(4);
  });

  it('steps by a quarter page in whole bars, at least one bar', () => {
    expect(stepBeats({ visible: 40, max: 100 }, perBar) % perBar).toBe(0);
    expect(stepBeats({ visible: 40, max: 100 }, perBar)).toBeGreaterThanOrEqual(perBar);
    expect(stepBeats({ visible: 6, max: 100 }, perBar)).toBe(4);
    expect(stepBeats({ visible: 0, max: 100 }, perBar)).toBe(4);
  });
});

describe('viewShowing', () => {
  const view: View = { start: 100, pxPerBeat: 10 };
  const width = 800;

  it('leaves a view alone that shows enough of the span to put a menu on', () => {
    expect(viewShowing(view, 120, 130, width)).toBe(view);
    // Only its last 5 beats (50 px) are in sight, and that is enough.
    expect(viewShowing(view, 40, 105, width)).toBe(view);
    // A sliver of a clip that shows whole is enough too.
    expect(viewShowing(view, 120, 121, width)).toBe(view);
  });

  it('brings the start of a span in sight that is scrolled away, or as good as', () => {
    const later = viewShowing(view, 300, 310, width);
    expect(later.pxPerBeat).toBe(10);
    expect(beatToX(later, 300)).toBeGreaterThan(20);
    expect(beatToX(later, 310)).toBeLessThan(width);
    // 1 beat (10 px) of 40 beats shows at the right edge.
    expect(viewShowing(view, 179, 219, width)).not.toBe(view);
    expect(beatToX(viewShowing(view, 20, 60, width), 20)).toBeGreaterThan(20);
  });

  it('never goes left of bar 1', () => {
    expect(viewShowing(view, 0, 8, width).start).toBe(0);
  });
});
