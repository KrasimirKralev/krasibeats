import { describe, expect, it } from 'vitest';
import type { Song, TrackInput } from '../../../core/src/model/types.ts';
import { recPlan, recPlanText, toTracks } from './rec-plan.ts';

/** A song with these tracks: [name, input, armed]. */
function song(
  tracks: [string, TrackInput, boolean][],
  loop = { on: false, start: 120, end: 128 },
  countInBars = 1,
  timeSig: [number, number] = [4, 4],
): Song {
  return {
    timeSig,
    tracks: tracks.map(([name], i) => ({ id: `t${i}`, name })),
    session: {
      loop,
      countInBars,
      tracks: Object.fromEntries(
        tracks.map(([, input, armed], i) => [
          `t${i}`,
          { input, armed, monitor: false, mute: false, solo: false },
        ]),
      ),
    },
  } as unknown as Song;
}

describe('what F9 will record', () => {
  it('lists the armed tracks with an input, in song order, as the core does', () => {
    const s = song([
      ['RHYTHM', 'in1', true],
      ['DOUBLE', 'none', true],
      ['DRUMS', 'midi', false],
      ['VOCALS', 'in2', true],
    ]);
    expect(recPlan(s, 96).tracks).toEqual(['RHYTHM', 'VOCALS']);
  });

  it('starts at the cursor, or at the loop start while the loop is on (recordArgs)', () => {
    const tracks: [string, TrackInput, boolean][] = [['VOCALS', 'in2', true]];
    expect(recPlan(song(tracks), 97)).toMatchObject({ from: 97, loop: null });
    const looped = recPlan(song(tracks, { on: true, start: 120, end: 128 }), 97);
    expect(looped).toMatchObject({ from: 120, loop: { start: 120, end: 128 } });
    // A loop with no length is no loop for F9 either.
    expect(recPlan(song(tracks, { on: true, start: 8, end: 8 }), 97).from).toBe(97);
  });

  it('says it in two short lines and one full sentence', () => {
    const one = recPlanText(recPlan(song([['VOCALS', 'in2', true]]), 96), [4, 4], 1);
    expect(one).toEqual({
      to: '→ VOCALS',
      more: '',
      from: 'From bar 25',
      full: 'F9 records VOCALS from bar 25, after a 1-bar count-in',
    });
    const two = recPlanText(
      recPlan(
        song(
          [
            ['RHYTHM', 'in1', true],
            ['VOCALS', 'in2', true],
          ],
          { on: true, start: 120, end: 128 },
        ),
        96,
      ),
      [4, 4],
      0,
    );
    expect(two).toEqual({
      to: '→ RHYTHM',
      more: '+1',
      from: 'Loop 31–32',
      full: 'F9 records RHYTHM and VOCALS in the loop, bars 31–32, with no count-in',
    });
  });

  it('names the beat when the take does not start on a bar line', () => {
    const tracks: [string, TrackInput, boolean][] = [['VOCALS', 'in2', true]];
    expect(recPlanText(recPlan(song(tracks), 97), [4, 4], 1).from).toBe('From 25.2');
    expect(recPlanText(recPlan(song(tracks), 97.25), [4, 4], 1).from).toBe('From 25.2.2');
    const bar = song(tracks, { on: true, start: 120, end: 124 });
    expect(recPlanText(recPlan(bar, 0), [4, 4], 2).from).toBe('Loop bar 31');
    expect(recPlanText(recPlan(bar, 0), [4, 4], 2).full).toContain('after a 2-bar count-in');
  });

  it('never cuts the count of the other tracks', () => {
    expect(toTracks(['LEAD VOCALS DOUBLE TAKE', 'RHYTHM'])).toEqual({
      to: '→ LEAD VOCALS DOUBLE TAKE',
      more: '+1',
    });
    expect(toTracks(['VOCALS'])).toEqual({ to: '→ VOCALS', more: '' });
  });

  it('says so when nothing will record, and names an armed track that has no input', () => {
    const none = recPlanText(recPlan(song([['RHYTHM', 'in1', false]]), 0), [4, 4], 1);
    expect(none.to).toBe('Nothing to record');
    expect(none.full).toBe('Nothing will record: arm a track with ● first');
    const deaf = recPlanText(recPlan(song([['DOUBLE', 'none', true]]), 0), [4, 4], 1);
    expect(deaf.to).toBe('Nothing to record');
    expect(deaf.full).toBe('Nothing will record: DOUBLE is armed with no input');
    const some = recPlanText(
      recPlan(
        song([
          ['A', 'in1', true],
          ['B', 'in2', true],
          ['C', 'midi', true],
          ['D', 'none', true],
          ['E', 'none', true],
        ]),
        0,
      ),
      [4, 4],
      1,
    );
    expect([some.to, some.more]).toEqual(['→ A', '+2']);
    expect(some.full).toBe(
      'F9 records A, B and C from bar 1, after a 1-bar count-in; D and E are armed with no input',
    );
  });
});
