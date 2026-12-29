// Shapes of the core's events and results (docs/api.md).
import type {
  BassNotesFile,
  SyncReading,
  SyncVerdict,
} from '../../../core/src/audio/parts-types.ts';
import type { Beats, Clip, Song } from '../../../core/src/model/types.ts';

export interface HelloEvent {
  rev: number;
  engine: {
    connected: boolean;
    driver?: string | null;
    deviceOk: boolean;
    sampleRate?: number;
    /** The input in use, or the one that is missing; absent when there never was one. */
    device?: string;
    /** The output that the sound goes to, or the one it waits for. */
    output?: string;
    /** False: the sound goes nowhere. Absent while the engine has not said. */
    outputOk?: boolean;
  };
  /** The last song did not open as saved: what the core did about it (until another song opens). */
  notice?: string;
}

export interface SongEvent {
  rev: number;
  song: Song;
  songDir: string;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
}

export interface TransportEvent {
  playing: boolean;
  recording: boolean;
  countIn: boolean;
  looping: boolean;
  beat: Beats;
}

export interface MetersEvent {
  inputs: number[];
  tracks: Record<string, [number, number]>;
  reverb: [number, number];
  master: [number, number];
}

export interface SavedEvent {
  at: number | string;
  ok: boolean;
  error?: string;
}

export interface EngineEvent {
  connected: boolean;
  deviceOk: boolean;
  message?: string;
  device?: string;
  output?: string;
  outputOk?: boolean;
}

export interface AgentFocus {
  start: Beats;
  end?: Beats;
}

export interface AgentEvent {
  conversationId: string;
  turnId: string;
  kind: 'text' | 'tool' | 'done' | 'error';
  text?: string;
  tool?: string;
  summary?: string;
  groupId?: string;
  focus?: AgentFocus;
}

export interface RecordingEvent {
  takeNumber: number;
  tracks: string[];
}

export interface RecordedEvent {
  clipIds: string[];
  /** Only when the take added no clip: why (`count-in`: stopped inside it), and its number. */
  takeNumber?: number;
  nothing?: 'count-in' | 'empty';
}

/** `clip.normalize`: the clips it changed and the gain each came to; silent ones are not in it. */
export interface NormalizeResult {
  /** The clips that got a new gain (`db`); silent ones are not in it. */
  clips: { clipId: string; db: number }[];
  /** What kept it from the level asked for, a plain sentence. */
  note?: string;
}

/** The answer of `audio.import`. */
export interface ImportedAudio {
  clips: { clipId: string; trackId: string; name: string; seconds: number }[];
  /** The files that could not be read, each with the reason in plain words. */
  skipped: { path: string; why: string }[];
  /** Why a file is not on the track it was meant for. */
  note?: string;
}

export interface HistoryResult {
  undo: { label: string; group?: string }[];
  redo: { label: string }[];
}

export interface SongGetResult {
  song: Song;
  songDir: string;
}

export interface SongListResult {
  songs: { name: string; path: string; modified: number | string }[];
}

export interface ImportResult {
  songDir: string;
  tracks: number;
  clips: number;
  files: number;
  /** What did not come over as it was, in plain words. */
  warnings: string[];
}

export interface RangeCopyResult {
  clips: { trackId: string; clips: Clip[] }[];
}

// Drums and bass written to a recording, and sync (docs/api.md).
// The reading shapes come from the core's own file, so the two cannot drift apart.
export type { SyncReading, SyncVerdict };

/** `drums.fromTrack` and `bass.fromTrack`: where the part landed and one sentence about it. */
export interface PartResult {
  trackId: string;
  clipId: string;
  /** How many hits or notes were written (the window does not read it). */
  notes: unknown;
  /** One plain sentence in bars, for the toast ("Drums for bars 1-32 after 1 Track: …"). */
  summary: string;
  /** `bass.fromTrack` only: the WAV it rendered (relative to the song folder). */
  file?: string;
}

/** `bass.notes`: what the written bass in a clip plays, in beats from the clip's start. */
export interface BassNotes extends Pick<BassNotesFile, 'notes' | 'sound' | 'source'> {
  /** The tempo its sound was made at. */
  tempo: number;
}

export interface SyncCheckResult {
  /** `'grid'` or the reference track's id. */
  reference: string;
  clips: SyncReading[];
  /** The readings as plain lines, for the agent. */
  text: string;
}

export interface SyncFixResult {
  moved: { clipId: string; ms: number }[];
  skipped: { clipId: string; why: string }[];
}
