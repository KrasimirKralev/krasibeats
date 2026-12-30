// What the keys and buttons do: each turns the current selection into one core command.
import type { Clip, Song } from '../../core/src/model/types.ts';
import {
  afterNudge,
  afterTaps,
  importAudio,
  markHere,
  nudgeClips,
  tapTempo,
} from './actions-arrange.ts';
import { toggleSongPanel } from './actions-song.ts';
import { ApiError, call } from './api/client.ts';
import { copyText } from './api/clipboard.ts';
import {
  loopArgs,
  pasteTargets,
  playSelectionArgs,
  recordArgs,
  spanTaken,
  takenBy,
  type ClipboardTrack,
} from './api/contract.ts';
import { afterBurst } from './api/key-burst.ts';
import { live, shownBeat } from './api/live.ts';
import { askTake, dropAsk, liveTake } from './api/take.ts';
import {
  answerAsk,
  askChoice,
  askUser,
  endJob,
  notify,
  persistGrid,
  run,
  server,
  setMixerOpen,
  setUi,
  startJob,
  toast,
  toastDone,
  ui,
  type UiState,
} from './api/store.ts';
import type { PartResult, RangeCopyResult } from './api/types.ts';
import {
  beatToX,
  fitRange,
  pageBeats,
  scrolledTo,
  scrollOf,
  songEnd,
  stepBeats,
  xToBeat,
  zoomAt,
  ZOOM_STEP,
  type Scroll,
  type View,
} from './interaction/coords.ts';
import { consolidateAsk, menuPlace, partToast } from './interaction/track-menu.ts';
import { beatsPerBar, counted } from './interaction/format.ts';
import { inSongPanel, inSync, type Action } from './interaction/keyboard.ts';
import { rowOf, songRows } from './interaction/rows.ts';
import { clipRefs, findClip, isRange, pruneSelection, spanOf } from './interaction/selection.ts';
import { coarser, finer, gridStep, snapBeat } from './interaction/snap.ts';

function song(): Song | null {
  return server.get().song;
}

function rolling(): boolean {
  const t = server.get().transport;
  return t.playing || t.recording || t.countIn;
}

export function playStop(): void {
  if (rolling()) {
    void run('transport.stop');
    return;
  }
  const u = ui.get();
  void run(
    'transport.play',
    isRange(u.selection) ? playSelectionArgs(u.selection) : { from: u.cursor },
  );
}

export function play(): void {
  if (!rolling()) playStop();
}

export function record(): void {
  if (rolling() && (server.get().transport.recording || server.get().transport.countIn)) {
    void run('transport.stop');
    return;
  }
  const loop = song()?.session.loop;
  const cursor = ui.get().cursor;
  const args = loop ? recordArgs(cursor, loop) : { from: cursor };
  askTake(args.from, performance.now());
  void run('transport.record', args).then((res) => {
    if (!res) dropAsk();
  });
}

/**
 * F10: the take that runs, or the one just recorded, was no good. The core takes it away and
 * records the same place again; the cursor goes there too, so that Space then plays the new one.
 */
export async function retake(): Promise<void> {
  const last = liveTake.state.from;
  if (last !== null) askTake(last, performance.now());
  const res = await run<{ from: number; thrownAway?: number }>('transport.retake');
  if (!res) return dropAsk();
  const { from, thrownAway: n } = res.result;
  setUi({ cursor: from });
  if (n) notify(`Take ${n} thrown away · CTRL+Z twice after this one brings it back`);
}

export function goHome(): void {
  const on = rolling();
  // Rolling: the view follows again once the line is back at bar 1, not while it is still out
  // of sight (it would chase the old position for a frame).
  setUi((s) => ({ cursor: 0, view: { ...s.view, start: 0 }, follow: on ? s.follow : true }));
  if (on) void run('transport.locate', { beat: 0 }).then(() => setUi({ follow: true }));
}

/**
 * The view moved by hand (the scroll bar, the wheel, PageUp/PageDown). While the song plays or
 * records that lets go of FOLLOW, or the play line would pull the view straight back; stopped,
 * there is nothing to follow and FOLLOW stays as it is.
 */
export function moveView(next: View): void {
  const u = ui.get();
  if (next === u.view || (next.start === u.view.start && next.pxPerBeat === u.view.pxPerBeat))
    return;
  setUi({ view: next, follow: rolling() ? false : u.follow });
}

/** FOLLOW while the song rolls: let go of the play line, or take it again (the view comes to it). */
export function toggleFollow(): void {
  if (rolling()) setUi((s) => ({ follow: !s.follow }));
}

/** What the scroll bar works in, for the song as it is now; null before a song is open. */
export function scrollNow(): { scroll: Scroll; perBar: number; view: View } | null {
  const s = song();
  if (!s) return null;
  const u = ui.get();
  const perBar = beatsPerBar(s.timeSig);
  return { scroll: scrollOf(u.view, u.laneWidth, songEnd(s), perBar), perBar, view: u.view };
}

/** The left edge of the view at `start` beats, kept inside the song and its room. */
export function scrollTo(start: number): void {
  const n = scrollNow();
  if (n) moveView(scrolledTo(n.view, start, n.scroll));
}

/** `dx` px of wheel or swipe, like a drag of the song itself. */
export function scrollByPx(dx: number): void {
  const n = scrollNow();
  if (n) scrollTo(n.view.start + dx / n.view.pxPerBeat);
}

/** A page (PageUp, PageDown, a click on the bar's track) or a step (the arrows) to a side. */
export function scrollPage(dir: -1 | 1): void {
  const n = scrollNow();
  if (n) scrollTo(n.view.start + dir * pageBeats(n.scroll, n.perBar));
}

export function scrollStep(dir: -1 | 1): void {
  const n = scrollNow();
  if (n) scrollTo(n.view.start + dir * stepBeats(n.scroll, n.perBar));
}

/** The far end of the song and its room (End on the scroll bar's thumb). */
export function scrollToEnd(): void {
  const n = scrollNow();
  if (n) scrollTo(n.scroll.max);
}

function selectedClips(u = ui.get()): string[] {
  const s = song();
  if (!s) return [];
  return clipRefs(s, u.selectedClips).map((r) => r.clip.id);
}

export function split(): void {
  const u = ui.get();
  if (isRange(u.selection)) {
    const { trackIds, start, end } = u.selection;
    void run('range.split', { trackIds, start, end });
    return;
  }
  const clipIds = selectedClips();
  if (clipIds.length > 0) void run('clip.split', { at: u.cursor, clipIds });
  else if (u.selTrackId) void run('clip.split', { at: u.cursor, trackIds: [u.selTrackId] });
  else void run('clip.split', { at: u.cursor });
}

/**
 * For a command that chooses what it made: called when the command leaves, it gives the function
 * that does so when the answer is there. That can take a while (a join writes audio, an import reads
 * a file), and whatever the player has chosen since stays chosen: the next Delete is about that.
 */
export function chooseLater(): (made: Partial<UiState>) => void {
  const was = ui.get();
  const { songDir } = server.get();
  return (made) => {
    const now = ui.get();
    const { song: s, songDir: dir } = server.get();
    if (!s || dir !== songDir) return;
    const same =
      now.selection === was.selection &&
      now.cursor === was.cursor &&
      // What the command itself took out of the song, a track or clips, has left the choice too.
      (now.selTrackId === was.selTrackId ||
        (now.selTrackId === null && !s.tracks.some((t) => t.id === was.selTrackId))) &&
      (now.selectedClips === was.selectedClips ||
        now.selectedClips.join() === pruneSelection(s, was.selectedClips).join());
    // An open clip menu is about the clips that are chosen now.
    if (same && !now.ctxMenu) setUi(made);
  };
}

export async function duplicate(): Promise<void> {
  const u = ui.get();
  const choose = chooseLater();
  const clipIds = selectedClips();
  if (clipIds.length > 0) {
    const res = await run<{ created?: string[] }>('clip.duplicate', { clipIds });
    if (res?.result?.created?.length) choose({ selectedClips: res.result.created });
    return;
  }
  if (isRange(u.selection)) {
    const { trackIds, start, end } = u.selection;
    const res = await run('range.duplicate', { trackIds, start, end });
    // The copy lands at the end: select it, so Ctrl+D again keeps stacking copies.
    if (res) choose({ selection: { trackIds, start: end, end: end + (end - start) }, cursor: end });
  }
}

export async function join(): Promise<void> {
  const s = song();
  if (!s) return;
  const refs = clipRefs(s, ui.get().selectedClips).sort((a, b) => a.clip.start - b.clip.start);
  if (refs.length < 2) return;
  const choose = chooseLater();
  const res = await run<{ clipId?: string }>('clip.join', { clipIds: refs.map((r) => r.clip.id) });
  if (res?.result?.clipId) choose({ selectedClips: [res.result.clipId] });
}

/** The clip open under the song stays: opening it chose it, and Delete in there is for a note. */
const openClip = (u: UiState) => u.drumClipId ?? u.bassClipId;
const leaving = (u: UiState) => selectedClips(u).filter((id) => id !== openClip(u));

/** What is chosen goes, or was when `u` was the window's state. */
export function remove(u = ui.get()): void {
  const selected = selectedClips(u);
  const clipIds = leaving(u);
  const s = song();
  const open = clipIds.length < selected.length && s && findClip(s, openClip(u) ?? '');
  if (open) {
    const drums = open.clip.kind === 'drums';
    const why = drums
      ? 'it is open in the drum grid · ESC closes it'
      : 'its notes are open · ESC closes them';
    notify(`${open.clip.name} stays: ${why}`);
  }
  if (clipIds.length > 0) {
    void run('clip.delete', { clipIds });
    if (ui.get().selectedClips === u.selectedClips) setUi({ selectedClips: [] });
  } else if (selected.length === 0 && isRange(u.selection)) {
    const { trackIds, start, end } = u.selection;
    void run('range.delete', { trackIds, start, end });
  }
}

/** Copied clips with starts from 0 and rows from the first copied track. */
function clipboardFromClips(s: Song, clipIds: readonly string[]): ClipboardTrack[] {
  const refs = clipRefs(s, clipIds);
  const span = spanOf(refs);
  if (!span) return [];
  const firstRow = Math.min(...refs.map((r) => r.trackIndex));
  const rows = new Map<number, ClipboardTrack>();
  for (const { clip, track, trackIndex } of refs) {
    const row = trackIndex - firstRow;
    const on = rows.get(row) ?? { row, trackId: track.id, clips: [] };
    on.clips.push({ ...structuredClone(clip), start: clip.start - span.start });
    rows.set(row, on);
  }
  return [...rows.values()].sort((a, b) => a.row - b.row);
}

/**
 * What was copied last is what is pasted, here or in another program. The text says so there, and a
 * link that is in its place at the next Ctrl+V is newer. False: there was nothing to copy, and what
 * was copied before stays, here and there.
 */
function keepCopied(clipboard: ClipboardTrack[]): boolean {
  const n = clipboard.reduce((sum, row) => sum + row.clips.length, 0);
  if (n === 0) return false;
  setUi({ clipboard, clipboardTold: copyText(`${counted(n, 'clip')} copied in KrasiBeats`) });
  return true;
}

export async function copy(clipIds = selectedClips()): Promise<boolean> {
  const s = song();
  const u = ui.get();
  if (!s) return false;
  if (clipIds.length > 0) return keepCopied(clipboardFromClips(s, clipIds));
  if (isRange(u.selection)) {
    const { trackIds, start, end } = u.selection;
    const res = await run<RangeCopyResult>('range.copy', { trackIds, start, end });
    if (!res) return false;
    const order = s.tracks.map((t) => t.id);
    const first = Math.min(...trackIds.map((id) => order.indexOf(id)));
    const rows = res.result.clips.map((g) => ({
      row: order.indexOf(g.trackId) - first,
      trackId: g.trackId,
      clips: g.clips,
    }));
    return keepCopied(rows.filter((r) => r.row >= 0));
  }
  return false;
}

export async function cut(): Promise<void> {
  // The core copies a stretch of time, and that can take a while: by then something else may be
  // chosen, and that stays.
  const u = ui.get();
  const clipIds = leaving(u);
  // A clip that stays is not copied either: the paste would make a second one of it.
  const stays = clipIds.length === 0 && selectedClips(u).length > 0;
  if (stays || (await copy(clipIds))) remove(u);
}

/** The cursor stays, so Space plays what was pasted; the clips are chosen, to go on with them. */
export async function paste(): Promise<void> {
  const s = song();
  const { clipboard, selTrackId, cursor: at } = ui.get();
  const track = s?.tracks.find((t) => t.id === selTrackId) ?? s?.tracks[0];
  if (!s || !clipboard || !track) return;
  const rows = pasteTargets(clipboard, s.tracks, track.id);
  if (!rows) {
    const n = clipboard.filter((r) => r.clips.length > 0).length;
    toast(
      clipboard.some((r) => r.trackId === track.id)
        ? `Nothing pasted: one of the ${n} tracks the copy is from is gone. Copy again`
        : `Nothing pasted: the copy is from ${n} tracks and does not fit from ${track.name} down. ` +
            `Click one of the tracks it is from, or the first of ${n} that fit`,
    );
    return;
  }
  const choose = chooseLater();
  const [only] = rows;
  const res = await (rows.length === 1
    ? run<{ created: string[] }>('clip.paste', { ...only, at })
    : run<{ created: string[] }>('range.paste', { clips: rows, at }));
  if (!res) return;
  // From another track to one in a closed group: that opens, or nobody saw which it is on. What was
  // copied on the group and is back on the same tracks shows on its row.
  const seen = songRows(s);
  const strange = rows.find(
    ({ trackId }) =>
      rowOf(seen, trackId)?.open === false && !clipboard.some((c) => c.trackId === trackId),
  );
  choose({
    selectedClips: res.result.created,
    selection: null,
    ...(strange && { revealTrack: strange.trackId }),
  });
}

/** Ctrl+A: every clip of the song. The window's own text is never what gets selected. */
export function selectAll(): void {
  const s = song();
  if (!s) return;
  setUi({ selectedClips: s.tracks.flatMap((t) => t.clips.map((c) => c.id)), selection: null });
}

/** Ctrl+Z, the ↶ button: one undo, and a notice naming the step it took back. */
export async function undo(): Promise<void> {
  const res = await run<{ label?: string }>('undo');
  if (res) notify(`Undone: ${res.result?.label || 'the last step'} · CTRL+Y redoes it`);
}

/** Ctrl+Y (Ctrl+Shift+Z), the ↷ button: one redo, and a notice naming the step. */
export async function redo(): Promise<void> {
  const res = await run<{ label?: string }>('redo');
  if (res) notify(`Redone: ${res.result?.label || 'the step'} · CTRL+Z undoes it`);
}

/** Zoom keeps the play line (or the cursor) where it is on screen. */
function zoomAnchor(): number {
  const u = ui.get();
  const beat = shownBeat(live.transport, live.tempo, live.loop, performance.now(), u.cursor);
  const x = beatToX(u.view, beat);
  return x >= 0 && x <= u.laneWidth ? x : u.laneWidth / 2;
}

export function zoom(factor: number, anchorX = zoomAnchor()): void {
  setUi((s) => ({ view: zoomAt(s.view, factor, anchorX) }));
}

export function zoomToSelection(): void {
  const s = song();
  const u = ui.get();
  if (!s) return;
  const span = isRange(u.selection) ? u.selection : spanOf(clipRefs(s, u.selectedClips));
  if (span) setUi({ view: fitRange(span.start, span.end, u.laneWidth) });
}

export function zoomToSong(): void {
  const s = song();
  if (s) setUi((u) => ({ view: fitRange(0, songEnd(s), u.laneWidth, 0.01) }));
}

export function setGrid(next: (g: number) => number): void {
  setUi((s) => ({ grid: next(s.grid) }));
  persistGrid();
}

export function toggleSnap(): void {
  setUi((s) => ({ snap: !s.snap }));
  persistGrid();
}

export function loopSelection(): void {
  const s = song();
  const u = ui.get();
  if (!s) return;
  const span = isRange(u.selection) ? u.selection : spanOf(clipRefs(s, u.selectedClips));
  void run('loop.set', loopArgs(span, s.session.loop, u.cursor, s.timeSig));
}

export function moveCursor(dir: -1 | 1): void {
  const s = song();
  if (!s) return;
  setUi((u) => {
    const step = gridStep(u.grid, s.timeSig);
    const cursor = Math.max(0, snapBeat(u.cursor, step, true) + dir * step);
    const x = beatToX(u.view, cursor);
    const view =
      x < 0 || x > u.laneWidth
        ? { ...u.view, start: Math.max(0, xToBeat(u.view, x - u.laneWidth / 2)) }
        : u.view;
    return { cursor, selection: null, view };
  });
}

/** ↑ and ↓: from track to track, and a closed group is one of them (its first track is chosen). */
export function moveTrackSelection(dir: -1 | 1): void {
  const s = song();
  if (!s || s.tracks.length === 0) return;
  const rows = songRows(s).list.filter((row) => !row.open);
  setUi((u) => {
    const i = rows.findIndex((row) => row.trackIds.some((id) => id === u.selTrackId));
    const next = rows[Math.min(rows.length - 1, Math.max(0, i < 0 ? 0 : i + dir))];
    return { selTrackId: next?.trackIds[0] ?? null };
  });
}

/**
 * A right-click on a track (its header, its name in the mixer) or the menu key on its name: the
 * track is chosen first, like a file in a file manager, then its menu opens there. From the mixer
 * (`reveal`) the song also brings the track into view: its lane may be scrolled away.
 */
export function openTrackMenu(
  e: { preventDefault(): void; clientX: number; clientY: number; currentTarget: Element },
  trackId: string,
  reveal = false,
): void {
  e.preventDefault();
  const at = menuPlace(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  setUi({
    selTrackId: trackId,
    ctxMenu: null,
    groupMenu: null,
    trackMenu: { ...at, trackId },
    ...(reveal ? { revealTrack: trackId } : {}),
  });
}

/** + AUDIO, + DRUMS: the same one command; the new track is then chosen and shown in the song. */
export async function addTrack(kind: 'audio' | 'drums'): Promise<void> {
  const choose = chooseLater();
  const res = await run<{ trackId?: string }>('track.add', { kind });
  const trackId = res?.result?.trackId;
  if (trackId) choose({ selTrackId: trackId, revealTrack: trackId });
}

/** DELETE TRACK: one undo step in the core; the toast says how to get the track back. */
export async function removeTrack(track: { id: string; name: string }): Promise<void> {
  const done = await run('track.remove', { trackId: track.id });
  if (done) toastDone(`${track.name} deleted · CTRL+Z brings it back`);
}

/**
 * MAKE DRUMS FROM THIS, MAKE BASS FROM THIS: the core hears the track and writes the part in one
 * undo step (`drums.fromTrack` / `bass.fromTrack`, docs/api.md). That takes seconds,
 * so the track says LISTENING… meanwhile and the same part cannot be started twice; the rest of
 * the window goes on. Then a toast says what was written, in the core's own sentence, the track it
 * landed on comes into view, and a bass shows its notes. A span that already holds clips is a question (REPLACE
 * sends `replace: true`), any other refusal the core's sentence as a problem toast.
 */
export async function makePart(
  kind: 'drums' | 'bass',
  track: { id: string; name: string },
  at: { x: number; y: number },
  how: { replace?: true; newTrack?: true; start?: number; end?: number } = {},
): Promise<void> {
  const job = startJob(track.id, kind);
  if (job === null) return;
  const choose = chooseLater();
  let res: { result: PartResult; rev: number };
  try {
    res = await call<PartResult>(`${kind}.fromTrack`, { sourceTrackId: track.id, ...how });
  } catch (err) {
    endJob(job);
    if (!(err instanceof ApiError)) console.error(`${kind}.fromTrack`, err);
    const message = err instanceof ApiError ? err.message : `The ${kind} could not be made.`;
    const asked = how.replace || how.newTrack;
    const span =
      !asked && err instanceof ApiError && err.status === 400 ? spanTaken(message) : null;
    if (!span) {
      toast(message);
      return;
    }
    const bars = span.first === span.last ? `bar ${span.first}` : `bars ${span.first}–${span.last}`;
    // Whose clips they are: the question is asked on the guitar track, the clips are elsewhere.
    const owner = takenBy(message) ?? partTarget(kind) ?? kind.toUpperCase();
    const answer = await askChoice({
      title: `MAKE ${kind.toUpperCase()} FROM ${track.name}`,
      text:
        `${owner} already has clips in ${bars}. ON A NEW TRACK leaves them as they are. ` +
        'REPLACE cuts them out; CTRL+Z brings them back.',
      other: 'ON A NEW TRACK',
      yes: 'REPLACE',
      no: 'CANCEL',
      ...at,
      about: track.id,
    });
    if (answer === 'other') await makePart(kind, track, at, { ...how, newTrack: true });
    else if (answer) await makePart(kind, track, at, { ...how, replace: true });
    return;
  }
  endJob(job);
  toastDone(partToast(res.result.summary));
  setUi({ revealTrack: res.result.trackId });
  // What the bass plays, to look over and to change, unless the hand went on to something else.
  if (kind === 'bass') choose(bassOpen(res.result.clipId, res.rev));
}

/** The notes of a written bass, in place of the mixer or the drum grid. */
export function bassOpen(clipId: string, rev = -1): Partial<UiState> {
  return {
    bassClipId: clipId,
    drumClipId: null,
    clipWait: rev < 0 ? null : { clipId, rev },
    selectedClips: [clipId],
  };
}

/** The track the core writes a part on when none is named (as the core picks it), by name. */
function partTarget(kind: 'drums' | 'bass'): string | null {
  const tracks = song()?.tracks ?? [];
  const t =
    kind === 'drums'
      ? tracks.find((x) => x.kind === 'drums')
      : tracks.find((x) => x.kind === 'audio' && x.name.trim().toUpperCase() === 'BASS');
  return t?.name ?? null;
}

/**
 * CONSOLIDATE CLIPS: every clip of the track joined into one with `clip.join` (one undo step; it
 * renders new audio, so it can take a while: the track says JOINING…). When a clip has several
 * takes the window first says that only the take that plays is kept, and asks; the track is read
 * again after the answer, since the song may have moved on.
 */
export async function consolidate(trackId: string, at: { x: number; y: number }): Promise<void> {
  const find = () => song()?.tracks.find((t) => t.id === trackId);
  const before = find();
  if (!before || ui.get().jobs.some((j) => j.trackId === trackId && j.action === 'consolidate'))
    return;
  const q = consolidateAsk(before.name, before.clips, song()?.tempo ?? 120);
  if (q && !(await askUser({ ...q, ...at, about: trackId }))) return;
  const track = find();
  if (!track || track.clips.length < 2) return;
  const job = startJob(trackId, 'consolidate');
  if (job === null) return;
  const clips = [...track.clips].sort((a, b) => a.start - b.start);
  // A refusal (a recording missing on disk) is the core's sentence as it words it (`run`).
  const res = await run<{ clipId: string; droppedTakes?: number }>('clip.join', {
    clipIds: clips.map((c) => c.id),
  });
  endJob(job);
  if (!res) return;
  const dropped = res.result.droppedTakes ?? 0;
  const left = dropped === 0 ? '' : ` · ${dropped} ${dropped === 1 ? 'take' : 'takes'} left out`;
  toastDone(
    `${clips.length} clips on ${track.name} consolidated into one${left} · CTRL+Z undoes it`,
  );
}

/**
 * Esc closes the newest thing on top, one per press. The sync panel is not modal: with the focus
 * in an effect panel or the agent opened after it, Esc closes that, not the panel.
 */
export function escape(): void {
  const u = ui.get();
  const at = document.activeElement;
  const inOther =
    (u.fx && at?.closest('.fxed')) ||
    (u.addFx && at?.closest('[aria-label="Add an effect"]')) ||
    (u.agentOpen && at?.closest('.agent'));
  if (u.ctxMenu) setUi({ ctxMenu: null });
  else if (u.trackMenu) setUi({ trackMenu: null });
  else if (u.groupMenu) setUi({ groupMenu: null });
  else if (u.groupPanel) setUi({ groupPanel: null });
  else if (u.ask) answerAsk(false);
  else if (u.songPanel && (inSongPanel(at) || (!inOther && !inSync(at))))
    setUi({ songPanel: null });
  else if (u.syncPanel && u.agentOpen && at?.closest('.agent')) setUi({ agentOpen: false });
  else if (u.syncPanel && !inOther) setUi({ syncPanel: null });
  else if (u.fx) setUi({ fx: null });
  else if (u.addFx) setUi({ addFx: null });
  else if (u.songMenu) setUi({ songMenu: false });
  else if (u.agentOpen) setUi({ agentOpen: false });
  else if (u.drumClipId || u.bassClipId) setUi({ drumClipId: null, bassClipId: null });
  else if (u.drag) setUi({ drag: null });
  else setUi({ selection: null, selectedClips: [] });
}

export function toggleAgent(): void {
  setUi((s) => ({ agentOpen: !s.agentOpen }));
}

/** M, or the MIXER button in the status bar: the mixer goes away and the song gets its room. */
export function toggleMixer(): void {
  setMixerOpen(!ui.get().mixerOpen);
}

/** SOLO ON · CLEAR: one command for every group and every track that is soloed. */
export async function clearSolo(): Promise<void> {
  const s = song();
  if (!s) return;
  for (const { id } of s.groups) {
    if (!s.session.groups[id]?.solo) continue;
    if (!(await run('group.solo', { groupId: id, on: false }))) return;
  }
  for (const t of s.tracks) {
    if (!s.session.tracks[t.id]?.solo) continue;
    if (!(await run('track.solo', { trackId: t.id, on: false }))) return;
  }
}

/** `at`: the moment of the key press, for the one action that is about time. */
export function perform(action: Action, at = performance.now()): void {
  if (afterBurst(action) || afterNudge(action) || afterTaps(action)) return;
  switch (action) {
    case 'playStop':
      return playStop();
    case 'record':
      return record();
    case 'retake':
      return void retake();
    case 'split':
      return split();
    case 'duplicate':
      return void duplicate();
    case 'join':
      return void join();
    case 'delete':
      return remove();
    case 'copy':
      return void copy();
    case 'cut':
      return void cut();
    case 'paste':
      return void paste();
    case 'selectAll':
      return selectAll();
    case 'undo':
      return void undo();
    case 'redo':
      return void redo();
    case 'zoomIn':
      return zoom(ZOOM_STEP);
    case 'zoomOut':
      return zoom(1 / ZOOM_STEP);
    case 'zoomSelection':
      return zoomToSelection();
    case 'zoomSong':
      return zoomToSong();
    case 'gridFiner':
      return setGrid(finer);
    case 'gridCoarser':
      return setGrid(coarser);
    case 'snapToggle':
      return toggleSnap();
    case 'home':
      return goHome();
    case 'loop':
      return loopSelection();
    case 'escape':
      return escape();
    case 'agent':
      return toggleAgent();
    case 'mixer':
      return toggleMixer();
    case 'cursorLeft':
      return moveCursor(-1);
    case 'cursorRight':
      return moveCursor(1);
    case 'nudgeLeft':
      return nudgeClips(-1, false);
    case 'nudgeRight':
      return nudgeClips(1, false);
    case 'nudgeLeftFine':
      return nudgeClips(-1, true);
    case 'nudgeRightFine':
      return nudgeClips(1, true);
    case 'trackUp':
      return moveTrackSelection(-1);
    case 'trackDown':
      return moveTrackSelection(1);
    case 'pageLeft':
      return scrollPage(-1);
    case 'pageRight':
      return scrollPage(1);
    case 'marker':
      return markHere();
    case 'tapTempo':
      return tapTempo(at);
    case 'importAudio':
      return importAudio();
    case 'export':
      return toggleSongPanel('export');
    case 'keys':
      return toggleSongPanel('keys');
  }
}
