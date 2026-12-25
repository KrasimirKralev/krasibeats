import { describe, expect, it } from 'vitest';
import { menuItems, rightClickPatch, type RightClickHit } from './context-menu.ts';

const hit = (over: Partial<RightClickHit> = {}): RightClickHit => ({
  trackId: 't2',
  beat: 40,
  rawBeat: 40.2,
  clipId: null,
  ...over,
});
const range = { start: 32, end: 48, trackIds: ['t2', 't3'] };

describe('what a right-click selects before the menu opens', () => {
  it('inside the time selection it changes nothing: the menu acts on that selection', () => {
    const state = { selection: range, selectedClips: [], selTrackId: 't2' };
    expect(rightClickPatch(state, hit({ trackId: 't3', rawBeat: 47.9 }))).toEqual({});
    // Even over a clip that lies inside the selected time.
    expect(rightClickPatch(state, hit({ clipId: 'c9' }))).toEqual({});
  });

  it('outside the selected time or tracks the time selection goes', () => {
    const state = { selection: range, selectedClips: [], selTrackId: 't2' };
    expect(rightClickPatch(state, hit({ rawBeat: 60, beat: 60 }))).toEqual({
      selection: null,
      selectedClips: [],
      cursor: 60,
      selTrackId: 't2',
    });
    expect(rightClickPatch(state, hit({ trackId: 't9' })).selection).toBeNull();
  });

  it('on a clip that is not selected: only that clip, and the cursor goes to the pointer', () => {
    const state = { selection: null, selectedClips: ['c1', 'c2'], selTrackId: 't1' };
    expect(rightClickPatch(state, hit({ clipId: 'c9' }))).toEqual({
      selection: null,
      selectedClips: ['c9'],
      cursor: 40,
      selTrackId: 't2',
    });
  });

  it('on one of the selected clips: the whole clip selection stays', () => {
    const state = { selection: null, selectedClips: ['c1', 'c9'], selTrackId: 't1' };
    expect(rightClickPatch(state, hit({ clipId: 'c9' }))).toEqual({
      selection: null,
      selectedClips: ['c1', 'c9'],
      cursor: 40,
      selTrackId: 't2',
    });
  });

  it('on an empty lane: nothing stays selected; the cursor and the track are the pointer’s', () => {
    const state = { selection: null, selectedClips: ['c1'], selTrackId: 't1' };
    expect(rightClickPatch(state, hit())).toEqual({
      selection: null,
      selectedClips: [],
      cursor: 40,
      selTrackId: 't2',
    });
  });

  it('below the last track the selected track stays, so a paste still has a track', () => {
    const state = { selection: null, selectedClips: [], selTrackId: 't1' };
    expect(rightClickPatch(state, hit({ trackId: null })).selTrackId).toBe('t1');
  });
});

describe('the items of the right-click menu', () => {
  const nothing = { selection: null, selectedClips: [], clipboard: null, drumClipId: null };

  it('are always the same six in the same order, with their keys', () => {
    expect(menuItems(nothing).map((i) => `${i.label} ${i.keys}`)).toEqual([
      'COPY CTRL+C',
      'CUT CTRL+X',
      'PASTE CTRL+V',
      'DUPLICATE CTRL+D',
      'SPLIT CTRL+E',
      'DELETE DEL',
    ]);
    expect(menuItems(nothing).map((i) => i.action)).toEqual([
      'copy',
      'cut',
      'paste',
      'duplicate',
      'split',
      'delete',
    ]);
  });

  it('are all off with nothing selected and nothing copied', () => {
    expect(menuItems(nothing).filter((i) => i.enabled)).toEqual([]);
  });

  it('with a clip selected everything but PASTE is on', () => {
    const on = menuItems({ ...nothing, selectedClips: ['c1'] })
      .filter((i) => i.enabled)
      .map((i) => i.action);
    expect(on).toEqual(['copy', 'cut', 'duplicate', 'split', 'delete']);
  });

  it('the clip open in the drum grid cannot be cut or deleted; with others chosen those can', () => {
    const open = { ...nothing, drumClipId: 'c1' };
    const off = (ids: string[]) =>
      menuItems({ ...open, selectedClips: ids })
        .filter((i) => i.stays)
        .map((i) => i.action);
    expect(off(['c1'])).toEqual(['cut', 'delete']);
    expect(menuItems({ ...open, selectedClips: ['c1'] }).map((i) => i.enabled)).toEqual([
      true,
      false,
      false,
      true,
      true,
      false,
    ]);
    expect(off(['c1', 'c2'])).toEqual([]);
    expect(off(['c2'])).toEqual([]);
    expect(off([])).toEqual([]);
    expect(menuItems({ ...open, selection: range }).filter((i) => i.stays)).toEqual([]);
  });

  it('a time selection is something to copy; a selection of no length is not', () => {
    expect(menuItems({ ...nothing, selection: range })[0]?.enabled).toBe(true);
    const empty = { start: 32, end: 32, trackIds: ['t2'] };
    expect(menuItems({ ...nothing, selection: empty })[0]?.enabled).toBe(false);
  });

  it('PASTE is on only when something was copied', () => {
    const paste = (clipboard: { row: number; clips: never[] }[] | null) =>
      menuItems({ ...nothing, clipboard }).find((i) => i.action === 'paste')?.enabled;
    expect(paste(null)).toBe(false);
    expect(paste([])).toBe(false);
    expect(paste([{ row: 0, clips: [] }])).toBe(true);
  });
});
