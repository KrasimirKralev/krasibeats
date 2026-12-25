// clip.trim with its answer: how far the edge went and, when it stopped early, what is in the way.
import { neighbours } from './clip-core.ts';
import { trimClip } from './clip-ops.ts';
import { clipEnd, findClip } from './lookup.ts';
import { EPS, secondsPerBeat } from './time.ts';
import type { Beats, Clip, Song } from './types.ts';

export interface TrimResult {
  start: Beats;
  length: Beats;
  note?: string;
}

/** The first beat with recorded sound of the playing take: before it a clip only adds silence. */
function recordingStart(clip: Clip, tempo: number): Beats {
  const take = clip.kind === 'audio' ? clip.takes[clip.activeTake] : undefined;
  if (!take) return -Infinity;
  // A clip that already starts before its recording is left alone, only not made longer.
  return Math.min(clip.start, clip.start - take.offset / secondsPerBeat(tempo));
}

/**
 * Moves an edge as near to `to` as it can go. The start also stops where the recording starts;
 * the end does not stop where it ends, so a loop played a little short can fill its bar.
 */
export function trimWithNote(
  song: Song,
  clipId: string,
  edge: 'start' | 'end',
  to: Beats,
): TrimResult {
  const { track, clip } = findClip(song, clipId);
  const { prev, next } = neighbours(track, clip);
  const first = edge === 'start' ? recordingStart(clip, song.tempo) : -Infinity;
  trimClip(song, clipId, edge, Math.max(first, to));
  const at = edge === 'start' ? clip.start : clipEnd(clip);
  const early = edge === 'start' ? at > to + EPS : at < to - EPS;
  const result = { start: clip.start, length: clip.length };
  if (Math.abs(at - to) <= EPS) return result;
  if (!early) return { ...result, note: 'A clip cannot be shorter than this' };
  if (edge === 'end') {
    return {
      ...result,
      note: `${next?.name ?? 'The next clip'} starts here, so the clip cannot end later`,
    };
  }
  let here = 'The song starts';
  if (at <= first + EPS) here = 'The recording starts';
  else if (prev && at <= clipEnd(prev) + EPS) here = `${prev.name} ends`;
  return { ...result, note: `${here} here, so the clip cannot start earlier` };
}
