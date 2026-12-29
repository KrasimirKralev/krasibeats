// Shapes the core emits and takes (events, options, the agent service) and its command queue.
import type { AudioHost, AudioTimes, ShownDevices } from './audio/device-service.ts';
import type { Core } from './core.ts';
import type { Engine } from './engine/engine.ts';
import type { ReadingState, RecordReaderOptions } from './import/record-reader.ts';
import type { Beats, Song } from './model/types.ts';
import type { Settings } from './store/settings.ts';

export interface SongEvent {
  rev: number;
  song: Song;
  songDir: string;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
}

export interface TransportState {
  playing: boolean;
  recording: boolean;
  countIn: boolean;
  looping: boolean;
  beat: number;
}

export interface MetersEvent {
  inputs: number[];
  tracks: Record<string, [number, number]>;
  reverb: [number, number];
  master: [number, number];
}

export interface AgentEvent {
  conversationId: string;
  turnId: string;
  kind: 'text' | 'tool' | 'done' | 'error';
  text?: string;
  tool?: string;
  summary?: string;
  groupId?: string;
  focus?: { start: number; end?: number };
}

/** Why a take added no clip: it stopped inside the count-in, or no audio or pad hit came back. */
export type NothingRecorded = 'count-in' | 'empty';

export interface CoreEvents {
  song: [SongEvent];
  transport: [TransportState];
  meters: [MetersEvent];
  saved: [{ at: string; ok: boolean; error?: string }];
  /** With the devices in use, or the ones that are missing, short for the status bar. */
  engine: [{ connected: boolean; deviceOk: boolean; message: string } & ShownDevices];
  agent: [AgentEvent];
  recording: [{ takeNumber: number; tracks: string[] }];
  /** `nothing` (with `takeNumber`) only when a take that ran added no clip (docs/api.md). */
  recorded: [{ clipIds: string[]; takeNumber?: number; nothing?: NothingRecorded }];
  /** How far `drums.fromRecord` is; null when it has ended, well or not. */
  reading: [ReadingState | null];
}

/** Whether the agent could answer a message now, and in one plain sentence why not. */
export interface AgentStatus {
  available: boolean;
  why?: string;
}

/** What is selected in the window while a message is sent. */
export interface AgentFocus {
  trackIds?: string[];
  clipIds?: string[];
  start?: Beats;
  end?: Beats;
}

export interface AgentService {
  send(
    text: string,
    conversationId?: string,
    focus?: AgentFocus,
  ): { conversationId: string; turnId: string };
  cancel(conversationId: string): void;
  /** Ends the running turn, if there is one, and says why in its reply. */
  interrupt(why: string): void;
  status(): Promise<AgentStatus>;
  close(): Promise<void>;
}

/** The two models the window offers: the agent program's own short names for its newest ones. */
export const AGENT_MODELS = ['sonnet', 'opus'] as const;
export type AgentModel = (typeof AGENT_MODELS)[number];

/** What the sound engine can be busy with (`Core.activity`). */
export type Activity = 'recording' | 'exporting' | 'restarting' | 'playing';

export interface AppInfo {
  version: string;
  songsDir: string;
  /** ffmpeg is there: import and export need it. */
  ffmpeg: boolean;
  /** An export is being written: ending the program now would cut it off. */
  exporting: boolean;
  /** Everything ending the program now would cut off, the export included; null = nothing. */
  busy: Activity | null;
  agent: AgentStatus & { model: AgentModel };
}

export interface CoreOptions {
  /** `$XDG_CONFIG_HOME/krasibeats` */
  configDir: string;
  songsDir: string;
  engine: Engine;
  settings?: Settings;
  /** What to tell the player about them (`startNotice`). */
  notice?: string;
  now?: () => number;
  ffmpegPath?: string;
  /** The sound devices of this PC and how to start the engine again. */
  audio?: AudioHost;
  audioTimes?: Partial<AudioTimes>;
  autosave?: { debounceMs?: number; maxDelayMs?: number };
  /** Builds the agent runner for this core. */
  agent?: (core: Core) => AgentService;
  /** How long to wait for the engine before recovering a journal from disk alone. */
  recoveryWaitMs?: number;
  /** How long a `mix.preview` lasts without a refresh (default 3 s). */
  mixPreviewTtlMs?: number;
  /** Stand-ins for the programs and the network that read a record. */
  recordReader?: RecordReaderOptions;
}

export interface ExecuteResult {
  result: unknown;
  rev: number;
}

/** Runs async jobs one at a time, in order. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(job: () => T | Promise<T>): Promise<T> {
    const next = this.tail.then(job);
    this.tail = next.catch(() => {});
    return next;
  }
}
