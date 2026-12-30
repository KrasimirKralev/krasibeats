// The song as saved in song.json (format 1); docs/song-format.md describes it.

/** Quarter notes from the song start. */
export type Beats = number;

export const TRACK_COLORS = ['blue', 'green', 'orange', 'pink', 'yellow'] as const;
export type TrackColor = (typeof TRACK_COLORS)[number];

export const DRUM_IDS = [
  'kick',
  'snare',
  'hatClosed',
  'hatOpen',
  'tomHigh',
  'tomMid',
  'tomFloor',
  'crash',
  'ride',
] as const;
export type DrumId = (typeof DRUM_IDS)[number];

/** MIDI note each drum plays on the engine's sampler. */
export const DRUM_NOTES: Record<DrumId, number> = {
  kick: 36,
  snare: 38,
  hatClosed: 42,
  hatOpen: 46,
  tomHigh: 48,
  tomMid: 45,
  tomFloor: 43,
  crash: 49,
  ride: 51,
};

export const EFFECT_TYPES = ['gate', 'eq', 'compressor', 'delay', 'reverb', 'limiter'] as const;
export type EffectType = (typeof EFFECT_TYPES)[number];

export const INPUTS = ['in1', 'in2', 'in12', 'midi', 'none'] as const;
export type TrackInput = (typeof INPUTS)[number];

export interface Effect {
  id: string;
  type: EffectType;
  on: boolean;
  params: Record<string, number>;
}

export interface Take {
  id: string;
  /** Relative to the song folder, e.g. "audio/guitar-take-3.wav". */
  file: string;
  /** Seconds into the file that line up with the clip start (negative = silence first). */
  offset: number;
}

export interface AudioClip {
  id: string;
  kind: 'audio';
  name: string;
  start: Beats;
  length: Beats;
  /** dB */
  gain: number;
  /** seconds */
  fadeIn: number;
  /** seconds */
  fadeOut: number;
  takes: Take[];
  activeTake: number;
}

export interface DrumNote {
  id: string;
  /** Beats from the clip start. */
  beat: Beats;
  drum: DrumId;
  /** 1..127 */
  velocity: number;
}

export interface DrumClip {
  id: string;
  kind: 'drums';
  name: string;
  start: Beats;
  length: Beats;
  notes: DrumNote[];
}

export type Clip = AudioClip | DrumClip;

export interface Track {
  id: string;
  name: string;
  kind: 'audio' | 'drums';
  color: TrackColor;
  /** The group it is in; the tracks of a group stand together. */
  groupId?: string;
  /** dB, -60 means silent */
  volume: number;
  /** -1 (left) .. 1 (right) */
  pan: number;
  /** dB, -60 = off */
  reverbSend: number;
  effects: Effect[];
  clips: Clip[];
}

/** Its tracks are those with its id as their `groupId`, at least one. */
export interface TrackGroup {
  id: string;
  name: string;
  color: TrackColor;
}

export interface Marker {
  id: string;
  beat: Beats;
  name: string;
}

export interface TrackSession {
  input: TrackInput;
  armed: boolean;
  monitor: boolean;
  mute: boolean;
  solo: boolean;
}

export interface GroupSession {
  /** The window shows its tracks, not only the group. */
  open: boolean;
  mute: boolean;
  solo: boolean;
}

/** Saved with the song but never part of undo. */
export interface Session {
  loop: { on: boolean; start: Beats; end: Beats };
  click: boolean;
  countInBars: 0 | 1 | 2;
  tracks: Record<string, TrackSession>;
  groups: Record<string, GroupSession>;
}

export interface Bus {
  /** dB */
  volume: number;
  effects: Effect[];
}

export interface Song {
  format: 'krasibeats-song';
  version: 1;
  id: string;
  name: string;
  /** bpm */
  tempo: number;
  timeSig: [number, number];
  sampleRate: number;
  tracks: Track[];
  /** In the order of the song. */
  groups: TrackGroup[];
  reverb: Bus;
  master: Bus;
  markers: Marker[];
  session: Session;
}

export const SILENT_DB = -60;
