import { describe, expect, it } from 'vitest';
import type { Clip } from '../../../core/src/model/types.ts';
import {
  addNoteArgs,
  agentDid,
  exportRange,
  loopArgs,
  agentParagraphs,
  latestUndoGroup,
  pasteTargets,
  playSelectionArgs,
  recordArgs,
  recordedNotice,
  savedAtMs,
  spanTaken,
  takenBy,
  trackMoveIndex,
  undoFlags,
  undoLabels,
  undoPlace,
  type ClipboardTrack,
} from './contract.ts';

describe('contract readings', () => {
  it('L loops the selection, else toggles the loop, else makes 4 bars at the cursor', () => {
    const loop = { on: true, start: 120, end: 128 };
    expect(loopArgs({ start: 70, end: 74 }, loop, 98, [4, 4])).toEqual({
      on: true,
      start: 70,
      end: 74,
    });
    expect(loopArgs(null, loop, 98, [4, 4])).toEqual({ on: false });
    expect(loopArgs(null, { ...loop, on: false }, 98, [4, 4])).toEqual({ on: true });
    const none = { on: false, start: 0, end: 0 };
    expect(loopArgs(null, none, 98, [4, 4])).toEqual({ on: true, start: 96, end: 112 });
    // 6/8: three quarter notes to the bar; beat 7 is in bar 3 (beats 6-9).
    expect(loopArgs(null, none, 7, [6, 8])).toEqual({ on: true, start: 6, end: 18 });
    expect(loopArgs({ start: 70, end: 70 }, none, 0, [4, 4])).toEqual({
      on: true,
      start: 0,
      end: 16,
    });
  });

  it('L on a selection the loop already plays turns the loop off; again turns it on', () => {
    const clip = { start: 96, end: 112 };
    expect(loopArgs(clip, { on: true, ...clip }, 0, [4, 4])).toEqual({ on: false });
    // The same range within the screen's beat tolerance.
    expect(loopArgs({ start: 96, end: 112 + 1e-12 }, { on: true, ...clip }, 0, [4, 4])).toEqual({
      on: false,
    });
    expect(loopArgs(clip, { on: false, ...clip }, 0, [4, 4])).toEqual({ on: true, ...clip });
    expect(loopArgs(clip, { on: true, start: 96, end: 113 }, 0, [4, 4])).toEqual({
      on: true,
      ...clip,
    });
  });

  it('exports the time selection, else the loop while it is on, else the song', () => {
    const loop = { on: true, start: 120, end: 128 };
    expect(exportRange({ start: 70, end: 74 }, loop, [4, 4])).toEqual({
      args: { start: 70, end: 74 },
      label: 'the selection (bars 18–19)',
    });
    expect(exportRange(null, loop, [4, 4])).toEqual({
      args: { start: 120, end: 128 },
      label: 'the loop (bars 31–32)',
    });
    expect(exportRange(null, { on: true, start: 120, end: 124 }, [4, 4]).label).toBe(
      'the loop (bar 31)',
    );
    // 6/8: three quarter notes to the bar.
    expect(exportRange(null, { on: true, start: 6, end: 12 }, [6, 8]).label).toBe(
      'the loop (bars 3–4)',
    );
    expect(exportRange(null, { ...loop, on: false }, [4, 4])).toEqual({
      args: {},
      label: 'the whole song',
    });
    expect(exportRange({ start: 70, end: 70 }, { ...loop, on: false }, [4, 4]).args).toEqual({});
  });

  it('records from the loop start while the loop is on, else from the cursor', () => {
    expect(recordArgs(80, { on: true, start: 120, end: 128 })).toEqual({ from: 120 });
    expect(recordArgs(80, { on: false, start: 120, end: 128 })).toEqual({ from: 80 });
    // A loop with no length is no loop.
    expect(recordArgs(80, { on: true, start: 120, end: 120 })).toEqual({ from: 80 });
  });

  it('turns an insertion slot into the final index for track.move', () => {
    // Five tracks, the second (index 1) dragged below the fourth: slot 4 -> index 3.
    expect(trackMoveIndex(1, 4)).toBe(3);
    expect(trackMoveIndex(1, 5)).toBe(4);
    // Dragged up above the first: slot 0 -> index 0.
    expect(trackMoveIndex(3, 0)).toBe(0);
    expect(trackMoveIndex(3, 1)).toBe(1);
    // Dropped on its own place.
    expect(trackMoveIndex(2, 2)).toBe(2);
    expect(trackMoveIndex(2, 3)).toBe(2);
  });

  it('reads the newest undo step from the end of history.undo', () => {
    expect(latestUndoGroup(null)).toBeUndefined();
    expect(latestUndoGroup({ undo: [], redo: [] })).toBeUndefined();
    expect(
      latestUndoGroup({
        undo: [
          { label: 'a', group: 'g1' },
          { label: 'b', group: 'g2' },
        ],
        redo: [],
      }),
    ).toBe('g2');
    expect(
      latestUndoGroup({ undo: [{ label: 'a', group: 'g1' }, { label: 'b' }], redo: [] }),
    ).toBeUndefined();
    expect(undoFlags({ undo: [{ label: 'a' }], redo: [] })).toEqual({
      canUndo: true,
      canRedo: false,
    });
  });

  it('says where the steps of an agent turn lie: next, under something newer, or gone', () => {
    const undo = [
      { label: 'a', group: 'g1' },
      { label: 'b', group: 'g2' },
      { label: 'c', group: 'g2' },
    ];
    expect(undoPlace({ undo, redo: [] }, 'g2')).toBe('next');
    expect(undoPlace({ undo, redo: [] }, 'g1')).toBe('above');
    expect(undoPlace({ undo: [...undo, { label: 'mine' }], redo: [] }, 'g2')).toBe('above');
    expect(undoPlace({ undo: [], redo: undo }, 'g2')).toBe('gone');
    expect(undoPlace(null, 'g2')).toBe('gone');
  });

  it('reads the labels of the next undo and redo off the history (the newest is last)', () => {
    expect(
      undoLabels({
        undo: [{ label: 'Add track' }, { label: 'Move clip' }],
        redo: [{ label: 'x' }],
      }),
    ).toEqual({ undoLabel: 'Move clip', redoLabel: 'x' });
    expect(undoLabels({ undo: [], redo: [] })).toEqual({
      undoLabel: undefined,
      redoLabel: undefined,
    });
  });

  it('keeps each agent text block as a paragraph', () => {
    expect(agentParagraphs(['a'], '  Done.  ')).toEqual(['a', 'Done.']);
    expect(agentParagraphs(['a'], '   ')).toEqual(['a']);
  });

  it('sends drum hits in beats from the clip start', () => {
    expect(addNoteArgs('c1', 6, 0.25, 'snare', 100)).toEqual({
      clipId: 'c1',
      beat: 1.5,
      drum: 'snare',
      velocity: 100,
    });
  });

  describe('where a copy goes', () => {
    const audio = { id: 'x', kind: 'audio', start: 0 } as Clip;
    const hits = { id: 'h', kind: 'drums', start: 0 } as unknown as Clip;
    const kinds = ['audio', 'audio', 'drums', 'audio', 'drums', 'audio'] as const;
    const tracks = kinds.map((kind, i) => ({ id: 'abcdef'[i]!, kind }));
    const goes = (rows: ClipboardTrack[], chosen: string, on = tracks) =>
      pasteTargets(rows, on, chosen)?.map((r) => r.trackId) ?? null;
    const two = [
      { row: 0, trackId: 'b', clips: [audio] },
      { row: 1, trackId: 'c', clips: [hits] },
    ];

    it('from one track: onto the chosen one, and the core says when it does not fit', () => {
      const one = [{ row: 0, trackId: 'a', clips: [audio] }];
      expect(goes(one, 'd')).toEqual(['d']);
      expect(goes(one, 'c')).toEqual(['c']);
      // A stretch of time over two tracks, with nothing in it on the upper one, which is chosen.
      const lower = [
        { row: 0, trackId: 'a', clips: [] },
        { row: 1, trackId: 'b', clips: [audio] },
      ];
      expect(goes(lower, 'a')).toEqual(['b']);
      expect(goes(lower, 'd')).toEqual(['d']);
    });

    it('from several: back onto their own when one of those was clicked, else from there down', () => {
      expect(goes(two, 'b')).toEqual(['b', 'c']);
      expect(goes(two, 'c')).toEqual(['b', 'c']);
      expect(goes(two, 'd')).toEqual(['d', 'e']);
      // Rows left out between them stay left out.
      const apart = [two[0]!, { row: 2, trackId: 'd', clips: [audio] }];
      expect(goes(apart, 'd')).toEqual(['b', 'd']);
      expect(goes(apart, 'a')).toBeNull();
    });

    it('all of it or nothing', () => {
      expect(goes(two, 'a')).toBeNull();
      expect(goes(two, 'f')).toBeNull();
      // One of their own tracks is gone: they are not at home any more.
      const without = tracks.filter((t) => t.id !== 'c');
      expect(goes(two, 'b', without)).toBeNull();
      expect(goes(two, 'd', without)).toEqual(['d', 'e']);
      // Nor does the part of the missing one land on the track that took its place.
      const guitars = [two[0]!, { row: 1, trackId: 'x', clips: [audio] }];
      const left = tracks.filter((t) => t.kind === 'audio');
      expect(goes(guitars, 'b', left)).toBeNull();
      expect(goes(guitars, 'a', left)).toEqual(['a', 'b']);
    });
  });

  it('plays a selection from its start and reads saved.at either way', () => {
    expect(playSelectionArgs({ start: 12 })).toEqual({ from: 12 });
    expect(savedAtMs(1234)).toBe(1234);
    expect(savedAtMs('2026-01-15T10:00:00.000Z')).toBe(Date.parse('2026-01-15T10:00:00.000Z'));
    expect(Number.isFinite(savedAtMs('nonsense'))).toBe(true);
  });
});

describe('agentDid', () => {
  it('prefers the done summary', () => {
    expect(agentDid('Moved 14 hits', [{ kind: 'tool', tool: 'clip.move', summary: 'Move' }])).toBe(
      'Moved 14 hits',
    );
  });

  it('lists the labels of the steps, once each, without the song read', () => {
    const items = [
      { kind: 'text', text: 'On it' },
      { kind: 'tool', tool: 'song_summary', summary: 'Read the song' },
      { kind: 'tool', tool: 'track.setVolume', summary: 'Volume VOCALS +3 dB' },
      { kind: 'tool', tool: 'track.setVolume', summary: 'Volume VOCALS +3 dB' },
      { kind: 'tool', tool: 'clip.split' },
    ];
    expect(agentDid(undefined, items)).toBe('Volume VOCALS +3 dB · clip.split');
  });

  it('leaves out the steps that only read: hearing, measuring, reading notes', () => {
    const items = [
      { kind: 'tool', tool: 'analysis.listen', summary: 'Listen to the recording' },
      { kind: 'tool', tool: 'drums.fromTrack', summary: 'Write drums' },
      { kind: 'tool', tool: 'drums.notes', summary: 'Read drum hits' },
      { kind: 'tool', tool: 'bass_notes', summary: 'Read bass notes' },
      { kind: 'tool', tool: 'sync.check', summary: 'Check sync' },
    ];
    expect(agentDid(undefined, items)).toBe('Write drums');
  });

  it('has nothing to say for a reply that only read', () => {
    expect(
      agentDid(undefined, [{ kind: 'tool', tool: 'song_summary', summary: 'Read the song' }]),
    ).toBeUndefined();
  });
});

describe('recordedNotice', () => {
  it('says when a take recorded nothing, and why', () => {
    expect(recordedNotice({ clipIds: [], takeNumber: 2, nothing: 'count-in' })).toBe(
      'Take 2 stopped in the count-in: nothing recorded',
    );
    expect(recordedNotice({ clipIds: [], takeNumber: 5, nothing: 'empty' })).toBe(
      'Take 5 recorded nothing',
    );
  });

  it('is quiet for a take that landed and for an older core without the field', () => {
    expect(recordedNotice({ clipIds: ['c1'] })).toBeNull();
    expect(recordedNotice({ clipIds: [] })).toBeNull();
  });
});

describe('the 400 of drums.fromTrack / bass.fromTrack when the span already holds clips', () => {
  // The contract fixes "400 naming the bars", not the sentence: any 400 that names bars and says
  // they are taken (already, hold, occupied, taken, in the way, replace) counts.
  it('reads the bars from the sentences the core may write', () => {
    expect(spanTaken('Bars 17-36 of DRUMS already hold clips; send replace: true')).toEqual({
      first: 17,
      last: 36,
    });
    expect(spanTaken('bars 9–16 already hold clips')).toEqual({ first: 9, last: 16 });
    expect(spanTaken('Bar 5 already holds a clip')).toEqual({ first: 5, last: 5 });
    expect(spanTaken('The span (bars 3 - 4) is taken by clips on BASS')).toEqual({
      first: 3,
      last: 4,
    });
    expect(spanTaken('Clips are in the way in bars 12-30')).toEqual({ first: 12, last: 30 });
    // The core's own words: every taken stretch is named; the question spans them all.
    expect(
      spanTaken('BASS already has clips in bars 17-36. Pass replace: true to write over them'),
    ).toEqual({ first: 17, last: 36 });
    expect(
      spanTaken(
        'Drums already has clips in bars 5-8, bar 12. Pass replace: true to write over them',
      ),
    ).toEqual({ first: 5, last: 12 });
  });

  it('is not fooled by other refusals, also ones that name bars', () => {
    expect(spanTaken('RHYTHM has no audio to follow')).toBeNull();
    expect(spanTaken('Bars 1-4 are silent: nothing to follow')).toBeNull();
    expect(spanTaken('Stop recording first')).toBeNull();
    expect(spanTaken('Clips already there')).toBeNull();
  });

  it('names the track whose clips are in the way, from the core sentence', () => {
    expect(
      takenBy('DRUMS already has clips in bars 17-36. Pass replace: true to write over them'),
    ).toBe('DRUMS');
    expect(takenBy('Bass 2 already has clips in bar 2. Pass replace: true')).toBe('Bass 2');
    expect(takenBy('bars 9–16 already hold clips')).toBeNull();
  });
});
