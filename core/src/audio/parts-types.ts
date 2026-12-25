// Shapes the bass writer and the sync check share with the window (contract:
// docs/api.md). Nothing here is saved in song.json: a written bass is a
// plain audio clip whose notes live in a file beside its WAV.
import type { Beats } from '../model/types.ts';

export interface BassNote {
  /** Beats from the clip start. */
  beat: Beats;
  length: Beats;
  /** MIDI note, 24 (C1) .. 67 (G4). */
  midi: number;
  /** 1..127, default 100. */
  velocity?: number;
}

export const BASS_SOUNDS = ['pluck', 'fuzz'] as const;
export type BassSound = (typeof BASS_SOUNDS)[number];

/** `<take file>.notes.json` beside a written bass WAV: what the WAV plays, so it can be rewritten. */
export interface BassNotesFile {
  format: 'krasibeats-bass-notes';
  version: 1;
  /** Song tempo the WAV was rendered at. */
  tempo: number;
  sound: BassSound;
  notes: BassNote[];
  /** The recording the part was written to, when it came from bass.fromTrack. */
  source?: { trackId: string; style: string };
  /**
   * Cents off A = 440 the WAV was rendered at: the guitar's tuning as the hearing measured it, so
   * the bass is in tune with it (-50..50). A file without it was rendered at A = 440.
   */
  tuningCents?: number;
}

export type SyncVerdict = 'in-sync' | 'late' | 'early' | 'drifts' | 'unsure';

/** One recording measured against the reference (the song's grid, or another track). */
export interface SyncReading {
  clipId: string;
  trackId: string;
  name: string;
  /** + = the clip plays late against the reference. */
  offsetMs: number;
  /** 0..1 */
  confidence: number;
  /** Offset at the end of the clip minus the offset at its start, in ms. */
  driftMs: number;
  verdict: SyncVerdict;
}
