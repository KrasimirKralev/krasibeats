// Core <-> engine messages: newline-delimited JSON over $XDG_RUNTIME_DIR/krasibeats/engine.sock.
// The C++ side (engine/src/Protocol*.cpp) implements exactly these shapes.
import type { Beats, Song } from '../model/types.ts';

export type EngineRequest =
  | { id: number; type: 'hello' }
  | { id: number; type: 'song.set'; song: Song; songDir: string }
  | { id: number; type: 'transport.play'; from: Beats }
  | { id: number; type: 'transport.stop' }
  | { id: number; type: 'transport.locate'; beat: Beats }
  /**
   * Moves the sound, without a pause, to the output that `--output-match` with this text would
   * take; empty follows the desktop's default. Answered at once with `{ move }`, a number: the
   * `output` event with that number comes when a take may start on it. Refused in a take.
   */
  | { id: number; type: 'output.set'; match: string }
  | {
      id: number;
      type: 'record.start';
      from: Beats;
      countInBars: number;
      /** file is absolute; the engine creates it and flushes while recording. */
      tracks: { trackId: string; input: 'in1' | 'in2' | 'in12' | 'midi'; file: string }[];
    }
  | { id: number; type: 'record.stop' }
  | {
      id: number;
      type: 'render';
      from: Beats;
      to: Beats;
      file: string;
      sampleRate: number;
      /** 32-bit float instead of 24 bits: what is over full scale is not cut off. */
      float?: boolean;
    }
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
  /** The output of that name is away, or back; `settled` false: its delay is not known yet. */
  | { id: number; type: 'virtual.output'; match: string; on: boolean; settled?: boolean }
  | { id: number; type: 'virtual.capture'; on: boolean; file?: string };

/** Where the engine's sound goes. */
export interface OutputState {
  /**
   * False until the engine has looked for the first time, and after that while the delay of an
   * output it has just been connected to is not known: the sound is there, a take has to wait.
   */
  ready: boolean;
  ok: boolean;
  /** The JACK name of the port that OUT L is connected to; empty when there is none. */
  port: string;
  /** The last `output.set` that is done, by the number it was answered with; 0: none yet. */
  move: number;
  /** Samples from the outputs back into the inputs, by which a take is put right. */
  roundTrip: number;
}

export interface HelloReply {
  engine: string;
  version: string;
  driver: 'jack' | 'virtual';
  sampleRate: number;
  blockSize: number;
  inputs: { id: 'in1' | 'in2'; name: string; connected: boolean }[];
  midiInputs: string[];
  deviceOk: boolean;
  /** Missing in an engine that has to start again for another output (before 1.4). */
  output?: OutputState;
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
  | ({ event: 'output' } & OutputState)
  | { event: 'recorded'; result: RecordStopReply; reason: 'stopped' | 'device-lost' }
  | { event: 'log'; level: 'info' | 'warn' | 'error'; message: string };
