// Server-sent events from the core, with our own reconnect so a restarted core is picked up again.
import type { ReadingState } from '../../../core/src/import/record-reader.ts';
import { call, getToken, holdToken, setToken } from './client.ts';
import { noteInputPeaks, noteRecordingStopped } from './clips.ts';
import { recordedNotice } from './contract.ts';
import { setMeters, setTransport } from './live.ts';
import { invalidatePeaks } from './peaks.ts';
import { noteTransport } from './take.ts';
import { dispatch, server, setUi, toast } from './store.ts';
import type {
  AgentEvent,
  EngineEvent,
  HelloEvent,
  HistoryResult,
  MetersEvent,
  RecordedEvent,
  RecordingEvent,
  SavedEvent,
  SongEvent,
  SongGetResult,
  TransportEvent,
} from './types.ts';

/** The core saves within 2 s of an edit; SAVING longer than this means it had nothing to write. */
export const SAVING_STALE_MS = 10_000;

/** The core lands a take within milliseconds of the stop; a block still waiting this long goes. */
export const TAKE_STALE_MS = 3000;

function parse<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as T;
  } catch (err) {
    console.error('bad event from core', e.type, err);
    return null;
  }
}

/**
 * Waveforms and copied clips name take files, which only mean something inside one song folder:
 * another song forgets both.
 */
function forgetOnSwitch(songId: string, songDir: string): void {
  const now = server.get();
  if (now.song && (now.song.id !== songId || now.songDir !== songDir)) {
    invalidatePeaks();
    setUi({ clipboard: null });
  }
}

/** On every (re)connect: the current song and the undo history, whatever rev they are at. */
async function refresh(): Promise<void> {
  try {
    const [song, history] = await Promise.all([
      call<SongGetResult>('song.get'),
      call<HistoryResult>('history'),
    ]);
    forgetOnSwitch(song.result.song.id, song.result.songDir);
    dispatch({ type: 'songGet', data: song.result, rev: song.rev });
    dispatch({ type: 'history', data: history.result });
  } catch (err) {
    console.error('could not load the song from the core', err);
  }
}

let historyTimer: ReturnType<typeof setTimeout> | null = null;

/** The agent's UNDO depends on the newest undo entry; the API has no history event, so ask. */
export function refreshHistory(): void {
  if (historyTimer) clearTimeout(historyTimer);
  historyTimer = setTimeout(async () => {
    historyTimer = null;
    try {
      const res = await call<HistoryResult>('history');
      dispatch({ type: 'history', data: res.result });
    } catch (err) {
      console.warn('history refresh failed', err);
    }
  }, 120);
}

function transportFlagsChanged(a: TransportEvent, b: TransportEvent): boolean {
  return (
    a.playing !== b.playing ||
    a.recording !== b.recording ||
    a.countIn !== b.countIn ||
    a.looping !== b.looping
  );
}

function takeFiles(clipIds: readonly string[]): string[] {
  const song = server.get().song;
  if (!song) return [];
  const ids = new Set(clipIds);
  return song.tracks.flatMap((t) =>
    t.clips.flatMap((c) => (ids.has(c.id) && c.kind === 'audio' ? c.takes.map((k) => k.file) : [])),
  );
}

/**
 * `renewToken` (the KrasiBeats window): after a lost connection the shell is asked for the token
 * again, so it only goes to a core the shell has checked. A browser tab keeps its #t= token.
 */
export function connect(renewToken?: () => Promise<string>): () => void {
  let es: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let stopped = false;

  const schedule = () => {
    if (stopped || timer) return;
    const delay = Math.min(5000, 400 * 2 ** attempt);
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      void reopen();
    }, delay);
  };

  const reopen = async () => {
    if (renewToken) {
      const fresh = await renewToken();
      if (stopped) return;
      // '' — the shell found no core of ours on the port: keep asking, send nothing.
      if (!fresh) {
        schedule();
        return;
      }
      setToken(fresh, 'shell');
    }
    open();
  };

  const open = () => {
    const source = new EventSource(`/api/events?t=${encodeURIComponent(getToken())}`);
    es = source;
    source.addEventListener('hello', (e) => {
      const data = parse<HelloEvent>(e);
      if (!data) return;
      attempt = 0;
      dispatch({ type: 'hello', data });
      void refresh();
    });
    source.addEventListener('song', (e) => {
      const data = parse<SongEvent>(e);
      if (!data) return;
      forgetOnSwitch(data.song.id, data.songDir);
      dispatch({ type: 'song', data });
      const saved = server.get().saved;
      if (saved.status === 'saving' && saved.pendingRev === data.rev) {
        setTimeout(() => dispatch({ type: 'savingStale', rev: data.rev }), SAVING_STALE_MS);
      }
      if (server.get().agent.turns.some((t) => t.groupId)) refreshHistory();
    });
    source.addEventListener('transport', (e) => {
      const data = parse<TransportEvent>(e);
      if (!data) return;
      const now = performance.now();
      setTransport(data, now);
      noteTransport(data, now);
      // The position itself is painted from `live`; React only hears about play/record/loop flips.
      if (transportFlagsChanged(server.get().transport, data)) {
        const stopped = server.get().transport.recording && !data.recording;
        dispatch({ type: 'transport', data });
        if (stopped) noteRecordingStopped();
        const tv = server.get().takeView;
        // A take whose clip never shows (nothing recorded, a lost `recorded`) lets go of its block.
        if (tv?.over) {
          const { takeNumber } = tv;
          setTimeout(() => dispatch({ type: 'takeStale', takeNumber }), TAKE_STALE_MS);
        }
      }
    });
    source.addEventListener('meters', (e) => {
      const data = parse<MetersEvent>(e);
      if (!data) return;
      setMeters(data, performance.now());
      noteInputPeaks(data.inputs);
    });
    source.addEventListener('saved', (e) => {
      const data = parse<SavedEvent>(e);
      if (data) dispatch({ type: 'saved', data });
    });
    source.addEventListener('engine', (e) => {
      const data = parse<EngineEvent>(e);
      if (data) dispatch({ type: 'engine', data });
    });
    source.addEventListener('agent', (e) => {
      const data = parse<AgentEvent>(e);
      if (!data) return;
      dispatch({ type: 'agent', data });
      if (data.kind === 'done') refreshHistory();
    });
    source.addEventListener('recording', (e) => {
      const data = parse<RecordingEvent>(e);
      if (data) dispatch({ type: 'recording', data });
    });
    // Its data may be null, which is "it is over" and not a broken event.
    source.addEventListener('reading', (e) => {
      dispatch({ type: 'reading', data: parse<ReadingState>(e) });
    });
    source.addEventListener('recorded', (e) => {
      const data = parse<RecordedEvent>(e);
      dispatch({ type: 'recorded' });
      const notice = data && recordedNotice(data);
      if (notice) toast(notice);
      // The take's song event may come right after this one.
      if (data) setTimeout(() => invalidatePeaks(takeFiles(data.clipIds)), 300);
    });
    source.onerror = () => {
      dispatch({ type: 'conn', conn: 'lost' });
      // The browser would reconnect by itself with the old token in the URL.
      if (renewToken) {
        holdToken();
        source.close();
        schedule();
        return;
      }
      if (source.readyState === EventSource.CLOSED) {
        source.close();
        schedule();
      }
    };
  };

  open();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    es?.close();
  };
}
