// Pure state transitions for everything the core tells the screen.
import type { ReadingState } from '../../../core/src/import/record-reader.ts';
import type { Song } from '../../../core/src/model/types.ts';
import { agentParagraphs, savedAtMs, takeLanded, undoFlags, undoLabels } from './contract.ts';
import type {
  AgentEvent,
  AgentFocus,
  EngineEvent,
  HelloEvent,
  HistoryResult,
  RecordingEvent,
  SavedEvent,
  SongEvent,
  SongGetResult,
  TransportEvent,
} from './types.ts';

/** A tool item's `summary` is the core's label for the step ("Volume VOCALS +3 dB"). */
export type AgentItem =
  { kind: 'text'; text: string } | { kind: 'tool'; tool: string; summary?: string };

export interface AgentTurn {
  /** Local id until the core answers agent.send, then the core's turnId. */
  turnId: string;
  conversationId: string;
  user: string;
  items: AgentItem[];
  status: 'sending' | 'running' | 'done' | 'error';
  summary?: string;
  groupId?: string;
  focus?: AgentFocus;
  /** Kept when `done` follows (the core always ends a turn with `done`, also after `error`). */
  error?: string;
  /** STOP was pressed on this turn. */
  stopped?: boolean;
  /** Still running when the event stream dropped: closed, until an event shows it goes on. */
  interrupted?: boolean;
}

export interface AgentState {
  conversationId: string | null;
  turns: AgentTurn[];
}

export interface ServerState {
  conn: 'connecting' | 'open' | 'lost';
  song: Song | null;
  songDir: string;
  rev: number;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  history: HistoryResult | null;
  transport: TransportEvent;
  /** `pendingRev`: the newest edit a SAVING badge waits for. */
  saved: {
    status: 'saved' | 'saving' | 'failed';
    at: number | null;
    error?: string;
    pendingRev?: number;
  };
  engine: {
    connected: boolean;
    deviceOk: boolean;
    driver?: string | null;
    sampleRate?: number;
    message?: string;
    /** The input in use, or the one that is missing; absent when there never was one. */
    device?: string;
    /** It is missing since the middle of a take, which ended with it. */
    endedTake?: boolean;
    /** The output that the sound goes to, or the one it waits for. */
    output?: string;
    /** False: the sound goes nowhere. Absent while the engine has not said. */
    outputOk?: boolean;
  };
  recording: RecordingEvent | null;
  lastTake: number | null;
  /**
   * The lanes' take blocks: from the `recording` event until the take shows in the song on that
   * track (`landed`), `recorded`, or a while after it stopped (`over`) — the landing song event
   * comes before the transport says the take stopped, and must not leave a gap either way.
   */
  takeView: TakeView | null;
  /** A record whose drums are being heard, by this window or by the agent. */
  reading: ReadingState | null;
  agent: AgentState;
  /** From `hello`: the last song did not open as saved; gone once another song opens. */
  notice: string | null;
}

export interface TakeView {
  takeNumber: number;
  tracks: string[];
  landed: string[];
  over: boolean;
}

export const initialServerState: ServerState = {
  conn: 'connecting',
  song: null,
  songDir: '',
  rev: -1,
  canUndo: false,
  canRedo: false,
  history: null,
  transport: { playing: false, recording: false, countIn: false, looping: false, beat: 0 },
  saved: { status: 'saved', at: null },
  engine: { connected: false, deviceOk: true },
  recording: null,
  lastTake: null,
  takeView: null,
  reading: null,
  agent: { conversationId: null, turns: [] },
  notice: null,
};

export type ServerMsg =
  | { type: 'conn'; conn: ServerState['conn'] }
  | { type: 'hello'; data: HelloEvent }
  | { type: 'song'; data: SongEvent }
  | { type: 'songGet'; data: SongGetResult; rev: number }
  | { type: 'history'; data: HistoryResult }
  | { type: 'transport'; data: TransportEvent }
  | { type: 'saved'; data: SavedEvent }
  | { type: 'savingStale'; rev: number }
  | { type: 'engine'; data: EngineEvent }
  | { type: 'recording'; data: RecordingEvent }
  | { type: 'recorded' }
  | { type: 'takeStale'; takeNumber: number }
  | { type: 'reading'; data: ReadingState | null }
  | { type: 'agent'; data: AgentEvent }
  | { type: 'agentUser'; turnId: string; text: string; conversationId?: string }
  | { type: 'agentAccepted'; localId: string; turnId: string; conversationId: string }
  | { type: 'agentFailed'; turnId: string; error: string }
  | { type: 'agentAdopt'; agent: AgentState }
  | { type: 'agentStopped'; conversationId: string }
  | { type: 'agentCancelled'; conversationId: string };

export function reduce(state: ServerState, msg: ServerMsg): ServerState {
  switch (msg.type) {
    case 'conn':
      return { ...state, conn: msg.conn };
    case 'hello':
      return {
        ...state,
        conn: 'open',
        notice: msg.data.notice ?? null,
        // A restarted core no longer runs the turn and never sends its done.
        agent: state.conn === 'lost' ? interruptTurns(state.agent) : state.agent,
        engine: {
          ...state.engine,
          connected: msg.data.engine.connected,
          deviceOk: msg.data.engine.deviceOk,
          driver: msg.data.engine.driver,
          sampleRate: msg.data.engine.sampleRate,
          device: msg.data.engine.device,
          output: msg.data.engine.output,
          outputOk: msg.data.engine.outputOk,
        },
      };
    case 'song': {
      const d = msg.data;
      const takeView = landTake(state.takeView, d.song);
      // Only an edit of the same song waits for a save; a song just opened or made has nothing
      // unsaved (the core sends no `saved` for it).
      // The folder too: a song folder copied in the file manager keeps the song's id.
      const sameSong =
        state.song !== null && state.song.id === d.song.id && state.songDir === d.songDir;
      const edited = sameSong && d.rev > state.rev;
      let saved = state.saved;
      if (state.song !== null && !sameSong) saved = { status: 'saved', at: null };
      else if (edited && saved.status !== 'failed')
        saved = { ...saved, status: 'saving', pendingRev: d.rev };
      return {
        ...state,
        song: d.song,
        songDir: d.songDir,
        rev: d.rev,
        canUndo: d.canUndo,
        canRedo: d.canRedo,
        undoLabel: d.undoLabel,
        redoLabel: d.redoLabel,
        saved,
        takeView,
        notice: state.song !== null && !sameSong ? null : state.notice,
      };
    }
    case 'songGet': {
      // An answer to song.get can be older than a song event that overtook it.
      const sameSong = state.song !== null && state.song.id === msg.data.song.id;
      if (sameSong && msg.rev < state.rev) return state;
      return { ...state, song: msg.data.song, songDir: msg.data.songDir, rev: msg.rev };
    }
    case 'history':
      return { ...state, history: msg.data, ...undoFlags(msg.data), ...undoLabels(msg.data) };
    case 'transport': {
      const rolling = msg.data.recording || msg.data.countIn;
      const recording = rolling ? state.recording : null;
      const tv = state.takeView;
      const takeView = tv && !rolling && !tv.over ? { ...tv, over: true } : tv;
      return { ...state, transport: msg.data, recording, takeView };
    }
    case 'reading':
      return { ...state, reading: msg.data };
    case 'savingStale':
      // No `saved` long after an edit: the core had nothing to write (e.g. it re-opened the song).
      if (state.saved.status !== 'saving' || state.saved.pendingRev !== msg.rev) return state;
      return { ...state, saved: { status: 'saved', at: state.saved.at } };
    case 'saved': {
      const at = savedAtMs(msg.data.at);
      return {
        ...state,
        saved: msg.data.ok
          ? { status: 'saved', at }
          : { status: 'failed', at: state.saved.at, error: msg.data.error ?? 'Saving failed.' },
      };
    }
    case 'engine': {
      const { connected, deviceOk, message, device, output, outputOk } = msg.data;
      const { engine } = state;
      // The transport may have stopped already, but the take is not in the song yet.
      const endedTake = engine.deviceOk ? state.takeView !== null : engine.endedTake;
      return {
        ...state,
        engine: {
          ...engine,
          connected,
          deviceOk,
          message,
          device,
          output,
          outputOk,
          endedTake: !deviceOk && endedTake,
        },
      };
    }
    case 'recording': {
      const { takeNumber, tracks } = msg.data;
      const takeView = { takeNumber, tracks, landed: [], over: false };
      return { ...state, recording: msg.data, lastTake: takeNumber, takeView };
    }
    case 'recorded':
      return { ...state, recording: null, takeView: null };
    case 'takeStale': {
      const tv = state.takeView;
      if (!tv || !tv.over || tv.takeNumber !== msg.takeNumber) return state;
      return { ...state, takeView: null };
    }
    case 'agent':
      return { ...state, agent: agentEvent(state.agent, msg.data) };
    case 'agentUser':
      return { ...state, agent: agentUser(state.agent, msg.turnId, msg.text, msg.conversationId) };
    case 'agentAccepted':
      return {
        ...state,
        agent: agentAccepted(state.agent, msg.localId, msg.turnId, msg.conversationId),
      };
    case 'agentFailed':
      return {
        ...state,
        agent: patchTurn(state.agent, msg.turnId, (t) => ({
          ...t,
          status: 'error',
          error: msg.error,
        })),
      };
    case 'agentStopped': {
      const turns = state.agent.turns.map((t) =>
        t.conversationId === msg.conversationId &&
        (t.status === 'running' || t.status === 'sending')
          ? { ...t, stopped: true }
          : t,
      );
      return { ...state, agent: { ...state.agent, turns } };
    }
    // agent.cancel has returned: a turn the core did not know gets no done, so end it here.
    case 'agentCancelled': {
      const turns = state.agent.turns.map((t) =>
        t.conversationId === msg.conversationId &&
        t.stopped &&
        (t.status === 'running' || t.status === 'sending')
          ? { ...t, status: 'done' as const }
          : t,
      );
      return { ...state, agent: { ...state.agent, turns } };
    }
    case 'agentAdopt':
      return state.agent.turns.length === 0 ? { ...state, agent: msg.agent } : state;
  }
}

/** The tracks whose take shows in this song; once every one does, the blocks are done. */
function landTake(tv: TakeView | null, song: Song): TakeView | null {
  if (!tv) return tv;
  const landed = tv.tracks.filter((id) => takeLanded(song, id, tv.takeNumber));
  if (landed.length === tv.tracks.length) return null;
  return landed.length === tv.landed.length ? tv : { ...tv, landed };
}

function patchTurn(agent: AgentState, turnId: string, fn: (t: AgentTurn) => AgentTurn): AgentState {
  return { ...agent, turns: agent.turns.map((t) => (t.turnId === turnId ? fn(t) : t)) };
}

const MAX_TURNS = 60;

const INTERRUPTED =
  'The connection to the core dropped during this reply; it may not have finished.';

function interruptTurns(agent: AgentState): AgentState {
  if (!agent.turns.some((t) => t.status === 'running')) return agent;
  return {
    ...agent,
    turns: agent.turns.map((t) =>
      t.status === 'running' ? { ...t, status: 'error', error: INTERRUPTED, interrupted: true } : t,
    ),
  };
}

/** A message typed in this window (or another one, via the broadcast channel). */
export function agentUser(
  agent: AgentState,
  turnId: string,
  text: string,
  conversationId?: string,
): AgentState {
  const existing = agent.turns.find((t) => t.turnId === turnId);
  if (existing) return patchTurn(agent, turnId, (t) => ({ ...t, user: text }));
  const turn: AgentTurn = {
    turnId,
    conversationId: conversationId ?? agent.conversationId ?? '',
    user: text,
    items: [],
    status: conversationId ? 'running' : 'sending',
  };
  return { ...agent, turns: [...agent.turns, turn].slice(-MAX_TURNS) };
}

export function agentAccepted(
  agent: AgentState,
  localId: string,
  turnId: string,
  conversationId: string,
): AgentState {
  // The first event of the turn may have arrived before the reply and created the turn already.
  const early = agent.turns.find((t) => t.turnId === turnId && t.turnId !== localId);
  if (early) {
    const local = agent.turns.find((t) => t.turnId === localId);
    const turns = agent.turns
      .filter((t) => t.turnId !== localId)
      .map((t) => (t.turnId === turnId ? { ...t, user: t.user || local?.user || '' } : t));
    return { conversationId, turns };
  }
  return {
    conversationId,
    turns: agent.turns.map((t) =>
      t.turnId === localId
        ? { ...t, turnId, conversationId, status: t.status === 'sending' ? 'running' : t.status }
        : t,
    ),
  };
}

export function agentEvent(agent: AgentState, ev: AgentEvent): AgentState {
  let turns = agent.turns;
  let turn = turns.find((t) => t.turnId === ev.turnId);
  if (!turn) {
    // Events can beat the agent.send reply: the oldest turn still sending is this one.
    const sending = turns.find((t) => t.status === 'sending');
    if (sending) {
      turn = {
        ...sending,
        turnId: ev.turnId,
        conversationId: ev.conversationId,
        status: 'running',
      };
      turns = turns.map((t) => (t === sending ? (turn as AgentTurn) : t));
    } else {
      turn = {
        turnId: ev.turnId,
        conversationId: ev.conversationId,
        user: '',
        items: [],
        status: 'running',
      };
      turns = [...turns, turn].slice(-MAX_TURNS);
    }
  }
  const next = applyAgentEvent(turn, ev);
  return {
    conversationId: ev.conversationId || agent.conversationId,
    turns: turns.map((t) => (t.turnId === ev.turnId ? next : t)),
  };
}

function applyAgentEvent(prev: AgentTurn, ev: AgentEvent): AgentTurn {
  // An event for a turn closed as interrupted: the core went on with it after all.
  const turn: AgentTurn = prev.interrupted
    ? { ...prev, status: 'running', error: undefined, interrupted: undefined }
    : prev;
  // Once STOP has ended a turn, words still on their way do not make the panel busy again.
  const status = turn.stopped ? turn.status : 'running';
  switch (ev.kind) {
    case 'text': {
      const texts = agentParagraphs([], ev.text ?? '');
      return {
        ...turn,
        status,
        items: [...turn.items, ...texts.map((text) => ({ kind: 'text' as const, text }))],
      };
    }
    case 'tool':
      return {
        ...turn,
        status,
        items: [
          ...turn.items,
          { kind: 'tool', tool: ev.tool ?? 'tool', ...(ev.summary ? { summary: ev.summary } : {}) },
        ],
      };
    case 'done':
      return { ...turn, status: 'done', summary: ev.summary, groupId: ev.groupId, focus: ev.focus };
    case 'error':
      return {
        ...turn,
        status: 'error',
        error: ev.text ?? ev.summary ?? 'The agent stopped with an error.',
      };
  }
}
