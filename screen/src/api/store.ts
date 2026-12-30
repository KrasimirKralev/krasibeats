// Two small external stores read with useSyncExternalStore: what the core says (server) and what
// only this window knows (ui: view, cursor, selection, open panels, drag previews).
import { useSyncExternalStore } from 'react';
import type { DevicesReply } from '../../../core/src/audio/device-service.ts';
import type { Beats } from '../../../core/src/model/types.ts';
import { NO_CLIP, type ClipPeaks } from '../interaction/clip-light.ts';
import type { View } from '../interaction/coords.ts';
import { dropsLeft, type Landing, type Preview } from '../interaction/drag.ts';
import type { DrumRes } from '../interaction/drum-grid.ts';
import type { ExportFormat } from '../interaction/export-panel.ts';
import { NO_RECORDS, type Records } from '../interaction/record-job.ts';
import type { MusicAction, TrackJob } from '../interaction/track-menu.ts';
import type { TimeSelection } from '../interaction/selection.ts';
import { DEFAULT_GRID, clampGrid } from '../interaction/snap.ts';
import { ApiError, call } from './client.ts';
import type { ClipboardTrack } from './contract.ts';
import { initialServerState, reduce, type ServerMsg, type ServerState } from './reduce.ts';

export interface Store<T> {
  get(): T;
  set(next: T | ((s: T) => T)): void;
  subscribe(fn: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      const value = typeof next === 'function' ? (next as (s: T) => T)(state) : next;
      if (Object.is(value, state)) return;
      state = value;
      for (const fn of subs) fn();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

/** The selector must return something already in the state (or a primitive), never a new object. */
export function useStore<T, U>(store: Store<T>, selector: (s: T) => U): U {
  return useSyncExternalStore(store.subscribe, () => selector(store.get()));
}

export const server = createStore<ServerState>(initialServerState);

export function dispatch(msg: ServerMsg): void {
  server.set((s) => reduce(s, msg));
}

// Paper (black and white) was taken out; a window that still has it saved opens in Cream
// (readStyle).
export type StyleName = 'cream' | 'night';
export const STYLES: readonly StyleName[] = ['cream', 'night'];

export interface Toast {
  id: number;
  text: string;
  /** It says what was done; without this, what went wrong. */
  done?: true;
  /** A button on the toast (SHOW IN FOLDER on a finished export). */
  action?: { label: string; run: () => void };
}

/** The export at work or the last one; kept here so it outlives the menu or panel it began in. */
export interface ExportJob {
  status: 'busy' | 'done' | 'failed';
  format: ExportFormat;
  /** What goes out ("the whole song", "the loop (bars 31–32)"). */
  what: string;
  /** The absolute path once it is saved: the file, or the folder of the stems. */
  file: string;
  /** The stems, one path each. */
  files?: string[];
  /** The written file as the core measured it (docs/api.md). */
  lufs?: number;
  peakDb?: number;
}

/** The panels of the song menu: one at a time, where the menu was (AUDIO: over its own button). */
export type SongPanelName = 'export' | 'versions' | 'keys' | 'audio' | 'record';

export type { Preview };

/**
 * A question the window asks before a step that drops something (the takes a CONSOLIDATE leaves
 * out): a small panel in the window's own look, never a system dialog. `answer` runs once.
 */
export interface Ask {
  id: number;
  title: string;
  text: string;
  yes: string;
  no: string;
  /** Where it was asked for (window coordinates); the panel is kept inside the window. */
  x: number;
  y: number;
  /** The track or group it is about: the question goes with it, and the focus goes back to it. */
  about: string;
  /** A third answer, first in the row (ON A NEW TRACK): `answer('other')`. */
  other?: string;
  answer: (yes: boolean | 'other') => void;
}

/**
 * A dropped drag, shown until the song shows it (see `dropDone`) or the core refuses it. While its
 * command is on the way it is never given up: a slow core has not said no. Once the core has
 * answered, the song event is only late, and it gets PENDING_MS more.
 */
export interface Pending {
  preview: Preview;
  /** Where the drop leaves its clips. */
  landing: Landing[];
  /** The song's rev when it was dropped. */
  fromRev: number;
  /** The rev in the command's reply (until then, never). */
  untilRev: number;
  /** When it goes at the latest, the song event or not (until the reply, never). */
  expires: number;
}

export interface UiState {
  view: View;
  laneWidth: number;
  /**
   * While the song plays or records the view runs after the play line, page by page. Scrolling
   * by hand lets go of it (so the line cannot pull the view back); FOLLOW, the next run and
   * "go to bar 1" take it again.
   */
  follow: boolean;
  cursor: Beats;
  selTrackId: string | null;
  selection: TimeSelection | null;
  selectedClips: string[];
  /** The clips picked one by one, with Shift or Ctrl (`dragGroup`); null after any other choice. */
  picked: string[] | null;
  grid: number;
  snap: boolean;
  style: StyleName;
  agentOpen: boolean;
  agentPos: { x: number; y: number } | null;
  /** The mixer under the song; hidden, the song takes its height. */
  mixerOpen: boolean;
  /** The CLIP lights on IN 1 / IN 2: the peak that lit each, until it is clicked. */
  inputClip: ClipPeaks;
  /** Under the song, one at a time: a drum clip in its grid, or the notes of a written bass. */
  drumClipId: string | null;
  bassClipId: string | null;
  /** That clip was only just made by the core: the song shows it from this rev on. */
  clipWait: { clipId: string; rev: number } | null;
  drumRes: DrumRes;
  fx: { target: string; effectId: string; x: number; y: number } | null;
  /** `index`: where in the chain the new effect goes (the end when absent). */
  addFx: { target: string; x: number; y: number; index?: number } | null;
  songMenu: boolean;
  songPanel: SongPanelName | null;
  /** The sound engine starts again with another device: it is away on purpose. */
  audioChanging: boolean;
  /** The menu over the output in the status bar: its lower left corner and what there is. */
  outputMenu: { at: { x: number; y: number }; devices: DevicesReply } | null;
  /** The output that was chosen there last, until the sound comes from it. */
  outputGoing: string | null;
  exportJob: ExportJob | null;
  /** DRUMS FROM A LINK: what stands in its field, the track it was asked for on, and its records. */
  recordText: string;
  recordTrack: string | null;
  /** Counts how often it was asked for: each time the panel takes the focus. */
  recordAsked: number;
  records: Records;
  /** The lanes' right-click menu and where it was asked for (window coordinates). */
  ctxMenu: { x: number; y: number } | null;
  /** A track's right-click menu (header or mixer name); one of these menus is open at a time. */
  trackMenu: { x: number; y: number; trackId: string } | null;
  /** The same of a group. */
  groupMenu: { x: number; y: number; groupId: string } | null;
  /** GROUP TRACKS…, asked for on a track; TRACKS…: which ones are in that group. */
  groupPanel: { x: number; y: number; trackId: string; groupId?: string } | null;
  /** The track or group whose name the header should open for typing (RENAME in its menu). */
  renameTrack: string | null;
  /** The clip whose name should open for typing (RENAME in its menu). */
  renameClip: string | null;
  /** The window's own question, open over everything until it is answered. */
  ask: Ask | null;
  /** Long commands at work on a track (drums, bass, consolidate), oldest first. */
  jobs: TrackJob[];
  /** CHECK SYNC… on a track: the sync panel, where its menu was asked for. */
  syncPanel: { trackId: string; x: number; y: number } | null;
  /** A track or group chosen outside the song (the mixer, + AUDIO): the song brings it into view. */
  revealTrack: string | null;
  drag: Preview | null;
  /** The chosen clips moved by keys (Alt+←, Alt+→), until the keys rest and it is sent. */
  nudge: Preview | null;
  /** Dropped drags still waiting for their song event, oldest first. */
  pending: Pending[];
  hint: string | null;
  toasts: Toast[];
  /** The start notice closed with OK (the core repeats it in every `hello`). */
  closedNotice: string | null;
  /** A short word on what just happened (UNDONE: …): one at a time, the newest replaces it. */
  notice: Toast | null;
  clipboard: ClipboardTrack[] | null;
  /** The system's clipboard says so too: a link that is found there was copied after these clips. */
  clipboardTold: boolean;
}

function readStyle(): StyleName {
  try {
    const v = localStorage.getItem('kb.style');
    return STYLES.includes(v as StyleName) ? (v as StyleName) : 'cream';
  } catch {
    return 'cream';
  }
}

function readGrid(): { grid: number; snap: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem('kb.grid') ?? 'null') as {
      grid?: number;
      snap?: boolean;
    } | null;
    return { grid: clampGrid(v?.grid ?? DEFAULT_GRID), snap: v?.snap ?? true };
  } catch {
    return { grid: DEFAULT_GRID, snap: true };
  }
}

function readMixerOpen(): boolean {
  try {
    return localStorage.getItem('kb.mixer') !== 'hidden';
  } catch {
    return true;
  }
}

export const ui = createStore<UiState>({
  view: { start: 0, pxPerBeat: 12 },
  laneWidth: 1000,
  follow: true,
  cursor: 0,
  selTrackId: null,
  selection: null,
  selectedClips: [],
  picked: null,
  ...readGrid(),
  style: readStyle(),
  agentOpen: false,
  agentPos: null,
  mixerOpen: readMixerOpen(),
  inputClip: NO_CLIP,
  drumClipId: null,
  bassClipId: null,
  clipWait: null,
  drumRes: '1/16',
  fx: null,
  addFx: null,
  songMenu: false,
  songPanel: null,
  audioChanging: false,
  outputMenu: null,
  outputGoing: null,
  exportJob: null,
  recordText: '',
  recordTrack: null,
  recordAsked: 0,
  records: NO_RECORDS,
  ctxMenu: null,
  trackMenu: null,
  groupMenu: null,
  groupPanel: null,
  renameTrack: null,
  renameClip: null,
  ask: null,
  jobs: [],
  syncPanel: null,
  revealTrack: null,
  drag: null,
  nudge: null,
  pending: [],
  hint: null,
  toasts: [],
  closedNotice: null,
  notice: null,
  clipboard: null,
  clipboardTold: false,
});

export function setUi(patch: Partial<UiState> | ((s: UiState) => Partial<UiState>)): void {
  ui.set((s) => {
    const next = typeof patch === 'function' ? patch(s) : patch;
    // Who chooses clips one by one says so; every other choice ends it.
    return { ...s, ...(next.selectedClips ? { picked: null } : {}), ...next };
  });
}

export function setStyle(style: StyleName): void {
  setUi({ style });
  try {
    localStorage.setItem('kb.style', style);
  } catch (err) {
    console.warn('style not persisted', err);
  }
}

export function setMixerOpen(open: boolean): void {
  setUi({ mixerOpen: open });
  try {
    if (open) localStorage.removeItem('kb.mixer');
    else localStorage.setItem('kb.mixer', 'hidden');
  } catch (err) {
    console.warn('mixer state not persisted', err);
  }
}

export function persistGrid(): void {
  const { grid, snap } = ui.get();
  try {
    localStorage.setItem('kb.grid', JSON.stringify({ grid, snap }));
  } catch (err) {
    console.warn('grid not persisted', err);
  }
}

/** Where the user was in a song (view and cursor), so reopening shows the same place. */
export interface SavedPlace {
  start: Beats;
  pxPerBeat: number;
  cursor: Beats;
}

export function readPlace(songId: string): SavedPlace | null {
  try {
    const v = JSON.parse(localStorage.getItem(`kb.view.${songId}`) ?? 'null') as SavedPlace | null;
    if (!v || !Number.isFinite(v.start) || !Number.isFinite(v.pxPerBeat)) return null;
    return {
      start: v.start,
      pxPerBeat: v.pxPerBeat,
      cursor: Number.isFinite(v.cursor) ? v.cursor : 0,
    };
  } catch {
    return null;
  }
}

export function writePlace(songId: string, place: SavedPlace): void {
  try {
    localStorage.setItem(`kb.view.${songId}`, JSON.stringify(place));
  } catch (err) {
    console.warn('view not persisted', err);
  }
}

let toastId = 0;

/** A short message at the foot of the window; one with a button stays long enough to reach it. */
function showToast(message: Omit<Toast, 'id'>): void {
  const id = ++toastId;
  setUi((s) => ({ toasts: [...s.toasts.slice(-2), { ...message, id }] }));
  const ms = message.action ? 10_000 : 5000;
  setTimeout(() => setUi((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

/** What went wrong, or needs a look: a red edge. */
export const toast = (text: string): void => showToast({ text });

/** What was done: a green edge, so that red keeps its meaning. */
export const toastDone = (text: string, action?: Toast['action']): void =>
  showToast({ text, done: true, ...(action ? { action } : {}) });

let jobId = 0;

/**
 * A long command starts on a track: the header says so and the same one cannot start again
 * until `endJob`. Null when that very command is already at work there.
 */
export function startJob(trackId: string, action: TrackJob['action']): number | null {
  if (ui.get().jobs.some((j) => j.trackId === trackId && j.action === action)) return null;
  const id = ++jobId;
  setUi((s) => ({ jobs: [...s.jobs, { id, trackId, action }] }));
  return id;
}

export function endJob(id: number): void {
  setUi((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
}

let askId = 0;

/** Opens the window's question and resolves with the answer (false on Esc, ✕ or a newer one). */
export function askUser(q: Omit<Ask, 'id' | 'answer' | 'other'>): Promise<boolean> {
  return askChoice(q).then((a) => a === true);
}

/** `askUser` with a third answer (`q.other`): resolves true, 'other' or false. */
export function askChoice(q: Omit<Ask, 'id' | 'answer'>): Promise<boolean | 'other'> {
  answerAsk(false);
  const id = ++askId;
  return new Promise((resolve) => {
    setUi({
      ask: {
        ...q,
        id,
        answer: (yes) => {
          if (ui.get().ask?.id === id) setUi({ ask: null });
          resolve(yes);
        },
      },
    });
  });
}

/** Answers the open question, if any (Esc, a song that went away). */
export function answerAsk(yes: boolean): void {
  ui.get().ask?.answer(yes);
}

const NOTICE_MS = 3000;

/** What a key did, said in passing: it replaces the one before and goes after NOTICE_MS. */
export function notify(text: string): void {
  const id = ++toastId;
  setUi({ notice: { id, text } });
  setTimeout(() => setUi((s) => (s.notice?.id === id ? { notice: null } : {})), NOTICE_MS);
}

/** Runs a command; a refusal shows as a toast with the core's reason. */
export async function run<T = unknown>(
  name: string,
  args: object = {},
): Promise<{ result: T; rev: number } | null> {
  try {
    return await call<T>(name, args);
  } catch (err) {
    toast(err instanceof ApiError ? err.message : `${name} failed.`);
    if (!(err instanceof ApiError)) console.error(name, err);
    return null;
  }
}

/** How long an answered drop waits for its song event before the song's own place comes back. */
const PENDING_MS = 10_000;

/**
 * Sends the one command for a finished drag (or a go of nudges) and keeps showing the dropped
 * position until the song event with that change arrives, so the clip never jumps back for a
 * frame. Resolves with the reply's rev, or null when the core refused it.
 */
export async function commitPreview(
  preview: Preview,
  name: string,
  args: object,
  landing: Landing[] = [],
): Promise<number | null> {
  const entry: Pending = {
    preview,
    landing,
    fromRev: server.get().rev,
    untilRev: Number.POSITIVE_INFINITY,
    expires: Number.POSITIVE_INFINITY,
  };
  // Earlier drops stay listed: a drag started before their song event arrives builds on them.
  setUi((s) => ({
    drag: s.drag === preview ? null : s.drag,
    nudge: s.nudge === preview ? null : s.nudge,
    pending: [...s.pending, entry],
  }));
  const res = await run<{ note?: string } | null>(name, args);
  // Done, but not as far as the hand went: the core says why in a plain sentence.
  if (res?.result?.note) notify(res.result.note);
  const rev = res?.rev ?? null;
  if (!ui.get().pending.includes(entry)) return rev;
  if (!res || server.get().rev >= res.rev) {
    setUi((s) => ({ pending: s.pending.filter((p) => p !== entry) }));
    return rev;
  }
  const answered = { untilRev: res.rev, expires: Date.now() + PENDING_MS };
  setUi((s) => ({ pending: s.pending.map((p) => (p === entry ? { ...p, ...answered } : p)) }));
  return rev;
}

function dropPending(keep: (p: Pending) => boolean): void {
  const { pending } = ui.get();
  if (pending.length > 0 && !pending.every(keep)) setUi({ pending: pending.filter(keep) });
}

server.subscribe(() => {
  const { pending } = ui.get();
  if (pending.length === 0) return;
  const { rev, song } = server.get();
  const left = dropsLeft(pending, song, rev);
  if (left.length !== pending.length) setUi({ pending: left });
});

setInterval(() => {
  const now = Date.now();
  dropPending((p) => now <= p.expires);
}, 500);
