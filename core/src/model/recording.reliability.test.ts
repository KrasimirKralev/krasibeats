// Reliability: a real session, replayed. Take 1 (0.9 s after a one-bar count-in from beat 88),
// take 2 stopped inside the count-in (no clip, number used), take 3 (4.0 s) stacks onto take 1's
// clip. The clip then plays take 3 but is still called "… take 1" and its badge says "TAKE 2/2".
// `it.fails`: the proof stays runnable while the suite stays green; drop `.fails` with the fix.
// And a re-take started later than the clip it stacks onto, which once took over the whole clip.
import { describe, expect, it } from 'vitest';
import { songWith } from '../../test/song-builders.ts';
import { applyRecordedTake } from './recording.ts';
import type { AudioClip } from './types.ts';

describe('a take that stacks onto an earlier take', () => {
  it.fails('keeps the name of the first take while it plays the new one', () => {
    const song = songWith();
    const track = song.tracks[0]!;
    track.name = '3 Track';
    const base = { trackId: track.id, from: 88, start: 83.5 };
    applyRecordedTake(song, {
      ...base,
      file: 'audio/3-track-take-1-20261220-185530.wav',
      seconds: 3.137166666666667,
      takeNumber: 1,
    });
    // Take 2 (1.6865 s) ended inside the 2.25 s pre-roll: nothing to land.
    expect(
      applyRecordedTake(song, {
        ...base,
        file: 'audio/3-track-take-2-20261220-185535.wav',
        seconds: 1.6865,
        takeNumber: 2,
      }),
    ).toBeNull();
    applyRecordedTake(song, {
      ...base,
      file: 'audio/3-track-take-3-20261220-185538.wav',
      seconds: 6.251833333333333,
      takeNumber: 3,
    });
    const clip = track.clips[0] as AudioClip;
    // As in that session's song.json: one clip, union = take 3's length, take 3 active, take 1
    // kept.
    expect(track.clips).toHaveLength(1);
    expect(clip.length).toBeCloseTo(8.003666667, 6);
    expect(clip.takes.map((t) => t.file.match(/take-(\d)/)![1])).toEqual(['1', '3']);
    expect(clip.activeTake).toBe(1);
    // What the clip calls itself should be the take it plays.
    expect(clip.name).toBe('3 Track take 3');
  });
});

describe('a take that starts later than the clip it stacks onto', () => {
  it("keeps the new take's count-in pre-roll out of the clip", () => {
    // 120 BPM, one-bar count-in: every take file starts 4.5 beats (2.25 s) before its `from`.
    const song = songWith();
    const track = song.tracks[0]!;
    // Take 1: bars 5-8 (beats 16..32), played whole.
    applyRecordedTake(song, {
      trackId: track.id,
      file: 'audio/guitar-take-1-x.wav',
      from: 16,
      start: 11.5,
      seconds: 2.25 + 8,
      takeNumber: 1,
    });
    // Take 2: "again from bar 6" (beat 20) to the same end. It covers 12 of take 1's 16 beats,
    // which is 100 % of the shorter one, so it stacks.
    applyRecordedTake(song, {
      trackId: track.id,
      file: 'audio/guitar-take-2-x.wav',
      from: 20,
      start: 15.5,
      seconds: 2.25 + 6,
      takeNumber: 2,
    });
    const playing = track.clips
      .filter((c): c is AudioClip => c.kind === 'audio')
      .map((c) => ({ start: c.start, take: c.takes[c.activeTake]! }))
      .filter((c) => c.take.file === 'audio/guitar-take-2-x.wav');
    expect(playing.length).toBeGreaterThan(0);
    // The pre-roll stays in the file but is hidden. Wherever take 2 plays, the file must be past
    // its first 2.25 s. As one clip from beat 16 on it would start 0.25 s into the file, and beats
    // 16-20 (where take 1 played) would play 2 s of whatever the input heard during the count-in.
    expect(playing.map((c) => ({ start: c.start, offset: c.take.offset }))).toEqual(
      playing.map((c) => ({ start: c.start, offset: expect.toSatisfy((o: number) => o >= 2.25) })),
    );
  });

  it('a re-take from bar 7 leaves bars 5 and 6 as they were', () => {
    const song = songWith();
    const track = song.tracks[0]!;
    applyRecordedTake(song, {
      trackId: track.id,
      file: 'audio/guitar-take-1-x.wav',
      from: 16,
      start: 11.5,
      seconds: 2.25 + 8,
      takeNumber: 1,
    });
    // "Again from bar 7" (beat 24) to the end: 8 of take 1's 16 beats = 100 % of the shorter.
    applyRecordedTake(song, {
      trackId: track.id,
      file: 'audio/guitar-take-2-x.wav',
      from: 24,
      start: 19.5,
      seconds: 2.25 + 4,
      takeNumber: 2,
    });
    const clip = track.clips.find(
      (c): c is AudioClip =>
        c.kind === 'audio' && c.takes[c.activeTake]?.file === 'audio/guitar-take-2-x.wav',
    );
    expect(clip).toBeDefined();
    // As one clip from beat 16 on, the take's file would start 3.5 beats into it: offset −1.75 s.
    // The engine plays a negative offset as silence first (`engine/src/SongMirror.cpp`
    // applyAudioClip): beats 16-19.5 silent, then all 2.25 s of the count-in, then the new part.
    expect({ start: clip!.start, offset: clip!.takes[clip!.activeTake]!.offset }).toEqual({
      start: clip!.start,
      offset: expect.toSatisfy((o: number) => o >= 2.25),
    });
    const before = track.clips.find((c): c is AudioClip => c.kind === 'audio' && c.start === 16);
    expect([before!.length, before!.takes[before!.activeTake]!.file]).toEqual([
      8,
      'audio/guitar-take-1-x.wav',
    ]);
  });
});
