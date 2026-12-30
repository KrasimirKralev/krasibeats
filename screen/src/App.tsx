import { useEffect, useRef } from 'react';
import { linkIn } from '../../core/src/import/video-in.ts';
import type { Song } from '../../core/src/model/types.ts';
import { perform } from './actions.ts';
import { takeLink } from './actions-record.ts';
import { getToken, tokenSource } from './api/client.ts';
import { live } from './api/live.ts';
import {
  STYLES,
  answerAsk,
  readPlace,
  run,
  server,
  setUi,
  toast,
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
import { GroupMenu } from './components/GroupMenu.tsx';
import { GroupPanel } from './components/GroupPanel.tsx';
import { TrackMenu } from './components/TrackMenu.tsx';
import { BassRoll } from './components/BassRoll.tsx';
import { DrumGrid } from './components/DrumGrid.tsx';
import { AddEffectMenu, EffectEditor } from './components/EffectEditor.tsx';
import { Mixer } from './components/Mixer.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { Timeline } from './components/Timeline.tsx';
import { TopBar } from './components/TopBar.tsx';
import { clampView, fitRange, songEnd } from './interaction/coords.ts';
import { actionFor, isField, isTakeKey, keysToFocus, repeats } from './interaction/keyboard.ts';
import { inAnotherSong } from './interaction/record-job.ts';
import { NOT_A_LINK } from './interaction/record-panel.ts';
import { chosenAfter } from './interaction/selection.ts';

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
      // What was copied last only comes with the browser's own paste, which this key brings on.
      if (action === 'paste' && !e.repeat) return expectPaste();
      // Also stops Space from pressing a focused button: Space is play/stop everywhere.
      e.preventDefault();
      if (e.repeat && !repeats(action)) return;
      perform(action, e.timeStamp);
    };
    const rest = (e: KeyboardEvent) => {
      if (!isTakeKey(e.code)) onKey(e);
    };

    // The key goes by its place on the keyboard, the browser's paste by its letter: where these are
    // two keys no paste comes, and the clips do not wait for one.
    let pasteKey: ReturnType<typeof setTimeout> | null = null;
    const pasteWithout = () => {
      if (pasteKey) clearTimeout(pasteKey);
      pasteKey = null;
      if (!inRecordPanel()) perform('paste');
    };
    const expectPaste = () => {
      // The one before still waits: two quick ones are two.
      if (pasteKey) pasteWithout();
      pasteKey = setTimeout(pasteWithout, 100);
    };
    const inRecordPanel = () => hand?.isConnected === true && hand.classList.contains('recordp');
    /**
     * What was copied last is pasted: a link to a video opens DRUMS FROM A LINK, clips go on the
     * song. In that panel it is always a link that is meant.
     */
    const paste = (e: ClipboardEvent) => {
      const byKey = pasteKey !== null;
      if (pasteKey) clearTimeout(pasteKey);
      pasteKey = null;
      const inField = isField(document.activeElement);
      if (inField && !document.activeElement?.closest('.recordp')) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const { clipboard, clipboardTold } = ui.get();
      const linkWins = inField || inRecordPanel() || !clipboard || clipboardTold;
      if (linkWins && linkIn(text)) {
        e.preventDefault();
        takeLink(text);
      } else if (byKey && !inField && !inRecordPanel()) perform('paste');
    };

    // Where the hand was last. The focus alone does not tell: it falls to the page when a panel's
    // words are clicked, and when the button that was pressed goes grey.
    let hand: Element | null = null;
    const follow = (e: Event) => {
      hand = e.target instanceof Element ? e.target.closest(BESIDE) : null;
    };
    // Before anything that is open sees the key: F9 and F10, which no field or menu has a use for,
    // and what takes clips away (Delete, Backspace, Ctrl+X). That is for the clips only when the
    // hand is on the song, else the one chosen behind a menu or panel went. In the clip's own menu
    // it means the clip.
    const first = (e: KeyboardEvent) => {
      if (isTakeKey(e.code)) return onKey(e);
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
    window.addEventListener('paste', paste);
    return () => {
      if (pasteKey) clearTimeout(pasteKey);
      window.removeEventListener('paste', paste);
      window.removeEventListener('focusin', follow);
      window.removeEventListener('pointerdown', follow, true);
      window.removeEventListener('keydown', first, true);
      window.removeEventListener('keydown', rest);
    };
  }, []);
}

/**
 * A link to a video that is dragged here from the browser opens DRUMS FROM A LINK. One that nobody
 * took would open in place of the program; a field takes it as text, but for the panel's own.
 */
function useDroppedLinks(): void {
  useEffect(() => {
    const isLink = (e: DragEvent) => {
      const types = e.dataTransfer?.types ?? [];
      if (!types.includes('text/uri-list') || types.includes('Files')) return false;
      const on = e.target instanceof Element ? e.target : null;
      return !isField(on) || on!.closest('.recordp') !== null;
    };
    const over = (e: DragEvent) => {
      if (!isLink(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    };
    const drop = (e: DragEvent) => {
      if (!isLink(e)) return;
      e.preventDefault();
      if (!takeLink(e.dataTransfer!.getData('text/uri-list'))) toast(NOT_A_LINK);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
}

/**
 * The agent's own window has none of the song's keys but these two, and only during a take: F9
 * stops it, F10 starts it again. The window with the song starts one, at its cursor.
 */
function useTakeKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isTakeKey(e.code)) return;
      e.preventDefault();
      const { recording, countIn } = server.get().transport;
      if (e.repeat || !(recording || countIn)) return;
      const action = read(e, false);
      if (action === 'record') void run('transport.stop');
      else if (action === 'retake') void run('transport.retake');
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
  const shown = useRef<Song | null>(null);
  useEffect(() => {
    if (!song) return;
    live.tempo = song.tempo;
    live.timeSig = song.timeSig;
    live.countInBars = song.session.countInBars;
    live.loop = song.session.loop;
    const u = ui.get();
    const kept = chosenAfter(shown.current, song, u);
    shown.current = song;
    if (kept.selectedClips.length !== u.selectedClips.length)
      setUi({ selectedClips: kept.selectedClips, picked: u.picked });
    if (kept.selection !== u.selection) setUi({ selection: kept.selection });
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
      groupMenu: null,
      groupPanel: null,
      renameTrack: null,
      renameClip: null,
      revealTrack: null,
      syncPanel: null,
      songPanel: null,
      recordTrack: null,
      records: inAnotherSong(ui.get().records),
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
  useDroppedLinks();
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
      <GroupMenu />
      <GroupPanel />
      <SyncPanel />
      <SongPanels song={song} />
      <AskPanel />
      <Toasts />
    </div>
  );
}

export function AgentRoot() {
  useBodyStyle();
  useTakeKeys();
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
