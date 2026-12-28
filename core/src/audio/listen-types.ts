// What `analysis.listen` returns: the audio a track or clip plays, described so that parts can be
// written to it. The studio agent has no ears; this is what it reads. The hearing code fills it,
// the drum and bass writers and the window read it (contract: docs/api.md).
import type { Beats } from '../model/types.ts';

/** 0 = C … 11 = B. */
export type PitchClass = number;

export type Loudness = 'silent' | 'quiet' | 'medium' | 'loud';

/** How the playing sits against the song's own beat grid. */
export interface ListenGrid {
  /** Tempo the audio itself suggests, in bpm; null when no steady pulse was found. */
  heardTempo: number | null;
  /** Mean distance of the onsets from the nearest grid sixteenth, in ms (+ = late). */
  offsetMs: number;
  /** 0..1: how tightly the onsets sit around the grid (1 = all on it). */
  fit: number;
  /**
   * on-grid: written parts can sit on the song's beats. shifted: on the grid once moved by
   * offsetMs. free: it does not follow the song tempo, so parts must follow `beats` instead.
   */
  verdict: 'on-grid' | 'shifted' | 'free';
}

/**
 * One stretch of the span judged by itself. Recordings can follow the song's grid in one clip and
 * not in the next one of the same track, so the writers ask per region, not per track.
 */
export interface ListenRegion {
  start: Beats;
  end: Beats;
  grid: ListenGrid;
}

export interface ListenKey {
  tonic: PitchClass;
  /** 'major', 'minor', 'phrygian dominant', … or 'unclear' when no scale fits well. */
  scale: string;
  /** 0..1 */
  confidence: number;
  /** The pitch classes actually played, strongest first (never more than 12). */
  pitchClasses: PitchClass[];
}

export interface ListenBar {
  /** 1-based, on the song's grid. */
  bar: number;
  start: Beats;
  level: Loudness;
  /** RMS of the bar in dBFS (FLOOR_DB of analysis.ts for digital silence). */
  levelDb: number;
  /** The lowest strong pitch of the bar as a MIDI note (what a bass would play); null when silent or unclear. */
  root: number | null;
  /** Root changes inside the bar, each from its song beat on; empty when the bar has one root. */
  roots: { beat: Beats; midi: number }[];
  /** Onsets in the bar, in song beats. */
  onsets: Beats[];
}

export interface ListenNote {
  /** Song beats. */
  beat: Beats;
  length: Beats;
  /** MIDI note of the lowest strong pitch in the segment. */
  midi: number;
  /** 0..1 */
  confidence: number;
}

/** One note as it was played: a pick stroke, or a change of pitch without one. */
export interface ListenRiffNote {
  /** Song beats. */
  beat: Beats;
  length: Beats;
  /** MIDI note of the lowest strong pitch. */
  midi: number;
  /** 0..1: the stroke against the strong ones of the recording; 0 for a change without a stroke. */
  strength: number;
  /** RMS of its beginning in dBFS. */
  db: number;
}

export interface ListenData {
  /** The analysed span in song beats. */
  start: Beats;
  end: Beats;
  tempo: number;
  timeSig: [number, number];
  noiseFloorDb: number;
  /** The reading of the whole span. The writers use `regions`, which judges each stretch by itself. */
  grid: ListenGrid;
  /**
   * The span cut at the clip edges, in song order, each with its own grid reading (touching clips
   * that continue one file are one region). Covers every stretch that holds audio; never empty
   * when there is audio. No cuts inside a clip: timing wanders without a clear turning point.
   */
  regions: ListenRegion[];
  /** Beat times the audio itself suggests, in song beats (the grid's own beats when it is on it). */
  beats: Beats[];
  /** Cents the playing sits above (+) or below (-) A = 440 Hz tuning. */
  tuningCents: number;
  key: ListenKey;
  bars: ListenBar[];
  /** Silences of at least one beat inside the span (song beats). */
  pauses: { start: Beats; end: Beats }[];
  /** Stretches where the playing stays alike; a new one starts where level or density changes clearly. */
  sections: { start: Beats; end: Beats; level: Loudness }[];
  /** Every onset with its strength 0..1. */
  onsets: { beat: Beats; strength: number }[];
  /** The root line: the lowest strong pitch over time. */
  notes: ListenNote[];
  /** The playing note by note, only when it was asked for (it takes as long as all the rest). */
  riff?: ListenRiffNote[];
}

export interface ListenResult {
  /** The same facts as compact text, a line per bar: what the agent reads. */
  text: string;
  data: ListenData;
}
