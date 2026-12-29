import { describe, expect, it } from 'vitest';
import { audioClip, guitar, songWith } from '../../test/song-builders.ts';
import { trimClip } from './clip-ops.ts';
import { applyRecordedTake, nextTakeNumber, slugify, takeFileName } from './recording.ts';
import type { LandingTake } from './recording.ts';
import type { AudioClip, Song } from './types.ts';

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

/** What the guitar plays at a beat: the file and the second in it, null in a gap. */
function heard(song: Song, beat: number): [string, number] | null {
  const clip = guitar(song).clips.find((c) => c.start <= beat && beat < c.start + c.length);
  if (!clip || clip.kind !== 'audio') return null;
  const take = clip.takes[clip.activeTake]!;
  return [take.file, Math.round((take.offset + (beat - clip.start) * 0.5) * 1e6) / 1e6];
}

/** Each clip of the guitar as [start, end, its files in order, the playing one]. */
function laidOut(song: Song): [number, number, string[], string][] {
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return (guitar(song).clips as AudioClip[]).map((c) => [
    round(c.start),
    round(c.start + c.length),
    c.takes.map((t) => t.file),
    c.takes[c.activeTake]!.file,
  ]);
}

/** Records take `n` on the guitar from one beat to another. */
function record(song: Song, n: number, from: number, to: number): string | null {
  return applyRecordedTake(
    song,
    landing({
      trackId: guitar(song).id,
      file: `take-${n}`,
      start: from,
      from,
      seconds: (to - from) * 0.5,
      takeNumber: n,
    }),
  );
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

  it('a try that begins earlier and ends a little earlier keeps its place in the clip', () => {
    const existing = audioClip(8, 8);
    const song = songWith(existing);
    applyRecordedTake(song, landing({ trackId: guitar(song).id, start: 7, from: 7, seconds: 4 }));
    expect([existing.start, existing.length]).toEqual([7, 9]);
    expect(existing.takes.map((t) => t.offset)).toEqual([-0.5, 0]);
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

  it('stacks on the clip with the largest overlap when two qualify', () => {
    const a = audioClip(0, 4);
    const b = audioClip(4, 4);
    const song = songWith(a, b);
    applyRecordedTake(
      song,
      landing({ trackId: guitar(song).id, start: 1.5, from: 1.5, seconds: 2.5 }),
    );
    // Recording 1.5..6.5: overlaps a by 2.5, b by 2.5 → first best (a) wins ties; b trimmed.
    // What a played before the recording stays a clip of its own.
    expect(a.takes).toHaveLength(1);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 1.5],
      [1.5, 5],
      [6.5, 1.5],
    ]);
    expect((guitar(song).clips[1] as AudioClip).takes).toHaveLength(2);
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

describe('a take changes only what it was played over', () => {
  it('recorded over the second half: the first half plays on as it was', () => {
    const old = audioClip(0, 16, [{ file: 'old', offset: 3 }], { name: 'Verse' });
    const song = songWith(old);
    const id = record(song, 2, 8, 16);
    expect(laidOut(song)).toEqual([
      [0, 8, ['old'], 'old'],
      [8, 16, ['old', 'take-2'], 'take-2'],
    ]);
    expect(heard(song, 4)).toEqual(['old', 5]);
    expect(heard(song, 10)).toEqual(['take-2', 1]);
    // The first half is still the clip it was; the take is in the new one.
    expect(guitar(song).clips[0]).toBe(old);
    expect(guitar(song).clips[1]!.id).toBe(id);
    expect(guitar(song).clips.map((c) => c.name)).toEqual(['Verse', 'Verse']);
  });

  it('the old take is one click away in the recorded part, in its place', () => {
    const song = songWith(audioClip(0, 16, [{ file: 'old', offset: 3 }]));
    record(song, 2, 8, 16);
    (guitar(song).clips[1] as AudioClip).activeTake = 0;
    expect(heard(song, 10)).toEqual(['old', 8]);
  });

  it('recorded into the middle: what comes after it plays on too', () => {
    // A real one: 40.27 beats, a second try of the bars from 26.25 to 33.55.
    const song = songWith();
    record(song, 1, 0, 40.27);
    record(song, 2, 26.25, 33.55);
    expect(laidOut(song)).toEqual([
      [0, 26.25, ['take-1'], 'take-1'],
      [26.25, 33.55, ['take-1', 'take-2'], 'take-2'],
      [33.55, 40.27, ['take-1'], 'take-1'],
    ]);
    expect(heard(song, 12)).toEqual(['take-1', 6]);
    expect(heard(song, 38)).toEqual(['take-1', 19]);
  });

  it('six tries from one place, some shorter than the last: one clip, every try in it', () => {
    // A real session: every try from beat 0.25, stopped where it went wrong or was over.
    const song = songWith();
    const ends = [21.98, 4.16, 20.57, 21.26, 25.4, 79.7];
    for (const [i, end] of ends.entries()) {
      record(song, i + 1, 0.25, end);
      const clips = guitar(song).clips;
      expect(heard(song, 1), `after try ${i + 1}`).toEqual([`take-${i + 1}`, 0.375]);
      // Nothing as short as a scrap is left behind a try.
      for (const c of clips) expect(c.length, `after try ${i + 1}`).toBeGreaterThan(2);
    }
    const files = ends.map((_, i) => `take-${i + 1}`);
    expect(laidOut(song)).toEqual([[0.25, 79.7, files, 'take-6']]);
  });

  it('a try from the start stopped early: the rest plays on as it was', () => {
    const song = songWith();
    record(song, 1, 0, 16);
    record(song, 2, 0, 5);
    expect(laidOut(song)).toEqual([
      [0, 5, ['take-1', 'take-2'], 'take-2'],
      [5, 16, ['take-1'], 'take-1'],
    ]);
    expect(heard(song, 9)).toEqual(['take-1', 4.5]);
  });

  it('only a scrap left behind the try (half a bar, a quarter of the clip): it goes along', () => {
    const over = (length: number, end: number) => {
      const song = songWith(audioClip(0, length, [{ file: 'old' }]));
      record(song, 2, 0, end);
      return guitar(song).clips.map((c) => c.start + c.length);
    };
    expect(over(16, 14)).toEqual([16]);
    expect(over(16, 13.9)).toEqual([13.9, 16]);
    expect(over(4, 3)).toEqual([4]);
    expect(over(4, 2.9)).toEqual([2.9, 4]);
  });

  it('a bar put right in the middle ends a little late: the next bar is no scrap', () => {
    const song = songWith(audioClip(0, 16, [{ file: 'old' }]));
    record(song, 2, 8, 12.5);
    expect(laidOut(song).map(([start, end]) => [start, end])).toEqual([
      [0, 8],
      [8, 12.5],
      [12.5, 16],
    ]);
  });

  it('tries at a place in the middle stay choices when a longer one covers them', () => {
    const song = songWith();
    record(song, 1, 0, 80);
    record(song, 2, 26, 33);
    record(song, 3, 26, 35);
    record(song, 4, 26, 50);
    expect(laidOut(song)).toEqual([
      [0, 26, ['take-1'], 'take-1'],
      [26, 50, ['take-1', 'take-2', 'take-3', 'take-4'], 'take-4'],
      [50, 80, ['take-1'], 'take-1'],
    ]);
    // Each in its place: take 3 began at beat 26.
    const clip = guitar(song).clips[1] as AudioClip;
    expect(clip.takes.map((t) => t.offset)).toEqual([13, 0, 0, 0]);
  });

  it('the whole section again: one clip again, with the parts played into it', () => {
    const song = songWith();
    record(song, 1, 0, 32);
    record(song, 2, 8, 12);
    record(song, 3, 0, 32);
    expect(laidOut(song)).toEqual([[0, 32, ['take-1', 'take-2', 'take-3'], 'take-3']]);
    const clip = guitar(song).clips[0] as AudioClip;
    clip.activeTake = 1;
    expect(heard(song, 9)).toEqual(['take-2', 0.5]);
  });

  it('a repeated section under the take gives no choices of its own', () => {
    // The same recording twice, the second time as a copy later in the song: another place.
    const song = songWith(
      audioClip(0, 12, [{ file: 'old', offset: 2 }]),
      audioClip(12, 12, [{ file: 'old', offset: 2 }]),
    );
    record(song, 2, 0, 24);
    expect(laidOut(song)).toEqual([[0, 24, ['old', 'take-2'], 'take-2']]);
  });

  it('a loop inside a longer clip: only the loop has the new takes', () => {
    const song = songWith(audioClip(0, 32, [{ file: 'old' }]));
    applyRecordedTake(
      song,
      landing({
        trackId: guitar(song).id,
        file: 'loop',
        start: 8,
        from: 8,
        seconds: 8,
        loop: { start: 8, end: 16 },
      }),
    );
    expect(laidOut(song)).toEqual([
      [0, 8, ['old'], 'old'],
      [8, 16, ['old', 'loop', 'loop'], 'loop'],
      [16, 32, ['old'], 'old'],
    ]);
    expect((guitar(song).clips[1] as AudioClip).activeTake).toBe(2);
  });

  it('each part keeps the loudness and the fade it had', () => {
    const old = audioClip(0, 32, [{ file: 'old' }], { gain: -3, fadeIn: 2, fadeOut: 1.5 });
    const song = songWith(old);
    record(song, 2, 8, 16);
    const clips = guitar(song).clips as AudioClip[];
    expect(clips.map((c) => c.gain)).toEqual([-3, -3, -3]);
    expect(clips[0]!.fadeIn).toBe(2);
    expect(clips[2]!.fadeOut).toBe(1.5);
  });

  it('where the two recordings meet both fade for 1.5 ms, so the cut does not click', () => {
    const fades = (song: Song) =>
      (guitar(song).clips as AudioClip[]).map((c) => [c.fadeIn, c.fadeOut]);
    let song = songWith(audioClip(0, 32, [{ file: 'old' }]));
    record(song, 2, 8, 16);
    expect(fades(song)).toEqual([
      [0, 0.0015],
      [0.0015, 0.0015],
      [0.0015, 0],
    ]);
    // Nothing meets at the start of a try that begins with the clip.
    song = songWith(audioClip(0, 32, [{ file: 'old' }]));
    record(song, 2, 0, 16);
    expect(fades(song)).toEqual([
      [0, 0.0015],
      [0.0015, 0],
    ]);
    // A long fade-in of the clip makes room for it.
    song = songWith(audioClip(0, 32, [{ file: 'old' }], { fadeIn: 6 }));
    record(song, 2, 8, 32);
    expect(fades(song)[0]).toEqual([4 - 0.0015, 0.0015]);
  });

  it('so do they at both ends of a take that reaches from one clip into the next', () => {
    const fades = (song: Song) =>
      (guitar(song).clips as AudioClip[]).map((c) => [c.start, c.fadeIn, c.fadeOut]);
    const both = [
      [0, 0.0015],
      [0.0015, 0.0015],
      [0.0015, 0],
    ];
    // Half of each: it is a take of the first one.
    let song = songWith(audioClip(0, 8, [{ file: 'a' }]), audioClip(8, 8, [{ file: 'b' }]));
    record(song, 2, 4, 12);
    expect(fades(song)).toEqual([0, 4, 12].map((start, i) => [start, ...both[i]!]));
    // A little of each: it is a clip of its own.
    song = songWith(audioClip(0, 16, [{ file: 'a' }]), audioClip(24, 8, [{ file: 'b' }]));
    record(song, 2, 14, 26);
    expect(fades(song)).toEqual([0, 14, 26].map((start, i) => [start, ...both[i]!]));
    // Nothing of the next clip is cut where a take ends at its start.
    song = songWith(audioClip(8, 8, [{ file: 'b' }]));
    record(song, 2, 0, 8);
    expect(fades(song)).toEqual([
      [0, 0, 0],
      [8, 0, 0],
    ]);
  });

  it('a fade that is cut through gets shorter: nothing begins from silence behind the take', () => {
    const fades = (song: Song) =>
      (guitar(song).clips as AudioClip[]).map((c) => [c.start, c.fadeIn, c.fadeOut]);
    // Six seconds of fade-in, and a take over the first two.
    let song = songWith(audioClip(0, 32, [{ file: 'old' }], { fadeIn: 6 }));
    record(song, 2, 0, 4);
    expect(fades(song)).toEqual([
      [0, 2 - 0.0015, 0.0015],
      [4, 0.0015, 0],
    ]);
    // The same for a clip that the take only reaches into.
    song = songWith(audioClip(8, 32, [{ file: 'old' }], { fadeIn: 6 }));
    record(song, 2, 0, 12);
    expect(fades(song)).toEqual([
      [0, 0, 0.0015],
      [12, 0.0015, 0],
    ]);
  });
});

describe('a take that waited over an older recording', () => {
  // REC at beat 88 with a bar of count-in, over 60 beats that are there; the first note at 104.
  const waited = () => {
    const song = songWith(audioClip(88, 60, [{ file: 'old', offset: 2.25 }]));
    const id = applyRecordedTake(
      song,
      landing({
        trackId: guitar(song).id,
        file: 'take-2',
        start: 83.5,
        from: 88,
        seconds: 2.25 + 35,
        playedFrom: 104,
        takeNumber: 2,
      }),
    );
    return { song, id };
  };

  it('the old one plays on until the first note, and is a choice from there', () => {
    const { song, id } = waited();
    expect(laidOut(song)).toEqual([
      [88, 104, ['old'], 'old'],
      [104, 158, ['old', 'take-2'], 'take-2'],
    ]);
    expect(guitar(song).clips[1]!.id).toBe(id);
    expect(heard(song, 96)).toEqual(['old', 2.25 + 4]);
    expect(heard(song, 110)).toEqual(['take-2', 2.25 + 11]);
    (guitar(song).clips[1] as AudioClip).activeTake = 0;
    expect(heard(song, 110)).toEqual(['old', 2.25 + 11]);
  });

  it('what it recorded before the first note comes back when its edge is dragged there', () => {
    const { song, id } = waited();
    trimClip(song, guitar(song).clips[0]!.id, 'end', 96);
    trimClip(song, id!, 'start', 90);
    expect(laidOut(song).map(([start, end]) => [start, end])).toEqual([
      [88, 96],
      [96, 158],
    ]);
    expect(heard(song, 98)).toEqual(['take-2', 2.25 + 5]);
  });

  it('on a clip of its own it is named and placed like any take', () => {
    const song = songWith(audioClip(88, 10, [{ file: 'old' }]));
    const id = applyRecordedTake(
      song,
      landing({
        trackId: guitar(song).id,
        start: 83.5,
        from: 88,
        seconds: 2.25 + 20,
        playedFrom: 104,
        takeNumber: 5,
      }),
    );
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [88, 10],
      [104, 24],
    ]);
    const clip = guitar(song).clips[1] as AudioClip;
    expect([clip.id, clip.name]).toEqual([id, `${guitar(song).name} take 5`]);
    expect(clip.takes[0]!.offset).toBeCloseTo(2.25 + 8, 9);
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
