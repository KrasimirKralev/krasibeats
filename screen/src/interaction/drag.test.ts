import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import {
  clipZone,
  dropDone,
  dropsLeft,
  freeSpan,
  hasLanded,
  hopTracks,
  landingOf,
  moveDelta,
  passedThreshold,
  pastThreshold,
  placeClip,
  reorderSlot,
  trackIndexAt,
  trimEdge,
  trimmedSpan,
  MIN_CLIP_BEATS,
  type Placement,
  type Preview,
} from './drag.ts';

describe('clip hit zones', () => {
  it('has 12 px edges, the top bar and the body', () => {
    expect(clipZone(5, 200, 30, 21)).toBe('start');
    expect(clipZone(12, 200, 30, 21)).toBe('start');
    expect(clipZone(13, 200, 10, 21)).toBe('bar');
    expect(clipZone(100, 200, 40, 21)).toBe('body');
    expect(clipZone(190, 200, 40, 21)).toBe('end');
  });

  it('keeps the middle of a narrow clip grabbable', () => {
    // 13 px wide (0.83 beats at the mockup zoom): edges shrink to a third.
    expect(clipZone(6.5, 13, 10, 21)).toBe('bar');
    expect(clipZone(2, 13, 10, 21)).toBe('start');
    expect(clipZone(12, 13, 10, 21)).toBe('end');
  });

  it('needs a few pixels before a press becomes a drag', () => {
    expect(passedThreshold(3, 3)).toBe(false);
    expect(passedThreshold(4, 0)).toBe(true);
    expect(passedThreshold(0, -4)).toBe(true);
  });

  it('counts a drag from the end of those pixels, either way, and none on the way back', () => {
    expect([0, 3, -3, 4, -4].map((d) => pastThreshold(d) + 0)).toEqual([0, 0, 0, 0, 0]);
    expect(pastThreshold(5)).toBe(1);
    expect(pastThreshold(-24)).toBe(-20);
  });
});

describe('move', () => {
  it('snaps the grabbed clip start onto the grid', () => {
    // A clip at 96.834 dragged by about 2 beats lands on 98.75 at 1/16.
    expect(96.834 + moveDelta(96.834, 1.9, 0, 0.25, true)).toBeCloseTo(98.75, 9);
    expect(moveDelta(96.834, 1.9, 0, 0.25, false)).toBeCloseTo(1.9, 9);
  });

  it('never moves a group before bar 1', () => {
    expect(moveDelta(10, -50, 4, 0.25, true)).toBe(-4);
    expect(moveDelta(10, -50, 4, 0.25, false)).toBe(-4);
  });
});

describe('trim', () => {
  const clip = { start: 8, length: 8 };
  it('snaps the dragged edge', () => {
    expect(trimEdge(clip, 'start', 9.1, 0.25, true)).toBe(9);
    expect(trimEdge(clip, 'end', 14.2, 0.25, true)).toBe(14.25);
  });

  it('keeps at least one step and stays after bar 1', () => {
    expect(trimEdge(clip, 'start', 30, 0.25, true)).toBe(15.75);
    expect(trimEdge(clip, 'end', 2, 0.25, true)).toBe(8.25);
    expect(trimEdge(clip, 'start', -3, 0.25, true)).toBe(0);
    expect(trimEdge(clip, 'end', 2, 0.25, false)).toBe(8 + MIN_CLIP_BEATS);
  });

  it('gives the span after the trim', () => {
    expect(trimmedSpan(clip, 'start', 10)).toEqual({ start: 10, length: 6 });
    expect(trimmedSpan(clip, 'end', 12)).toEqual({ start: 8, length: 4 });
  });
});

describe('where a clip shows', () => {
  const at: Placement = { start: 0, length: 16, anchor: 0, trackId: 't1' };

  it('builds a trim on a dropped move that the song does not have yet', () => {
    const moved: Preview = { kind: 'move', clipIds: ['c1'], delta: 4, toTrackId: null };
    expect(placeClip('c1', at, [moved])).toEqual({
      start: 4,
      length: 16,
      anchor: 4,
      trackId: 't1',
    });
    const trim: Preview = { kind: 'trim', clipId: 'c1', edge: 'end', to: 16 };
    expect(placeClip('c1', at, [moved, trim])).toEqual({
      start: 4,
      length: 12,
      anchor: 4,
      trackId: 't1',
    });
  });

  it('keeps the anchor on a start trim, so the audio stays in place', () => {
    const trim: Preview = { kind: 'trim', clipId: 'c1', edge: 'start', to: 2 };
    expect(placeClip('c1', at, [trim])).toEqual({ start: 2, length: 14, anchor: 0, trackId: 't1' });
  });

  it('moves onto another track and leaves other clips and empty slots alone', () => {
    const hop: Preview = { kind: 'move', clipIds: ['c1'], delta: 0, toTrackId: 't3' };
    expect(placeClip('c1', at, [null, hop]).trackId).toBe('t3');
    expect(placeClip('c2', at, [hop, null])).toBe(at);
  });

  it('a group from several tracks: each clip on its own new one; copied clips stay', () => {
    const tracks = { c1: 't2', c2: 't3' };
    const hop: Preview = {
      kind: 'move',
      clipIds: ['c1', 'c2'],
      delta: 4,
      toTrackId: null,
      tracks,
    };
    expect(placeClip('c1', at, [hop])).toMatchObject({ start: 4, trackId: 't2' });
    expect(placeClip('c2', at, [hop])).toMatchObject({ start: 4, trackId: 't3' });
    expect(placeClip('c1', at, [{ ...hop, copy: true }])).toBe(at);
  });
});

describe('a group that changes tracks', () => {
  const tracks = ['audio', 'audio', 'drums', 'audio', 'audio'].map((kind, i) => ({
    id: `t${i}`,
    kind: kind as 'audio' | 'drums',
  }));
  const from = [
    { clipId: 'a', row: 0 },
    { clipId: 'b', row: 1 },
  ];

  it('goes only where every clip of it lands on a track of its kind', () => {
    expect(hopTracks(tracks, from, 3)).toEqual({ a: 't3', b: 't4' });
    expect(hopTracks(tracks, from, 1)).toBeNull();
    expect(hopTracks(tracks, from, 4)).toBeNull();
    expect(hopTracks(tracks, from, -1)).toBeNull();
    expect(hopTracks(tracks, from, 0)).toBeNull();
    expect(hopTracks(tracks, [{ clipId: 'd', row: 2 }], 1)).toBeNull();
    expect(hopTracks(tracks, [{ clipId: 'c', row: 3 }], -2)).toEqual({ c: 't1' });
  });
});

describe('a dropped drag and the song event it causes', () => {
  const songWith = (start: number, length: number, trackId = 't1') =>
    ({
      tracks: [
        { id: 't1', clips: trackId === 't1' ? [{ id: 'c1', start, length }] : [] },
        { id: 't3', clips: trackId === 't3' ? [{ id: 'c1', start, length }] : [] },
      ],
    }) as unknown as Song;
  const landing = [{ clipId: 'c1', start: 4, length: 16, trackId: 't1' }];

  it('knows the song shows the drop by where the clip is', () => {
    expect(hasLanded(songWith(4, 16), landing)).toBe(true);
    expect(hasLanded(songWith(0, 16), landing)).toBe(false);
    expect(hasLanded(songWith(4, 12), landing)).toBe(false);
    expect(hasLanded(songWith(4, 16, 't3'), landing)).toBe(false);
    expect(hasLanded(songWith(4, 16), [])).toBe(false);
  });

  it('is done when a newer song shows it, before the reply', () => {
    const drop = { landing, fromRev: 7, untilRev: Number.POSITIVE_INFINITY };
    expect(dropDone(drop, songWith(0, 16), 7)).toBe(false);
    expect(dropDone(drop, songWith(4, 16), 8)).toBe(true);
    expect(dropDone(drop, null, 8)).toBe(false);
  });

  it('is not done by the song it was dropped on, even when that song looks the same', () => {
    // Moved there and straight back: the old song already looks like the second drop.
    const back = { landing, fromRev: 7, untilRev: Number.POSITIVE_INFINITY };
    expect(dropDone(back, songWith(4, 16), 7)).toBe(false);
  });

  it('is done once the rev of its reply has come, wherever the core put the clip', () => {
    expect(dropDone({ landing, fromRev: 7, untilRev: 9 }, songWith(2, 16), 9)).toBe(true);
    expect(dropDone({ landing, fromRev: 7, untilRev: 9 }, songWith(2, 16), 8)).toBe(false);
  });
});

describe('drops of the same clip', () => {
  const songAt = (start: number) =>
    ({ tracks: [{ id: 't1', clips: [{ id: 'c1', start, length: 16 }] }] }) as unknown as Song;
  const drop = (start: number) => ({
    landing: [{ clipId: 'c1', start, length: 16, trackId: 't1' }],
    fromRev: 7,
    untilRev: Number.POSITIVE_INFINITY,
  });

  it('there, back and there again: the first event ends only the first drop', () => {
    const [there, back, again] = [drop(4), drop(0), drop(4)];
    expect(dropsLeft([there, back, again], songAt(4), 8)).toEqual([back, again]);
    expect(dropsLeft([back, again], songAt(0), 9)).toEqual([again]);
    expect(dropsLeft([again], songAt(4), 10)).toEqual([]);
  });

  it('a later drop still ends by the rev of its reply', () => {
    const first = drop(4);
    const second = { ...drop(8), untilRev: 9 };
    expect(dropsLeft([first, second], songAt(0), 9)).toEqual([first]);
  });

  it('drops of other clips do not wait for each other', () => {
    const other = { ...drop(4), landing: [{ clipId: 'c2', start: 4, length: 16, trackId: 't1' }] };
    const song = {
      tracks: [
        {
          id: 't1',
          clips: [
            { id: 'c1', start: 0, length: 16 },
            { id: 'c2', start: 4, length: 16 },
          ],
        },
      ],
    } as unknown as Song;
    expect(dropsLeft([drop(8), other], song, 8)).toEqual([drop(8)]);
  });
});

describe('rows', () => {
  it('finds the track under y and clamps', () => {
    expect(trackIndexAt(0, 85, 5)).toBe(0);
    expect(trackIndexAt(84, 85, 5)).toBe(0);
    expect(trackIndexAt(85, 85, 5)).toBe(1);
    expect(trackIndexAt(9999, 85, 5)).toBe(4);
    expect(trackIndexAt(-20, 85, 5)).toBe(0);
    expect(trackIndexAt(10, 85, 0)).toBe(-1);
  });

  it('finds the insertion slot between rows for reordering', () => {
    expect(reorderSlot(10, 85, 5)).toBe(0);
    expect(reorderSlot(50, 85, 5)).toBe(1);
    expect(reorderSlot(300, 85, 5)).toBe(4);
    expect(reorderSlot(1000, 85, 5)).toBe(5);
    expect(reorderSlot(-40, 85, 5)).toBe(0);
  });
});

describe('where a move or a trim leaves its clips', () => {
  const song = {
    tracks: [
      { id: 'a', clips: [{ id: 'c1', start: 4, length: 4 }] },
      { id: 'b', clips: [{ id: 'c2', start: 8, length: 2 }] },
    ],
  } as unknown as Song;
  const move = (clipIds: string[], delta: number, toTrackId: string | null = null): Preview => ({
    kind: 'move',
    clipIds,
    delta,
    toTrackId,
  });

  it('each clip at its new place and track; a clip that is gone is left out', () => {
    expect(landingOf(song, [], move(['c1', 'c2', 'gone'], 1.5))).toEqual([
      { clipId: 'c1', start: 5.5, length: 4, trackId: 'a' },
      { clipId: 'c2', start: 9.5, length: 2, trackId: 'b' },
    ]);
    const trim: Preview = { kind: 'trim', clipId: 'c1', edge: 'end', to: 6 };
    expect(landingOf(song, [], trim)).toEqual([
      { clipId: 'c1', start: 4, length: 2, trackId: 'a' },
    ]);
  });

  it('on top of the drops still waiting for their song event', () => {
    expect(landingOf(song, [move(['c1'], 2, 'b')], move(['c1'], -1))).toEqual([
      { clipId: 'c1', start: 5, length: 4, trackId: 'b' },
    ]);
  });
});

describe('a new clip on an empty spot', () => {
  const four = (beat: number, taken: { start: number; length: number }[] = []) =>
    freeSpan(beat, taken, 4, 16);

  it('begins at the bar under the pointer and is as long as asked', () => {
    expect(four(5)).toEqual({ start: 4, length: 16 });
    expect(four(5, [{ start: 40, length: 8 }])).toEqual({ start: 4, length: 16 });
  });

  it('ends where the next clip begins', () => {
    expect(four(5, [{ start: 8, length: 16 }])).toEqual({ start: 4, length: 4 });
    // The nearest one, whatever the order they come in.
    const clips = [
      { start: 24, length: 4 },
      { start: 14.5, length: 2 },
    ];
    expect(four(5, clips)).toEqual({ start: 4, length: 10.5 });
  });

  it('begins where the clip before ends, when that is inside the bar', () => {
    expect(four(7, [{ start: 0, length: 6 }])).toEqual({ start: 6, length: 14 });
    const between = [
      { start: 0, length: 5.5 },
      { start: 7, length: 1 },
    ];
    expect(four(6, between)).toEqual({ start: 5.5, length: 1.5 });
  });
});
