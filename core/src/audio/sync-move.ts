// The move of sync.fix and sync.lean: an audio clip's sound moves by a few ms and nothing else
// changes. No file is written, nothing is stretched, no other clip is touched (clip.move would
// overwrite a neighbour and stop silently at the song start, which is where most recorded clips
// begin).
import { neighbours } from '../model/clip-core.ts';
import { clipEnd } from '../model/lookup.ts';
import { EPS, MIN_CLIP_BEATS, secondsPerBeat, secondsToBeats } from '../model/time.ts';
import type { AudioClip, Track } from '../model/types.ts';

/**
 * Moves the clip's sound by `ms` (+ = later). The clip moves with it; where the song start or the
 * neighbouring clip of its track is in the way, the clip's own edge stays there instead and every
 * take starts that much further into its file, so the sound still moves by `ms`. The clip loses
 * at most `ms` at that edge. Returns false (and changes nothing) when no part of it would be left.
 */
export function shiftClipSound(track: Track, clip: AudioClip, ms: number, tempo: number): boolean {
  const delta = secondsToBeats(ms / 1000, tempo);
  const { prev, next } = neighbours(track, clip);
  const low = prev ? clipEnd(prev) : 0;
  const high = next ? next.start : Infinity;
  const start = Math.max(clip.start + delta, low);
  const end = Math.min(clipEnd(clip) + delta, high);
  // A clip can be shorter than the least one (a slower song leaves it so): whole, it may move.
  if (end - start < Math.min(MIN_CLIP_BEATS, clip.length) - EPS) return false;
  // Seconds the new start lies past where the moved clip would have started.
  const into = (start - (clip.start + delta)) * secondsPerBeat(tempo);
  for (const take of clip.takes) take.offset += into;
  clip.start = start;
  clip.length = end - start;
  const total = clip.length * secondsPerBeat(tempo);
  clip.fadeIn = Math.min(clip.fadeIn, total);
  clip.fadeOut = Math.min(clip.fadeOut, total - clip.fadeIn);
  return true;
}

/**
 * Moves the sound of several clips by the same `ms`, in the order that leaves each its room: going
 * later the last one first, going earlier the first one first. In any other order a clip would
 * stop at the old edge of a neighbour that is about to move too, and touching clips would lose
 * their ends. Returns the clips that moved; the others had no room and are as they were.
 */
export function shiftClipSounds(
  refs: { track: Track; clip: AudioClip }[],
  ms: number,
  tempo: number,
): AudioClip[] {
  const later = Math.sign(ms);
  return refs
    .toSorted((a, b) => later * (b.clip.start - a.clip.start))
    .filter(({ track, clip }) => shiftClipSound(track, clip, ms, tempo))
    .map(({ clip }) => clip);
}
