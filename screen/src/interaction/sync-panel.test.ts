import { describe, expect, it } from 'vitest';
import type { SyncReading } from '../api/types.ts';
import {
  defaultReference,
  fixLine,
  needsFix,
  referenceLine,
  referenceOptions,
  syncNote,
  syncWords,
} from './sync-panel.ts';

const r = (verdict: SyncReading['verdict'], offsetMs: number, driftMs = 0): SyncReading => ({
  clipId: 'c1',
  trackId: 't1',
  name: 'TAKE 1',
  offsetMs,
  confidence: verdict === 'unsure' ? 0.2 : 0.9,
  driftMs,
  verdict,
});

describe('the sync panel words', () => {
  it('says the verdict in words, with the ms for late and early', () => {
    expect(syncWords(r('in-sync', 2.4))).toBe('IN SYNC');
    expect(syncWords(r('late', 23.4))).toBe('23 MS LATE');
    expect(syncWords(r('early', -41.6))).toBe('42 MS EARLY');
    expect(syncWords(r('unsure', 80))).toBe('UNSURE');
    expect(syncWords(r('drifts', 12, 38))).toBe('DRIFTS');
  });

  it('an in-sync row still says how far off it is', () => {
    expect(syncNote(r('in-sync', 2.4))).toBe('2 MS LATE');
    expect(syncNote(r('in-sync', -3.6))).toBe('4 MS EARLY');
    expect(syncNote(r('in-sync', 0.3))).toBe('ON THE BEAT');
  });

  it('UNSURE and DRIFTS say in one plain line what that means', () => {
    expect(syncNote(r('unsure', 80))).toBe(
      'The measure is not sure enough to move it, so it stays where it is.',
    );
    expect(syncNote(r('drifts', 12, 38.2))).toBe(
      'It slips 38 ms from its start to its end: one move cannot line it up, so it stays.',
    );
    expect(syncNote(r('late', 23))).toBeNull();
  });

  it('only a late or early row offers FIX, whatever its numbers', () => {
    expect(needsFix(r('late', 23), 'audio')).toBe(true);
    expect(needsFix(r('early', -41), 'audio')).toBe(true);
    // The core's verdict decides, never a threshold of the window's own.
    expect(needsFix(r('in-sync', 40), 'audio')).toBe(false);
    expect(needsFix(r('unsure', 80), 'audio')).toBe(false);
    expect(needsFix(r('drifts', 30, 40), 'audio')).toBe(false);
  });

  it('a reading against the grid or drum notes never offers FIX: chords read late', () => {
    expect(needsFix(r('late', 23), 'grid')).toBe(false);
    expect(needsFix(r('early', -41), 'grid')).toBe(false);
    expect(needsFix(r('late', 23), 'drums')).toBe(false);
  });

  it('after a fix: what moved, what stayed with the reason of the core, and the undo key', () => {
    // Each moved clip with how far and which way (− = earlier), as sync.fix answers it.
    expect(fixLine({ moved: [{ clipId: 'a', ms: -23.4 }], skipped: [] }, (id) => id)).toBe(
      'Moved a 23 ms earlier · CTRL+Z undoes it',
    );
    // The reasons are the core's own words (core/src/commands/sync-defs.ts, audio/sync.ts).
    expect(
      fixLine(
        {
          moved: [
            { clipId: 'a', ms: -23 },
            { clipId: 'b', ms: 41 },
          ],
          skipped: [{ clipId: 'c', why: 'no room to move it on its track' }],
        },
        (id) => (id === 'c' ? 'RHYTHM TAKE 2 at 29.1.1' : id),
      ),
    ).toBe(
      'Moved 2 clips: a 23 ms earlier, b 41 ms later · CTRL+Z undoes it. Left as it was: RHYTHM TAKE 2 at 29.1.1, no room to move it on its track',
    );
    expect(
      fixLine(
        {
          moved: [],
          skipped: [
            { clipId: 'c', why: 'in sync (2.1 ms late): nothing to move' },
            { clipId: 'd', why: 'it is on the reference track DOUBLE' },
          ],
        },
        (id) => id.toUpperCase(),
      ),
    ).toBe(
      'Nothing moved. Left as it was: C, in sync (2.1 ms late): nothing to move; D, it is on the reference track DOUBLE',
    );
  });

  it('offers the other recordings first, then drum notes and the grid marked rough', () => {
    const t = (id: string, name: string, kind: 'audio' | 'drums', n = 1) => ({
      id,
      name,
      kind,
      clips:
        kind === 'drums'
          ? [{ kind: 'drums' as const, notes: Array.from({ length: n }, () => ({})) }]
          : Array.from({ length: n }, () => ({ kind: 'audio' as const })),
    });
    const tracks = [
      t('t1', 'RHYTHM', 'audio'),
      t('t3', 'DOUBLE', 'audio'),
      t('t6', 'EMPTY KIT', 'drums', 0),
      t('t5', 'DRUMS', 'drums', 12),
      t('t7', 'EMPTY', 'audio', 0),
      t('t99', 'VOCALS', 'audio'),
    ];
    // An exact reading (FIX works) first; nothing the core would refuse (no notes, no audio).
    expect(referenceOptions(tracks, 't1')).toEqual([
      { value: 't3', label: 'DOUBLE', kind: 'audio' },
      { value: 't99', label: 'VOCALS', kind: 'audio' },
      { value: 't5', label: 'DRUMS (ROUGH, NO FIX)', kind: 'drums' },
      { value: 'grid', label: 'THE GRID (ROUGH, NO FIX)', kind: 'grid' },
    ]);
    expect(defaultReference(tracks, 't1')).toBe('t3');
    // No other recording: the drum notes, else the grid.
    const alone = tracks.filter((x) => x.id === 't1' || x.kind === 'drums');
    expect(defaultReference(alone, 't1')).toBe('t5');
    expect(
      defaultReference(
        alone.filter((x) => x.id !== 't5'),
        't1',
      ),
    ).toBe('grid');
  });

  it('says what it measures against, and what it cannot see', () => {
    // Rough ones: why there is no FIX and what to do, once, then what it cannot see.
    expect(referenceLine(undefined, true)).toBe(
      'Against the beats the reading is rough: chords can read up to 30 ms late. Pick another recording in AGAINST to fix. A part off by a whole step of the beat (a sixteenth, an eighth) reads as in sync.',
    );
    expect(referenceLine({ name: 'DRUMS', kind: 'drums' }, true)).toBe(
      'Against the drum notes on DRUMS the reading is rough: chords can read up to 15 ms late. Pick another recording in AGAINST to fix. A part more than 200 ms off cannot be seen.',
    );
    // No second recording in the song: FIX needs one.
    expect(referenceLine({ name: 'DRUMS', kind: 'drums' }, false)).toBe(
      'Against the drum notes on DRUMS the reading is rough: chords can read up to 15 ms late. FIX needs a second recording to line up with. A part more than 200 ms off cannot be seen.',
    );
    expect(referenceLine({ name: 'DOUBLE', kind: 'audio' }, true)).toBe(
      'Against the recording on DOUBLE. A part more than 200 ms off cannot be seen.',
    );
  });
});
