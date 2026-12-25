import { describe, expect, it } from 'vitest';
import { audioClip, guitar, songWith } from '../../test/song-builders.ts';
import { applyRecordedTake, nextTakeNumber, slugify, takeFileName } from './recording.ts';
import type { LandingTake } from './recording.ts';
import type { AudioClip } from './types.ts';

// Tempo 120 in the default song: one beat = 0.5 s.
function landing(extra: Partial<LandingTake>): LandingTake {
  return {
    trackId: '',
    file: 'audio/guitar-take-1-x.wav',
    start: 0,
    seconds: 4,
    from: 0,
    takeNumber: 1,
    ...extra,
  };
}

describe('applyRecordedTake', () => {
  it('makes a new clip from the recording on an empty track', () => {
    const song = songWith();
    const id = applyRecordedTake(song, landing({ trackId: guitar(song).id, start: 8, from: 8 }));
    const clip = guitar(song).clips[0] as AudioClip;
    expect(clip.id).toBe(id);
    expect([clip.start, clip.length, clip.takes[0]!.offset, clip.activeTake]).toEqual([8, 8, 0, 0]);
  });

  it('hides the count-in pre-roll: clip from `from`, offset into the file', () => {
    // from = 8, one bar of 4/4 count-in: the file starts at beat 3.5 (pre-roll 4.5 beats).
    const song = songWith();
    applyRecordedTake(
      song,
      landing({ trackId: guitar(song).id, start: 3.5, from: 8, seconds: 2.25 + 3 }),
    );
    const clip = guitar(song).clips[0] as AudioClip;
    expect(clip.start).toBe(8);
    expect(clip.length).toBeCloseTo(6);
    expect(clip.takes[0]!.offset).toBeCloseTo(2.25);
  });

  it('a recording stopped during the count-in adds nothing', () => {
    const song = songWith();
    const id = applyRecordedTake(
      song,
      landing({ trackId: guitar(song).id, start: 3.5, from: 8, seconds: 1 }),
    );
    expect(id).toBeNull();
    expect(guitar(song).clips).toEqual([]);
  });

  it('stacks onto a clip it overlaps by ≥ 50 %: union, aligned offsets, new take active', () => {
    const existing = audioClip(8, 8, [{ file: 'audio/old.wav', offset: 1 }]);
    const song = songWith(existing);
    // Recording covers beats 6..14 (overlap 6 of the shorter 8 = 75 %).
    applyRecordedTake(song, landing({ trackId: guitar(song).id, start: 6, from: 6, seconds: 4 }));
    expect(guitar(song).clips).toHaveLength(1);
    expect([existing.start, existing.length]).toEqual([6, 10]);
    expect(existing.takes.map((t) => [t.file, t.offset])).toEqual([
      ['audio/old.wav', 0],
      ['audio/guitar-take-1-x.wav', 0],
    ]);
    expect(existing.activeTake).toBe(1);
  });

  it('a later, shorter stacked take keeps its place via a negative offset', () => {
    const existing = audioClip(0, 8);
    const song = songWith(existing);
    applyRecordedTake(song, landing({ trackId: guitar(song).id, start: 2, from: 2, seconds: 2 }));
    expect([existing.start, existing.length]).toEqual([0, 8]);
    expect(existing.takes[1]!.offset).toBe(-1);
  });

  it('overwrites under 50 % overlap: the old clip is trimmed around the new one', () => {
    const existing = audioClip(0, 16, [{ offset: 0 }]);
    const after = audioClip(24, 8, [{ offset: 0 }]);
    const song = songWith(existing, after);
    // Recording 14..26: overlaps the first by 2 of 12 and the second by 2 of 8 (both < 50 %).
    applyRecordedTake(song, landing({ trackId: guitar(song).id, start: 14, from: 14, seconds: 6 }));
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 14],
      [14, 12],
      [26, 6],
    ]);
    expect((guitar(song).clips[2] as AudioClip).takes[0]!.offset).toBe(1);
  });

  it('a recording inside a longer clip stacks (100 % of the shorter one)', () => {
    const existing = audioClip(0, 16);
    const song = songWith(existing);
    applyRecordedTake(song, landing({ trackId: guitar(song).id, start: 4, from: 4, seconds: 2 }));
    expect(guitar(song).clips).toHaveLength(1);
    expect(existing.takes[1]!.offset).toBe(-2);
  });

  it('stacks on the clip with the largest overlap when two qualify', () => {
    const a = audioClip(0, 4);
    const b = audioClip(4, 4);
    const song = songWith(a, b);
    applyRecordedTake(
      song,
      landing({ trackId: guitar(song).id, start: 1.5, from: 1.5, seconds: 2.5 }),
    );
    // Recording 1.5..6.5: overlaps a by 2.5, b by 2.5 → first best (a) wins ties; b trimmed.
    expect(a.takes).toHaveLength(2);
    expect([a.start, a.length]).toEqual([0, 6.5]);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 6.5],
      [6.5, 1.5],
    ]);
  });

  it('loop recording: each pass is a take of the loop clip, the last full pass active', () => {
    const song = songWith();
    // Loop 8..16 = 4 s per pass; count-in pre-roll of 4.5 beats (2.25 s) before the loop.
    const id = applyRecordedTake(
      song,
      landing({
        trackId: guitar(song).id,
        start: 3.5,
        from: 8,
        seconds: 2.25 + 4 * 3 + 1.5,
        loop: { start: 8, end: 16 },
      }),
    );
    const clip = guitar(song).clips[0] as AudioClip;
    expect(clip.id).toBe(id);
    expect([clip.start, clip.length]).toEqual([8, 8]);
    expect(clip.takes.map((t) => t.offset)).toEqual([2.25, 6.25, 10.25, 14.25]);
    expect(clip.activeTake).toBe(2);
  });

  it('loop recording drops a final pass shorter than 0.1 s', () => {
    const song = songWith();
    applyRecordedTake(
      song,
      landing({
        trackId: guitar(song).id,
        start: 8,
        from: 8,
        seconds: 8.05,
        loop: { start: 8, end: 16 },
      }),
    );
    const clip = guitar(song).clips[0] as AudioClip;
    expect(clip.takes.map((t) => t.offset)).toEqual([0, 4]);
    expect(clip.activeTake).toBe(1);
  });

  it('a short take then a long one from the same beat: one clip, both takes, first name kept', () => {
    // A real session at beat 88, one bar of count-in (pre-roll 4.5 beats = 2.25 s): take 1
    // stopped ~1.9 beats in, take 3 ran ~8 beats. Take 3 covers all of take 1 (100 % of the
    // shorter), so it stacks: the clip grows to take 3's end, take 3 is active, take 1 stays
    // one click away (TAKE 1/2), and the clip keeps the name it was born with.
    const song = songWith();
    const track = guitar(song);
    const first = applyRecordedTake(
      song,
      landing({ trackId: track.id, start: 83.5, from: 88, seconds: 2.25 + 0.95, takeNumber: 1 }),
    );
    const third = applyRecordedTake(
      song,
      landing({
        trackId: track.id,
        file: 'audio/guitar-take-3-x.wav',
        start: 83.5,
        from: 88,
        seconds: 2.25 + 4.002,
        takeNumber: 3,
      }),
    );
    expect(third).toBe(first);
    expect(track.clips).toHaveLength(1);
    const clip = track.clips[0] as AudioClip;
    expect(clip.name).toBe(`${track.name} take 1`);
    expect(clip.start).toBe(88);
    expect(clip.length).toBeCloseTo(8.004);
    expect(clip.takes.map((t) => [t.file, t.offset])).toEqual([
      ['audio/guitar-take-1-x.wav', 2.25],
      ['audio/guitar-take-3-x.wav', 2.25],
    ]);
    expect(clip.activeTake).toBe(1);
  });

  it('loop passes stack onto an existing clip in the loop', () => {
    const existing = audioClip(8, 8, [{ file: 'audio/old.wav', offset: 3 }]);
    const song = songWith(existing);
    applyRecordedTake(
      song,
      landing({
        trackId: guitar(song).id,
        start: 8,
        from: 8,
        seconds: 8,
        loop: { start: 8, end: 16 },
      }),
    );
    expect(existing.takes.map((t) => t.offset)).toEqual([3, 0, 4]);
    expect(existing.activeTake).toBe(2);
  });
});

describe('take files', () => {
  it('numbers takes after the highest in audio/', () => {
    expect(nextTakeNumber([])).toBe(1);
    expect(
      nextTakeNumber(['guitar-take-3-20261215-101010.wav', 'vocals-take-12-x.wav', 'a.wav']),
    ).toBe(13);
  });

  it('slugs names and keeps file names unique within one recording', () => {
    expect(slugify('Lead Vöcals!')).toBe('lead-vocals');
    expect(slugify('ГИТАРА')).toBe('track');
    const taken = new Set<string>();
    expect(takeFileName('GUITAR', 4, '20261215-101010', taken)).toBe(
      'audio/guitar-take-4-20261215-101010.wav',
    );
    expect(takeFileName('guitar', 4, '20261215-101010', taken)).toBe(
      'audio/guitar-take-4-20261215-101010-2.wav',
    );
  });
});
