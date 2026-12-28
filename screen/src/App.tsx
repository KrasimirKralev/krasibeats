import { useEffect } from 'react';
import type { Song } from '../../core/src/model/types.ts';
import { perform } from './actions.ts';
import { getToken, tokenSource } from './api/client.ts';
import { live } from './api/live.ts';
import {
  STYLES,
  answerAsk,
  readPlace,
  run,
  server,
  setUi,
  ui,
  useStore,
  writePlace,
} from './api/store.ts';
import { AgentPopup, AgentWindow } from './components/AgentPopup.tsx';
import { AskPanel } from './components/AskPanel.tsx';
import { SongPanels } from './components/SongPanels.tsx';
import { SyncPanel } from './components/SyncPanel.tsx';
import { Banners, Toasts } from './components/Banners.tsx';
import { ContextMenu } from './components/ContextMenu.tsx';
import { TrackMenu } from './components/TrackMenu.tsx';
import { BassRoll } from './components/BassRoll.tsx';
import { DrumGrid } from './components/DrumGrid.tsx';
import { AddEffectMenu, EffectEditor } from './components/EffectEditor.tsx';
import { Mixer } from './components/Mixer.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { Timeline } from './components/Timeline.tsx';
import { TopBar } from './components/TopBar.tsx';
import { clampView, fitRange, songEnd } from './interaction/coords.ts';
import { actionFor, isField, keysToFocus, repeats } from './interaction/keyboard.ts';
import { pruneSelection } from './interaction/selection.ts';

/** The style class sits on <body> so pop-ups and the page edge share the palette. */
function useBodyStyle(): void {
  const style = useStore(ui, (s) => s.style);
  useEffect(() => {
    for (const s of STYLES) document.body.classList.toggle(`style-${s}`, s === style);
  }, [style]);
}

/** Open over the song, with the hand on it: every menu, the effect editor, the question. */
const OVER = '.pop.menu, .songmenu, .fxed, .askp';
/** Open beside the song, which goes on: the hand is in the one pressed or focused last. */
const BESIDE = '.agent, .syncp, .songp';

const read = (e: KeyboardEvent, inField: boolean) =>
  actionFor({
    code: e.code,
    ctrl: e.ctrlKey,
    shift: e.shiftKey,
    alt: e.altKey,
    meta: e.metaKey,
    inField,
  });

function useKeyboard(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const chord = e.ctrlKey || e.metaKey || e.altKey;
      const action = read(e, keysToFocus(document.activeElement, e.code, chord));
      if (!action) return;
      // Also stops Space from pressing a focused button: Space is play/stop everywhere.
      e.preventDefault();
      if (e.repeat && !repeats(action)) return;
      perform(action, e.timeStamp);
    };
    const rest = (e: KeyboardEvent) => {
      if (e.code !== 'F9') onKey(e);
    };

    // Where the hand was last. The focus alone does not tell: it falls to the page when a panel's
    // words are clicked, and when the button that was pressed goes grey.
    let hand: Element | null = null;
    const follow = (e: Event) => {
      hand = e.target instanceof Element ? e.target.closest(BESIDE) : null;
    };
    // Before anything that is open sees the key: F9, which no field or menu has a use for, and
    // what takes clips away (Delete, Backspace, Ctrl+X). That is for the clips only when the hand
    // is on the song, else the one chosen behind a menu or panel went. In the clip's own menu
    // it means the clip.
    const first = (e: KeyboardEvent) => {
      if (e.code === 'F9') return onKey(e);
      const action = read(e, isField(document.activeElement));
      if (action !== 'delete' && action !== 'cut') return;
      const over = !ui.get().ctxMenu && document.querySelector(OVER) !== null;
      if (!over && !hand?.isConnected) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    window.addEventListener('focusin', follow);
    window.addEventListener('pointerdown', follow, true);
    window.addEventListener('keydown', first, true);
    window.addEventListener('keydown', rest);
    return () => {
      window.removeEventListener('focusin', follow);
      window.removeEventListener('pointerdown', follow, true);
      window.removeEventListener('keydown', first, true);
      window.removeEventListener('keydown', rest);
    };
  }, []);
}

/**
 * The agent's own window has none of the song's keys but this one: F9 stops a take. The window with
 * the song starts it, at its cursor.
 */
function useStopKey(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'F9') return;
      e.preventDefault();
      const { recording, countIn } = server.get().transport;
      if (!e.repeat && (recording || countIn)) void run('transport.stop');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * A press inside selected text starts a native text drag in Chrome, which cancels the pointer:
 * the clip, track or control under it then gets no release and sends nothing. Nothing in this
 * window is dragged that way, so the drag never starts (text inside a field keeps its own).
 */
function useNoNativeDrag(): void {
  useEffect(() => {
    const onDragStart = (e: DragEvent) => {
      const el = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
      if (!isField(el ?? null)) e.preventDefault();
    };
    document.addEventListener('dragstart', onDragStart);
    return () => document.removeEventListener('dragstart', onDragStart);
  }, []);
}

/** Per song: where the user left off (view, cursor), and the tempo/loop the play line runs on. */
function useSongPlace(song: Song | null): void {
  const songId = song?.id;
  // A copied song folder keeps the song's id: the folder says that another song is open.
  const songDir = useStore(server, (s) => s.songDir);
  useEffect(() => {
    if (!song) return;
    live.tempo = song.tempo;
    live.timeSig = song.timeSig;
    live.countInBars = song.session.countInBars;
    live.loop = song.session.loop;
    const u = ui.get();
    const kept = pruneSelection(song, u.selectedClips);
    if (kept.length !== u.selectedClips.length) setUi({ selectedClips: kept });
    if (u.selTrackId && !song.tracks.some((t) => t.id === u.selTrackId))
      setUi({ selTrackId: null });
  }, [song]);

  useEffect(() => {
    const s = server.get().song;
    if (!songId || !s) return;
    const place = readPlace(songId);
    const width = ui.get().laneWidth;
    // A question about the song that went is no longer there to answer.
    answerAsk(false);
    setUi({
      view: place
        ? clampView({ start: place.start, pxPerBeat: place.pxPerBeat })
        : fitRange(0, songEnd(s), width, 0.01),
      cursor: place?.cursor ?? 0,
      selection: null,
      selectedClips: [],
      drumClipId: null,
      bassClipId: null,
      fx: null,
      addFx: null,
      ctxMenu: null,
      trackMenu: null,
      renameTrack: null,
      renameClip: null,
      revealTrack: null,
      syncPanel: null,
      songPanel: null,
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = ui.get();
    const unsub = ui.subscribe(() => {
      const u = ui.get();
      if (u.view === last.view && u.cursor === last.cursor) return;
      last = u;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => writePlace(songId, { ...u.view, cursor: u.cursor }), 400);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [songId, songDir]);
}

function Connecting() {
  const conn = useStore(server, (s) => s.conn);
  const text = !getToken()
    ? tokenSource() === 'shell'
      ? 'KrasiBeats could not reach its core. Close this window and start KrasiBeats again.'
      : 'Open KrasiBeats from its launcher: this window has no key.'
    : conn === 'lost'
      ? 'The KrasiBeats core is not answering. Retrying…'
      : 'Connecting to the KrasiBeats core…';
  return (
    <div className="connecting">
      <div className="box disp" role="status">
        {text}
      </div>
    </div>
  );
}

export function App() {
  const song = useStore(server, (s) => s.song);
  const drumClipId = useStore(ui, (s) => s.drumClipId);
  const bassClipId = useStore(ui, (s) => s.bassClipId);
  const mixerOpen = useStore(ui, (s) => s.mixerOpen);
  useBodyStyle();
  useKeyboard();
  useNoNativeDrag();
  useSongPlace(song);

  if (!song) {
    return (
      <div className="app">
        <Connecting />
      </div>
    );
  }
  return (
    <div className="app">
      <TopBar song={song} />
      <main className="work">
        <Timeline song={song} />
        {/* A hidden mixer leaves the song the whole height; an open clip still shows its notes. */}
        {(drumClipId || bassClipId || mixerOpen) && (
          <div className="lower" id="lower-panel">
            {drumClipId ? (
              <DrumGrid song={song} />
            ) : bassClipId ? (
              <BassRoll song={song} />
            ) : (
              <Mixer song={song} />
            )}
          </div>
        )}
        <Banners />
      </main>
      <StatusBar />
      <AgentPopup />
      <EffectEditor song={song} />
      <AddEffectMenu />
      <ContextMenu />
      <TrackMenu />
      <SyncPanel />
      <SongPanels song={song} />
      <AskPanel />
      <Toasts />
    </div>
  );
}

export function AgentRoot() {
  useBodyStyle();
  useStopKey();
  return (
    <div className="solo">
      {/* Without a token the panel would look usable while every message fails. */}
      {getToken() ? (
        <>
          <AgentWindow />
          <Toasts />
        </>
      ) : (
        <Connecting />
      )}
    </div>
  );
}
