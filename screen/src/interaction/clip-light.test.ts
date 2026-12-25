import { describe, expect, it } from 'vitest';
import type { Song, TrackInput } from '../../../core/src/model/types.ts';
import {
  CLIP_DB,
  NO_CLIP,
  NO_TAKE_CLIPS,
  clearClip,
  latchClips,
  noteTakeClips,
  takeClipText,
  takeInputNames,
} from './clip-light.ts';

/** A song with these tracks: [name, input]. */
function song(tracks: [string, TrackInput][]): Song {
  return {
    tracks: tracks.map(([name], i) => ({ id: `t${i}`, name })),
    session: {
      tracks: Object.fromEntries(
        tracks.map(([, input], i) => [`t${i}`, { input, armed: true, monitor: false }]),
      ),
    },
  } as unknown as Song;
}

describe('the inputs’ CLIP lights', () => {
  it('light at -0.5 dBFS and over, not below', () => {
    expect(CLIP_DB).toBe(-0.5);
    expect(latchClips(NO_CLIP, [-0.6, -30])).toBe(NO_CLIP);
    expect(latchClips(NO_CLIP, [-0.5, -30])).toEqual([-0.5, null]);
    expect(latchClips(NO_CLIP, [-60, 0.2])).toEqual([null, 0.2]);
  });

  it('stay lit while the level falls, and keep the highest peak', () => {
    const lit = latchClips(NO_CLIP, [-0.3, -30]);
    // Quieter reports change nothing: the same object, so nothing re-renders.
    expect(latchClips(lit, [-20, -30])).toBe(lit);
    expect(latchClips(lit, [-0.4, -30])).toBe(lit);
    expect(latchClips(lit, [0, -30])).toEqual([0, null]);
  });

  it('ignore what is not a level', () => {
    expect(latchClips(NO_CLIP, [])).toBe(NO_CLIP);
    expect(latchClips(NO_CLIP, [Number.NaN, Number.POSITIVE_INFINITY])).toBe(NO_CLIP);
  });

  it('go out only when cleared, one input at a time', () => {
    const both = latchClips(NO_CLIP, [-0.1, -0.2]);
    expect(clearClip(both, 0)).toEqual([null, -0.2]);
    expect(clearClip(clearClip(both, 0), 1)).toEqual([null, null]);
    expect(clearClip(NO_CLIP, 1)).toBe(NO_CLIP);
  });
});

describe('the toast after a take that clipped', () => {
  const s = song([
    ['RHYTHM', 'in1'],
    ['OLD', 'in12'],
    ['VOCALS', 'in2'],
    ['DRUMS', 'midi'],
  ]);

  it('knows which of the take’s tracks listen to IN 1 and IN 2 (an old in12 is IN 1)', () => {
    expect(takeInputNames(s, ['t0', 't2', 't3'])).toEqual(['RHYTHM', 'VOCALS']);
    expect(takeInputNames(s, ['t1'])).toEqual(['OLD', null]);
    expect(takeInputNames(s, ['t3'])).toEqual([null, null]);
  });

  it('counts only the inputs the take records, and the highest peak', () => {
    const names = takeInputNames(s, ['t2']);
    // IN 1 clipping does not touch a take of VOCALS on IN 2.
    expect(noteTakeClips(NO_TAKE_CLIPS, [0.5, -20], names, 4)).toBe(NO_TAKE_CLIPS);
    const a = noteTakeClips(NO_TAKE_CLIPS, [0.5, -0.3], names, 4);
    expect(takeClipText(a)).toBe('Take 4 may be clipped: VOCALS (IN 2) peaked at -0.3 dB');
    expect(noteTakeClips(a, [-1, -2], names, 4)).toBe(a);
    const b = noteTakeClips(a, [-1, 0.2], names, 4);
    expect(takeClipText(b)).toBe('Take 4 may be clipped: VOCALS (IN 2) peaked at 0.2 dB');
  });

  it('names both inputs in one sentence, with each one’s highest peak', () => {
    const names = takeInputNames(s, ['t0', 't2']);
    let acc = noteTakeClips(NO_TAKE_CLIPS, [0.1, -30], names, 4);
    acc = noteTakeClips(acc, [-30, -0.2], names, 4);
    acc = noteTakeClips(acc, [-0.4, -30], names, 4);
    expect(takeClipText(acc)).toBe(
      'Take 4 may be clipped: RHYTHM (IN 1) peaked at 0.1 dB, VOCALS (IN 2) at -0.2 dB',
    );
  });

  it('says nothing for a clean take', () => {
    expect(takeClipText(NO_TAKE_CLIPS)).toBeNull();
  });
});
