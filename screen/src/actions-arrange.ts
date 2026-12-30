// What the timeline's own controls do: a clip's name, gain, fades and takes, clips moved by keys,
// the tapped tempo, hits put on the grid, the markers, sound files from outside, a second track
// with the sound of the first.
import type { Grid } from '../../core/src/model/time.ts';
import { isTempo } from '../../core/src/model/limits.ts';
import type { AudioClip, Beats, DrumClip, Marker } from '../../core/src/model/types.ts';
import { chooseLater, moveView, perform } from './actions.ts';
import { live, shownBeat } from './api/live.ts';
import { shell } from './api/shell.ts';
import {
  commitPreview,
  createStore,
  notify,
  run,
  server,
  setUi,
  toast,
  toastDone,
  ui,
  type Preview,
} from './api/store.ts';
import type { ImportedAudio, NormalizeResult } from './api/types.ts';
import { normalizeText } from './interaction/clip-edit.ts';
import { beatToX, viewShowing } from './interaction/coords.ts';
import { landingOf } from './interaction/drag.ts';
import { formatBarBeat } from './interaction/format.ts';
import {
  dropPlace,
  importTexts,
  lostText,
  MAX_FILES,
  onTheWay,
  pathsOf,
  type DropPlace,
} from './interaction/import-drop.ts';
import type { Action } from './interaction/keyboard.ts';
import { markerAt, markerBeat, nextMarkerName } from './interaction/markers.ts';
import { coveredBy, coverText, nudged, nudgeStep, shiftText } from './interaction/nudge.ts';
import { quantizeText, staysAtEnd } from './interaction/quantize.ts';
import { clipRefs, findClip, type ClipRef } from './interaction/selection.ts';
import { clampGrid, GRID_LABELS, gridStep } from './interaction/snap.ts';
import { restMs, tapBpm, tapped, tapText } from './interaction/tap-tempo.ts';
import { menuPlace } from './interaction/track-menu.ts';

function refOf(clipId: string): ClipRef | null {
  const s = server.get().song;
  return s ? findClip(s, clipId) : null;
}

type Sent = Promise<{ rev: number } | null>;

/**
 * One command on one clip. A value may have waited for the hand to rest; when its clip went
 * meanwhile (an undo, the agent) there is nothing left to change and nothing to complain about.
 */
function onClip(clipId: string, name: string, args: object): Sent {
  return refOf(clipId) ? run(name, { clipId, ...args }) : Promise.resolve(null);
}

export const renameClip = (clipId: string, name: string): Sent =>
  onClip(clipId, 'clip.rename', { name });

export const setClipGain = (clipId: string, db: number): Sent =>
  onClip(clipId, 'clip.setGain', { db });

export const setClipFades = (
  clipId: string,
  fades: { fadeIn: number } | { fadeOut: number },
): Sent => onClip(clipId, 'clip.setFades', fades);

/** NORMALIZE: the core measures what each clip plays; the toast says the gain it came to. */
export async function normalizeClips(clipIds: readonly string[]): Promise<void> {
  const res = await run<NormalizeResult>('clip.normalize', { clipIds });
  if (!res) return;
  const nameOf = (id: string) => refOf(id)?.clip.name ?? 'The clip';
  const { clips, note } = res.result;
  const say = clips.length > 0 ? toastDone : toast;
  say(normalizeText(clips, clipIds.length, nameOf, note));
}

/** The take that plays already is chosen: nothing to send. */
export function chooseTake(clip: AudioClip, take: number): void {
  if (take !== clip.activeTake) void run('clip.setTake', { clipId: clip.id, take });
}

/** REMOVE TAKE: the one that plays, which is the one the player has just heard. */
export async function removeTake(clip: AudioClip): Promise<void> {
  const take = clip.activeTake;
  const done = await run('clip.removeTake', { clipId: clip.id, take });
  if (done) toastDone(`${clip.name}: take ${take + 1} removed · CTRL+Z brings it back`);
}

/**
 * The menu key (or Shift+F10) with a clip selected: its menu, on the clip, which comes into view
 * first when it is scrolled away or in a closed group. The cursor stays where it is: no pointer said
 * otherwise. False with no clip selected, and the key then does what it does elsewhere.
 */
export function openClipMenu(): boolean {
  const u = ui.get();
  const ref = refOf(u.selectedClips.at(-1) ?? '');
  if (!ref) return false;
  const { clip, track } = ref;
  moveView(viewShowing(u.view, clip.start, clip.start + clip.length, u.laneWidth));
  setUi({ revealTrack: track.id, trackMenu: null, groupMenu: null });
  // The track list scrolls in the next paint: only then is the clip where the menu goes. A closed
  // group opens first, and that takes until the core has said so.
  const same = sameSong();
  const place = () => {
    const now = ui.get();
    if (!same() || now.ctxMenu || now.selectedClips.at(-1) !== clip.id) return;
    if (now.revealTrack === track.id) return void requestAnimationFrame(place);
    const el = document.querySelector(`.lanes [data-clip-id="${CSS.escape(clip.id)}"]`);
    const lanes = document.getElementById('song-lanes');
    if (!el || !lanes) return;
    const box = el.getBoundingClientRect();
    const room = lanes.getBoundingClientRect();
    const x0 = room.left + beatToX(now.view, refOf(clip.id)?.clip.start ?? clip.start);
    const at = menuPlace(0, 0, {
      left: Math.max(x0, room.left),
      right: Math.min(box.right, room.right),
      top: box.top,
      bottom: box.bottom,
    });
    setUi({ ctxMenu: at });
  };
  requestAnimationFrame(place);
  return true;
}

/** True while the song is the one that is open now: what is said later is not said in another. */
function sameSong(): () => boolean {
  const { songDir } = server.get();
  return () => server.get().songDir === songDir;
}

/**
 * Resolves once the window's song has the change of a command, however late its event is, or once
 * it never will: another song was opened, or the core began anew and counts from 0 again.
 */
export function songAt(rev: number): Promise<void> {
  const { rev: from, songDir } = server.get();
  return new Promise((done) => {
    const there = () => {
      const now = server.get();
      if (now.rev < rev && now.rev >= from && now.songDir === songDir) return;
      off();
      done();
    };
    const off = server.subscribe(there);
    there();
  });
}

/** Presses of Alt+← and Alt+→ that are not sent yet. */
interface Nudge {
  /** The song they were made on: another one never gets them. */
  songDir: string;
  /** What the lanes show: the chosen clips and how far they have gone. */
  move: Extract<Preview, { kind: 'move' }>;
  /** A press by 10 ms was among them: the way is told in milliseconds. */
  fine: boolean;
  /** "LEAD TAKE 1", "2 clips". */
  who: string;
  /** What the notice says about it. */
  said: string;
  timer: ReturnType<typeof setTimeout>;
}
let nudge: Nudge | null = null;
/** Nudges sent that the song does not show yet, and when the last of them is there. */
let nudgesOut = 0;
let nudgesIn: Promise<unknown> = Promise.resolve();

/** The presses are one command once the keys rest this long, as on a fader. */
const REST_MS = 350;

function endNudge(): Nudge | null {
  const ended = nudge;
  if (ended) clearTimeout(ended.timer);
  window.removeEventListener('pointerdown', sendNudge, true);
  nudge = null;
  return ended;
}

function dropNotice(text: string): void {
  setUi((s) => (s.notice?.text === text ? { notice: null } : {}));
}

/** One command for all presses since the last one: one undo step. */
function sendNudge(): void {
  const ended = endNudge();
  const { song } = server.get();
  if (!ended || !song) return;
  const { move, said } = ended;
  // A clip may have gone meanwhile (the agent, another window).
  const clipIds = clipRefs(song, move.clipIds).map((r) => r.clip.id);
  if (move.delta === 0 || clipIds.length === 0) {
    setUi({ nudge: null });
    return;
  }
  const before = ui.get().pending.map((p) => p.preview);
  const args = { clipIds, delta: move.delta };
  const there = commitPreview(move, 'clip.move', args, landingOf(song, before, move)).then((rev) =>
    rev === null ? dropNotice(said) : songAt(rev),
  );
  nudgesOut += 1;
  nudgesIn = Promise.all([nudgesIn, there]).finally(() => {
    nudgesOut -= 1;
  });
}

/**
 * Alt+← and Alt+→: the chosen clips earlier or later by a grid step, with Shift by 10 ms, over
 * what lies there, as a drag does; the words name it. They move at once; the command goes when
 * the keys rest, a mouse button goes down or another key needs the clips (`afterNudge`).
 */
export function nudgeClips(dir: -1 | 1, fine: boolean): void {
  const { song, songDir, transport } = server.get();
  const u = ui.get();
  // Clips held by the mouse are the mouse's.
  if (!song || u.drag) return;
  const refs = clipRefs(song, u.selectedClips);
  const clipIds = refs.map((r) => r.clip.id);
  if (refs.length === 0) {
    notify('Choose a clip first: ALT+← and ALT+→ move it');
    return;
  }
  if (nudge && nudge.move.clipIds.join() !== clipIds.join()) sendNudge();
  const was = endNudge();
  const from = was?.move.delta ?? 0;
  // Where every clip is, with what was dropped or nudged and is not in the song yet.
  const before = ui.get().pending.map((p) => p.preview);
  const all = song.tracks.flatMap((t) => t.clips.map((c) => c.id));
  const still: Preview = { kind: 'move', clipIds: all, delta: 0, toTrackId: null };
  const places = landingOf(song, before, still);
  const spans = places.filter((p) => clipIds.includes(p.clipId));
  const earliest = Math.min(...spans.map((s) => s.start));
  const grid = { step: gridStep(u.grid, song.timeSig), label: GRID_LABELS[clampGrid(u.grid)]! };
  const step = nudgeStep(dir, fine, grid.step, song.tempo);
  const delta = nudged(from, step, earliest);
  const inMs = delta !== 0 && (fine || (was?.fine ?? false));

  const one = refs.length === 1;
  const who = one ? refs[0]!.clip.name : `${refs.length} clips`;
  const nameOf = (id: string) => findClip(song, id)?.clip.name ?? 'another clip';
  const covers = coverText(coveredBy(places, clipIds, delta), nameOf, one);
  const said =
    dir < 0 && delta === from
      ? `${who} cannot go earlier: the song starts here`
      : delta === 0
        ? backText(who, one)
        : [`${who}: ${shiftText(delta, grid, song.tempo, inMs)}`, covers]
            .filter(Boolean)
            .join(' · ');
  const move = { ...still, clipIds, delta };
  nudge = { songDir, move, fine: inMs, who, said, timer: setTimeout(sendNudge, REST_MS) };
  window.addEventListener('pointerdown', sendNudge, true);
  setUi({ nudge: move });
  notify(said);

  // Clips moved by keys are looked at, unless the view is following the play line.
  const rolling = transport.playing || transport.recording || transport.countIn;
  if (rolling && u.follow) return;
  if (one && !was) setUi({ revealTrack: refs[0]!.track.id });
  const views = spans.map((s) =>
    viewShowing(u.view, s.start + delta, s.start + s.length + delta, u.laneWidth),
  );
  if (!views.includes(u.view)) moveView(views[0]!);
}

const backText = (who: string, one: boolean) =>
  `${who}: back in ${one ? 'its place' : 'their places'}`;

/** What a key does that needs the clips where the core has them. */
const ON_CLIPS: ReadonlySet<Action> = new Set([
  'split',
  'duplicate',
  'join',
  'delete',
  'copy',
  'cut',
  'paste',
  'loop',
  'undo',
  'redo',
]);

/**
 * Another key while a nudge is not in the song yet. Esc and Ctrl+Z take back what was not sent,
 * and that is all they do. A key for the clips sends it and works on them once the song has it;
 * every other key, Space above all, goes on at once. True: the key is taken care of.
 */
export function afterNudge(action: Action): boolean {
  if (action.startsWith('nudge')) return false;
  if (nudge && nudge.move.delta !== 0 && (action === 'escape' || action === 'undo')) {
    const { who, move } = nudge;
    endNudge();
    setUi({ nudge: null });
    notify(backText(who, move.clipIds.length === 1));
    return true;
  }
  sendNudge();
  if (nudgesOut === 0 || !ON_CLIPS.has(action)) return false;
  performAfter(nudgesIn, action);
  return true;
}

/** What a key works on. */
const choice = () => {
  const { selectedClips, selection, cursor, selTrackId } = ui.get();
  return { selectedClips, selection, cursor, selTrackId };
};

/**
 * A key that had to wait does its work once the song is ready for it, if it is still that song:
 * on what was chosen when it was pressed. What has been chosen since stays chosen.
 */
function performAfter(ready: Promise<unknown>, action: Action): void {
  const same = sameSong();
  const then = choice();
  void ready.then(() => {
    if (!same()) return;
    const since = Object.entries(choice()).filter(([k, v]) => v !== then[k as keyof typeof then]);
    setUi(then);
    perform(action);
    setUi(Object.fromEntries(since));
  });
}

/** The taps of one go, and the song they are for. */
let tapping: { songDir: string; taps: number[]; timer: ReturnType<typeof setTimeout> } | null =
  null;

/** What the tempo box shows of the taps: each one, and their tempo until the song has it. */
export const tapState = createStore<{ hits: number; bpm: number | null }>({ hits: 0, bpm: null });
const showTapped = (bpm: number | null) => tapState.set((s) => ({ ...s, bpm }));

function endTaps(): number[] {
  if (tapping) clearTimeout(tapping.timer);
  const taps = tapping?.taps ?? [];
  tapping = null;
  return taps;
}

/** The taps go unsent, with what was said of them. True: the box was showing their tempo. */
export function dropTaps(): boolean {
  if (!tapping) return false;
  const { bpm } = tapState.get();
  dropNotice(tapText(endTaps().length, bpm));
  showTapped(null);
  return bpm !== null;
}

/** T or TAP, at the moment `at`. The tempo is set once, when the hand rests: one undo step. */
export function tapTempo(at: number): void {
  const { song, songDir } = server.get();
  if (!song) return;
  const taps = tapped(endTaps(), at);
  const bpm = tapBpm(taps);
  tapping = { songDir, taps, timer: setTimeout(() => void setTapped(), restMs(taps)) };
  tapState.set((s) => ({ hits: s.hits + 1, bpm: bpm !== null && isTempo(bpm) ? bpm : null }));
  notify(tapText(taps.length, bpm));
}

async function setTapped(): Promise<void> {
  const { bpm } = tapState.get();
  const { song } = server.get();
  const said = tapText(endTaps().length, bpm);
  if (bpm === null || !song) return;
  if (bpm === song.tempo) {
    showTapped(null);
    notify(`Tempo ${bpm}: the song has it already`);
    return;
  }
  const same = sameSong();
  const res = await run('song.setTempo', { bpm });
  if (res) await songAt(res.rev);
  // The hand may be tapping again: the box is about those taps then.
  if (!tapping) showTapped(null);
  if (!res || !same()) dropNotice(said);
  else notify(`Tempo ${bpm} · CTRL+Z undoes it`);
}

/**
 * Another key, PLAY or REC before the hand rests. Esc and Ctrl+Z take the tapped tempo back, and
 * that is all they do. What starts the song waits until the song has it: a take is played in the
 * tempo tapped for it, and the core takes no new one while it records. True: taken care of.
 */
export function afterTaps(action: Action): boolean {
  if (!tapping) return false;
  if (action === 'escape' || action === 'undo') {
    const shown = dropTaps();
    if (shown) notify(`Tempo ${server.get().song?.tempo}, as it was`);
    return shown;
  }
  const { playing, recording, countIn } = server.get().transport;
  const taking = recording || countIn;
  const records = action === 'record' || action === 'retake';
  const starts = records ? !taking : action === 'playStop' && !playing && !taking;
  if (!starts || tapState.get().bpm === null) return false;
  performAfter(setTapped(), action);
  return true;
}

/** What waits for the keys to rest ends with the song it was made on. */
server.subscribe(() => {
  const { songDir } = server.get();
  if (nudge && nudge.songDir !== songDir) {
    dropNotice(endNudge()!.said);
    setUi({ nudge: null });
  }
  if (tapping && tapping.songDir !== songDir) dropTaps();
});

/** QUANTIZE: every hit of the clip to the nearest line of the grid, as one step. */
export async function quantize(clip: DrumClip, grid: Grid): Promise<void> {
  const same = sameSong();
  const res = await run<{ moved: number }>('drums.quantize', { clipId: clip.id, grid });
  if (!res) return;
  // How many are left is only known once the song has it.
  await songAt(res.rev);
  if (!same()) return;
  const found = refOf(clip.id)?.clip;
  const now = found?.kind === 'drums' ? found : clip;
  const dropped = clip.notes.length - now.notes.length;
  notify(quantizeText(grid, res.result.moved, dropped, staysAtEnd(now, grid)));
}

/** Says so when a marker stands on this beat already: a second one there would only hide it. */
export function markerIsHere(beat: Beats): boolean {
  const there = markerAt(server.get().song?.markers ?? [], beat);
  if (there) notify(`${there.name} is here already`);
  return there !== null;
}

/** A new marker, with a word on where it went: the play line's flag may stand right over it. */
export async function addMarker(beat: Beats, name: string): Promise<void> {
  const timeSig = server.get().song?.timeSig;
  const res = timeSig && (await run('marker.add', { beat, name }));
  if (!res) return;
  notify(`${name} at ${formatBarBeat(beat, timeSig)}`);
  await songAt(res.rev);
}

/** The markers K has asked for, one after the other. */
let marking: Promise<void> = Promise.resolve();

/**
 * K: a marker at the play line. Its place is taken at the press; its name waits for the marker of
 * the press before, so two quick presses are MARKER 1 and MARKER 2. A press belongs to the song
 * it was made on.
 */
export function markHere(): void {
  const { song, songDir, transport: t } = server.get();
  if (!song) return;
  const u = ui.get();
  const at = shownBeat(live.transport, live.tempo, live.loop, performance.now(), u.cursor);
  const rolling = t.playing || t.recording;
  const beat = markerBeat(at, rolling, gridStep(u.grid, song.timeSig), u.snap);
  marking = marking.then(() => {
    const now = server.get();
    if (!now.song || now.songDir !== songDir || markerIsHere(beat)) return;
    return addMarker(beat, nextMarkerName(now.song.markers));
  });
}

export const moveMarker = (markerId: string, beat: Beats): Sent =>
  run('marker.move', { markerId, beat });

/** The marker may have gone while its name was typed (an undo, the agent). */
export const renameMarker = (markerId: string, name: string): Sent =>
  server.get().song?.markers.some((m) => m.id === markerId)
    ? run('marker.rename', { markerId, name })
    : Promise.resolve(null);

export async function removeMarker(marker: Marker): Promise<void> {
  const done = await run('marker.remove', { markerId: marker.id });
  if (done) toastDone(`${marker.name} removed · CTRL+Z brings it back`);
}

/** A click on a marker: the cursor goes there, and a song that plays goes on from there. */
export function jumpTo(beat: Beats): void {
  const { playing, recording, countIn } = server.get().transport;
  setUi({ cursor: beat, selection: null });
  if (playing && !recording && !countIn) void run('transport.locate', { beat });
}

/** Sound files being read, each shown at its place in the song until its clips are there. */
export interface Arrival extends DropPlace {
  id: number;
  /** The song they are for: another one does not show them. */
  songDir: string;
  text: string;
}
export const arrivals = createStore<readonly Arrival[]>([]);
let arrivalId = 0;

const OWN_WINDOW =
  'Import works in the program’s own window: a browser does not say where a file is';

/**
 * Reading and converting takes seconds, so the place says IMPORTING… and the window goes on. The
 * new clips are then the selected ones, so that the next key (Delete, Ctrl+Z, a nudge) is about
 * them, unless something else has been chosen by then.
 */
async function importFiles(paths: string[], place: DropPlace): Promise<void> {
  const { song, songDir } = server.get();
  if (!song || paths.length === 0) return;
  if (paths.length > MAX_FILES) {
    toast(`${paths.length} files are too many: ${MAX_FILES} at a time`);
    return;
  }
  const { trackId, groupId, at } = place;
  const target = groupId ? null : (song.tracks.find((t) => t.id === trackId) ?? null);
  const id = ++arrivalId;
  arrivals.set((list) => [...list, { ...place, id, songDir, text: onTheWay(paths) }]);
  const same = sameSong();
  const choose = chooseLater();
  const res = await run<ImportedAudio>('audio.import', {
    paths,
    at,
    ...(groupId ? { groupId } : trackId === null ? {} : { trackId }),
  });
  if (res) await songAt(res.rev);
  arrivals.set((list) => list.filter((a) => a.id !== id));
  if (!res || !same()) return;
  const { clips } = res.result;
  const texts = importTexts(res.result, target);
  if (clips.length > 0) toastDone(texts.shift()!);
  for (const text of texts) toast(text);
  choose({
    selection: null,
    selectedClips: clips.map((c) => c.clipId),
    selTrackId: clips[0]?.trackId ?? null,
    revealTrack: clips[0]?.trackId ?? null,
  });
}

/** Files let go over the lanes: `over` is the track or the group there. */
export function importDropped(files: readonly File[], over: string | null, at: Beats): void {
  const pathForFile = shell()?.pathForFile;
  if (!pathForFile) {
    toast(OWN_WINDOW);
    return;
  }
  const { paths, lost } = pathsOf(files, pathForFile);
  if (lost.length > 0) toast(lostText(lost));
  const { song } = server.get();
  if (song) void importFiles(paths, dropPlace(song, over, at, paths.length));
}

/** Ctrl+I: the desktop's file picker, then the chosen track at the cursor. */
export function importAudio(): void {
  const pick = shell()?.pickAudio;
  if (!pick) {
    toast(OWN_WINDOW);
    return;
  }
  pick()
    .then((paths) => {
      const { song } = server.get();
      if (!song || paths.length === 0) return;
      const { selTrackId, cursor, view, laneWidth } = ui.get();
      const place = dropPlace(song, selTrackId, cursor, paths.length);
      // Its place says that it is being read, so that comes into view.
      moveView(viewShowing(view, cursor, cursor, laneWidth));
      if (place.trackId) setUi({ revealTrack: place.trackId });
      else notify(onTheWay(paths));
      return importFiles(paths, place);
    })
    .catch((err: unknown) => {
      console.error('import: the file picker failed', err);
      toast('The file picker did not open. Drop the files on the song instead');
    });
}

/** The copy is then the chosen track and in view, as one from + AUDIO is. */
export async function duplicateTrack(trackId: string): Promise<void> {
  const choose = chooseLater();
  const res = await run<{ trackId: string }>('track.duplicate', { trackId });
  if (res) choose({ selTrackId: res.result.trackId, revealTrack: res.result.trackId });
}

/**
 * DOUBLE TRACK also changes what was there: the first track moves to one side and is no longer
 * armed. With the mixer hidden nothing shows that, so a word says it. The new track has the input
 * of the first; without one it records nothing, armed or not.
 */
export async function doubleTrack(track: { id: string; name: string }): Promise<void> {
  const same = sameSong();
  const choose = chooseLater();
  const res = await run<{ trackId: string }>('track.double', { trackId: track.id });
  if (!res) return;
  const { trackId } = res.result;
  choose({ selTrackId: trackId, revealTrack: trackId });
  await songAt(res.rev);
  if (!same()) return;
  const { song } = server.get();
  const made = song?.tracks.find((t) => t.id === trackId)?.name;
  if (!made) return;
  const ready = song?.session.tracks[trackId]?.input !== 'none';
  notify(
    `${made} ${ready ? 'is armed' : 'needs an input'} for your second take · ` +
      `${track.name} and ${made} are panned apart`,
  );
}
