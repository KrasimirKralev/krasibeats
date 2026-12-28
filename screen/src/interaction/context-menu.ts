// The right-click menu on the lanes: what the click selects first, and which items are on.
import type { Beats } from '../../../core/src/model/types.ts';
import { isRange, type TimeSelection } from './selection.ts';

/** What is under the pointer of a right-click on the lanes. */
export interface RightClickHit {
  /** The track of the row; null below the last track. */
  trackId: string | null;
  /** Where the cursor goes: the pointer's beat, on the grid when snap is on. */
  beat: Beats;
  /** The pointer's exact beat, to tell inside from outside the time selection. */
  rawBeat: Beats;
  clipId: string | null;
}

interface Selected {
  selection: TimeSelection | null;
  selectedClips: readonly string[];
  selTrackId: string | null;
}

export interface RightClickPatch {
  selection?: null;
  selectedClips?: string[];
  cursor?: Beats;
  selTrackId?: string | null;
}

/**
 * A right-click acts on what is already selected when it lands on it, and otherwise selects what
 * is under the pointer first, as in a file manager. The cursor follows the pointer (except inside
 * a time selection), so PASTE and SPLIT happen where the click was.
 */
export function rightClickPatch(state: Selected, hit: RightClickHit): RightClickPatch {
  const sel = state.selection;
  if (
    isRange(sel) &&
    hit.trackId !== null &&
    sel.trackIds.includes(hit.trackId) &&
    hit.rawBeat >= sel.start &&
    hit.rawBeat <= sel.end
  )
    return {};
  const selTrackId = hit.trackId ?? state.selTrackId;
  if (hit.clipId === null)
    return { selection: null, selectedClips: [], cursor: hit.beat, selTrackId };
  const kept = state.selectedClips.includes(hit.clipId);
  return {
    selection: null,
    selectedClips: kept ? [...state.selectedClips] : [hit.clipId],
    cursor: hit.beat,
    selTrackId,
  };
}

export type MenuAction = 'copy' | 'cut' | 'paste' | 'duplicate' | 'split' | 'delete';

export interface MenuItem {
  action: MenuAction;
  label: string;
  keys: string;
  enabled: boolean;
  /** Off because the clip is open under the song (drum grid, bass notes), where it stays. */
  stays: boolean;
}

/**
 * Always the same six items in the same places (the hand learns where COPY and PASTE are); the
 * ones with nothing to act on are shown off instead of leaving.
 */
export function menuItems(state: {
  selection: TimeSelection | null;
  selectedClips: readonly string[];
  clipboard: readonly unknown[] | null;
  openClipId: string | null;
}): MenuItem[] {
  const clips = state.selectedClips;
  const some = clips.length > 0 || isRange(state.selection);
  const copied = state.clipboard !== null && state.clipboard.length > 0;
  const stays = clips.length > 0 && clips.every((id) => id === state.openClipId);
  const goes = some && !stays;
  return [
    { action: 'copy', label: 'COPY', keys: 'CTRL+C', enabled: some, stays: false },
    { action: 'cut', label: 'CUT', keys: 'CTRL+X', enabled: goes, stays },
    { action: 'paste', label: 'PASTE', keys: 'CTRL+V', enabled: copied, stays: false },
    { action: 'duplicate', label: 'DUPLICATE', keys: 'CTRL+D', enabled: some, stays: false },
    { action: 'split', label: 'SPLIT', keys: 'CTRL+E', enabled: some, stays: false },
    { action: 'delete', label: 'DELETE', keys: 'DEL', enabled: goes, stays },
  ];
}
