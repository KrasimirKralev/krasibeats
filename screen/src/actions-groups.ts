// What the window does with groups of tracks, and where a track or a group goes in the list.
import type { TrackColor } from '../../core/src/model/types.ts';
import { tracksOf } from '../../core/src/model/groups.ts';
import { chooseLater } from './actions.ts';
import { songAt } from './actions-arrange.ts';
import {
  askUser,
  endJob,
  run,
  server,
  setUi,
  startJob,
  toast,
  toastDone,
  ui,
} from './api/store.ts';
import { membersOf } from './interaction/groups.ts';
import { oneTrackOf } from './interaction/one-track.ts';
import { isGroup, stepOf, type Place } from './interaction/rows.ts';
import { menuPlace } from './interaction/track-menu.ts';

const song = () => server.get().song;

/** A track or a group was put down somewhere. */
export function moveRow(id: string, place: Place | null): void {
  const s = song();
  if (!s || !place || place.here) return;
  const { toIndex, groupId } = place;
  if (isGroup(s, id)) void run('group.move', { groupId: id, toIndex });
  // Without groups in the song there is none to be in.
  else void run('track.move', { trackId: id, toIndex, ...(s.groups.length > 0 && { groupId }) });
}

/** MOVE UP, MOVE DOWN, Alt+↑ and Alt+↓: the same places, one after the other. */
export function stepRow(id: string, dir: -1 | 1): void {
  const s = song();
  if (s) moveRow(id, stepOf(s, id, dir));
}

export const openGroup = (groupId: string, on: boolean) => run('group.open', { groupId, on });

/** Asked to open for a track in them, and not answered yet. */
const opening = new Set<string>();

/** A track that is to be seen is in a closed group: it opens. Refused, its own row is shown. */
export function openFor(groupId: string, trackId: string): void {
  if (opening.has(groupId)) return;
  opening.add(groupId);
  void openGroup(groupId, true).then((res) => {
    opening.delete(groupId);
    if (!res && ui.get().revealTrack === trackId) setUi({ revealTrack: groupId });
  });
}

/** As a right-click on a track: its first track is chosen, and the menu opens there. */
export function openGroupMenu(
  e: { preventDefault(): void; clientX: number; clientY: number; currentTarget: Element },
  groupId: string,
  reveal = false,
): void {
  const s = song();
  const first = s && tracksOf(s, groupId)[0];
  if (!first) return;
  e.preventDefault();
  setUi({
    selTrackId: first.id,
    ctxMenu: null,
    trackMenu: null,
    groupMenu: {
      ...menuPlace(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()),
      groupId,
    },
    ...(reveal ? { revealTrack: groupId } : {}),
  });
}

export async function createGroup(trackIds: string[], name: string): Promise<void> {
  const choose = chooseLater();
  const res = await run<{ groupId: string }>('group.create', {
    trackIds,
    ...(name ? { name } : {}),
  });
  if (res) choose({ revealTrack: res.result.groupId });
}

export const setGroupTracks = (groupId: string, trackIds: string[]) =>
  run('group.set', { groupId, trackIds });

export const setGroupColor = (groupId: string, color: TrackColor) =>
  run('group.set', { groupId, color });

/** TAKE OUT OF …: the track goes under its group. */
export function takeOut(trackId: string): void {
  const s = song();
  const groupId = s?.tracks.find((t) => t.id === trackId)?.groupId;
  if (!s || groupId === undefined) return;
  // Counted without the track itself.
  const toIndex = s.tracks.findLastIndex((t) => t.groupId === groupId);
  void run('track.move', { trackId, toIndex, groupId: null });
}

export async function ungroup(group: { id: string; name: string }): Promise<void> {
  const done = await run('group.remove', { groupId: group.id });
  if (done) toastDone(`${group.name} is no group any more · CTRL+Z brings it back`);
}

/** What MAKE ONE TRACK would do with the group as it is now; null when it is gone. */
function oneTrackNow(groupId: string) {
  const s = song();
  const group = s?.groups.find((g) => g.id === groupId);
  return s && group ? { name: group.name, step: oneTrackOf(s, group) } : null;
}

/**
 * MAKE ONE TRACK: the tracks of the group become one that sounds as they do together, in one undo
 * step. The window asks first, and looks at the group again after the answer, since the song may
 * have moved on: what would be another question by then is asked anew. A recording takes some
 * seconds, in which the tracks say JOINING….
 */
export async function makeOneTrack(groupId: string, at: { x: number; y: number }): Promise<void> {
  const asked = oneTrackNow(groupId)?.step;
  if (!asked || 'why' in asked) return;
  if (!(await askUser({ ...asked.ask, ...at, about: groupId }))) return;
  const now = oneTrackNow(groupId);
  if (!now) return;
  if ('why' in now.step) return toast(now.step.why);
  const { trackIds, ask } = now.step;
  if (ask.text !== asked.ask.text || trackIds.join() !== asked.trackIds.join())
    return makeOneTrack(groupId, at);
  const choose = chooseLater();
  const jobs = trackIds.flatMap((id) => startJob(id, 'oneTrack') ?? []);
  const res = await run<{ trackId: string }>('track.consolidate', { trackIds });
  // The song may come after the answer, and until then the tracks are still there to be made one.
  if (res) await songAt(res.rev);
  jobs.forEach(endJob);
  if (!res) return;
  const { trackId } = res.result;
  choose({ selTrackId: trackId, revealTrack: trackId });
  toastDone(`${membersOf(trackIds.length)} of ${now.name} are one now · CTRL+Z undoes it`);
}
