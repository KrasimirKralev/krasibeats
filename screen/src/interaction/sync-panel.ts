// The words of the sync panel (CHECK SYNC… in an audio track's menu). The
// verdict is the core's (sync.check, docs/api.md): the window never judges by a
// threshold of its own, it only says the core's answer in words.
import type { SyncFixResult, SyncReading } from '../api/types.ts';

const msWords = (offsetMs: number): string => {
  const ms = Math.round(Math.abs(offsetMs));
  if (ms === 0) return 'ON THE BEAT';
  return `${ms} MS ${offsetMs > 0 ? 'LATE' : 'EARLY'}`;
};

/** The verdict as the row's tag says it: IN SYNC, 23 MS LATE, 42 MS EARLY, UNSURE, DRIFTS. */
export function syncWords(r: SyncReading): string {
  switch (r.verdict) {
    case 'in-sync':
      return 'IN SYNC';
    case 'unsure':
      return 'UNSURE';
    case 'drifts':
      return 'DRIFTS';
    default:
      return msWords(r.offsetMs);
  }
}

/**
 * The small words beside the tag: how far an in-sync row still is, or the one plain line that says
 * why an UNSURE or DRIFTS row offers no FIX. Late and early say it all in the tag.
 */
export function syncNote(r: SyncReading): string | null {
  switch (r.verdict) {
    case 'in-sync':
      return msWords(r.offsetMs);
    case 'unsure':
      return 'The measure is not sure enough to move it, so it stays where it is.';
    case 'drifts':
      return `It slips ${Math.round(Math.abs(r.driftMs))} ms from its start to its end: one move cannot line it up, so it stays.`;
    default:
      return null;
  }
}

/** What a reading is against: another recording (exact), drum notes or the grid (rough). */
export type RefKind = 'audio' | 'drums' | 'grid';

/**
 * Only a late or early recording gets a FIX: sync.fix would skip every other one. Only against
 * another recording: against the beats chords read up to 30 ms late, against drum notes up to
 * 15 ms, so the core moves nothing on those readings.
 */
export function needsFix(r: SyncReading, against: RefKind): boolean {
  return against === 'audio' && (r.verdict === 'late' || r.verdict === 'early');
}

const moveWords = (ms: number) => `${Math.round(Math.abs(ms))} ms ${ms < 0 ? 'earlier' : 'later'}`;

/**
 * What a FIX did, said under the rows: each clip moved with how far and which way, the undo key,
 * and each clip left where it was with the core's own reason.
 */
export function fixLine(result: SyncFixResult, nameOf: (clipId: string) => string): string {
  const { moved, skipped } = result;
  const each = moved.map((m) => `${nameOf(m.clipId)} ${moveWords(m.ms)}`);
  const head =
    moved.length === 0
      ? 'Nothing moved'
      : moved.length === 1
        ? `Moved ${each[0]} · CTRL+Z undoes it`
        : `Moved ${moved.length} clips: ${each.join(', ')} · CTRL+Z undoes it`;
  if (skipped.length === 0) return head;
  const left = skipped.map((s) => `${nameOf(s.clipId)}, ${s.why}`).join('; ');
  return `${head}. Left as it was: ${left}`;
}

interface RefTrack {
  id: string;
  name: string;
  kind: 'audio' | 'drums';
  clips: readonly { kind: string; notes?: readonly unknown[] }[];
}

const hasNotes = (t: RefTrack) =>
  t.kind === 'drums' && t.clips.some((c) => c.kind === 'drums' && (c.notes?.length ?? 0) > 0);
const hasAudio = (t: RefTrack) => t.kind === 'audio' && t.clips.some((c) => c.kind === 'audio');

/** The words that mark a rough reference in AGAINST. */
export const ROUGH = '(ROUGH, NO FIX)';

/**
 * What AGAINST offers for a track: the other audio tracks with a recording, top to bottom (an
 * exact reading, so FIX works), then drum tracks with notes, then THE GRID (rough: no FIX). Never
 * the track itself, nor one with nothing to measure against (the core refuses it).
 */
export function referenceOptions(
  tracks: readonly RefTrack[],
  trackId: string,
): { value: string; label: string; kind: RefKind }[] {
  const others = tracks.filter((t) => t.id !== trackId);
  return [
    ...others.filter(hasAudio).map((t) => ({ value: t.id, label: t.name, kind: 'audio' as const })),
    ...others
      .filter(hasNotes)
      .map((t) => ({ value: t.id, label: `${t.name} ${ROUGH}`, kind: 'drums' as const })),
    { value: 'grid', label: `THE GRID ${ROUGH}`, kind: 'grid' as const },
  ];
}

/** The first thing AGAINST offers: another recording, else the drum notes, else the grid. */
export function defaultReference(tracks: readonly RefTrack[], trackId: string): string {
  return referenceOptions(tracks, trackId)[0]!.value;
}

/**
 * What the reading is against, and what it cannot see (the core's sync limits). A rough one says
 * once why there is no FIX and what to do: pick a recording, or, with none, that FIX needs one.
 */
export function referenceLine(
  track: { name: string; kind: 'audio' | 'drums' } | undefined,
  canFix: boolean,
): string {
  const next = canFix
    ? 'Pick another recording in AGAINST to fix.'
    : 'FIX needs a second recording to line up with.';
  if (!track)
    return `Against the beats the reading is rough: chords can read up to 30 ms late. ${next} A part off by a whole step of the beat (a sixteenth, an eighth) reads as in sync.`;
  if (track.kind === 'drums')
    return `Against the drum notes on ${track.name} the reading is rough: chords can read up to 15 ms late. ${next} A part more than 200 ms off cannot be seen.`;
  return `Against the recording on ${track.name}. A part more than 200 ms off cannot be seen.`;
}
