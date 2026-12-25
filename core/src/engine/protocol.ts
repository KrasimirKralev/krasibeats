// Core <-> engine messages: newline-delimited JSON over $XDG_RUNTIME_DIR/krasibeats/engine.sock.
// The C++ side (engine/src/Protocol*.cpp) implements exactly these shapes.
import type { Beats, Song } from '../model/types.ts';

export type EngineRequest =
  | { id: number; type: 'hello' }
  | { id: number; type: 'song.set'; song: Song; songDir: string }
  | { id: number; type: 'transport.play'; from: Beats }
  | { id: number; type: 'transport.stop' }
  | { id: number; type: 'transport.locate'; beat: Beats }
  | {
      id: number;
      type: 'record.start';
      from: Beats;
      countInBars: number;
      /** file is absolute; the engine creates it and flushes while recording. */
      tracks: { trackId: string; input: 'in1' | 'in2' | 'in12' | 'midi'; file: string }[];
    }
  | { id: number; type: 'record.stop' }
  | { id: number; type: 'render'; from: Beats; to: Beats; file: string; sampleRate: number }
  | { id: number; type: 'status' }
  // Virtual driver only (tests):
  | {
      id: number;
      type: 'virtual.input';
      channel: 1 | 2;
      kind: 'sine' | 'silence';
      hz?: number;
      amp?: number;
    }
  | { id: number; type: 'virtual.midi'; events: { at: number; note: number; velocity: number }[] }
  | { id: number; type: 'virtual.unplug' }
  | { id: number; type: 'virtual.replug' }
  | { id: number; type: 'virtual.capture'; on: boolean; file?: string };

export interface HelloReply {
  engine: string;
  version: string;
  driver: 'jack' | 'virtual';
  sampleRate: number;
  blockSize: number;
  inputs: { id: 'in1' | 'in2'; name: string; connected: boolean }[];
  midiInputs: string[];
  deviceOk: boolean;
}

export interface RecordedTake {
  trackId: string;
  file: string;
  /** Song beat where sample 0 of the file plays (after latency adjustment). */
  start: Beats;
  /** Seconds of audio in the file. */
  seconds: number;
  channels: number;
  /** Loop recording: [start, end) of the loop; the file holds back-to-back passes. */
  loop?: { start: Beats; end: Beats };
}

export interface RecordedMidi {
  trackId: string;
  /** Absolute song beats. */
  notes: { beat: Beats; note: number; velocity: number }[];
}

export interface RecordStopReply {
  takes: RecordedTake[];
  midi: RecordedMidi[];
}

export interface StatusReply {
  playing: boolean;
  recording: boolean;
  countIn: boolean;
  beat: Beats;
  deviceOk: boolean;
  /** Present while recording, so a restarted core can adopt the session. */
  recordingTracks?: { trackId: string; file: string; start: Beats }[];
}

export type EngineReply =
  { id: number; ok: true; [key: string]: unknown } | { id: number; ok: false; error: string };

export type EngineEvent =
  | {
      event: 'state';
      playing: boolean;
      recording: boolean;
      countIn: boolean;
      beat: Beats;
      looping: boolean;
    }
  | {
      event: 'meters';
      /** Peak dBFS per input (in1, in2). */
      inputs: number[];
      /** Peak dBFS [left, right] per track id. */
      tracks: Record<string, [number, number]>;
      reverb: [number, number];
      master: [number, number];
    }
  | { event: 'device'; ok: boolean; message: string }
  | { event: 'recorded'; result: RecordStopReply; reason: 'stopped' | 'device-lost' }
  | { event: 'log'; level: 'info' | 'warn' | 'error'; message: string };
