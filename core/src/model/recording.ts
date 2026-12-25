// Turning a finished recording into clips and takes (the take rules of docs/design-decisions.md,
// with the pre-roll and the loop passes). Pure: file names in, song edits out.
import { placeClip } from './clip-core.ts';
import { newId } from './ids.ts';
import { clipEnd, findTrack } from './lookup.ts';
import { EPS, MIN_CLIP_BEATS, secondsPerBeat } from './time.ts';
import type { AudioClip, Beats, Song, Take } from './types.ts';

export interface LandingTake {
  trackId: string;
  /** Relative to the song folder: audio/x.wav */
  file: string;
  /** Beat of the file's sample 0 (earlier than `from` when the count-in pre-roll was recorded). */
  start: Beats;
  seconds: number;
  /** Where recording was asked to start (record.start `from`). */
  from: Beats;
  takeNumber: number;
  loop?: { start: Beats; end: Beats };
}

/** A final loop pass shorter than this is dropped (stop pressed just after the wrap). */
export const MIN_PASS_SECONDS = 0.1;

interface Region {
  start: Beats;
  end: Beats;
  /** One take per pass; offsets are seconds into the file at `start`. */
  offsets: number[];
  active: number;
}

function regionFor(song: Song, t: LandingTake): Region | null {
  const spb = secondsPerBeat(song.tempo);
  if (!t.loop) {
    const start = Math.max(t.start, t.from);
    const end = t.start + t.seconds / spb;
    if (end - start < MIN_CLIP_BEATS) return null;
    return { start, end, offsets: [(start - t.start) * spb], active: 0 };
  }
  const passSeconds = (t.loop.end - t.loop.start) * spb;
  if (passSeconds <= 0) return null;
  const first = (t.loop.start - t.start) * spb;
  const offsets: number[] = [];
  let lastFull = -1;
  for (let k = 0; ; k++) {
    const at = first + k * passSeconds;
    const left = t.seconds - at;
    if (left >= passSeconds - 1e-6) {
      offsets.push(at);
      lastFull = k;
    } else {
      if (left >= MIN_PASS_SECONDS) offsets.push(at);
      break;
    }
  }
  if (offsets.length === 0) return null;
  return {
    start: t.loop.start,
    end: t.loop.end,
    offsets,
    active: lastFull >= 0 ? lastFull : offsets.length - 1,
  };
}

/**
 * Lands one take: stacks onto the clip it overlaps by ≥ 50 % of the shorter one (union, new take
 * active), else becomes a new clip that overwrites what is under it. Returns the clip id, or null
 * when nothing playable was recorded.
 */
export function applyRecordedTake(song: Song, t: LandingTake): string | null {
  const region = regionFor(song, t);
  if (!region) return null;
  const track = findTrack(song, t.trackId);
  const spb = secondsPerBeat(song.tempo);
  const length = region.end - region.start;
  let best: AudioClip | null = null;
  let bestOverlap = 0;
  for (const clip of track.clips) {
    if (clip.kind !== 'audio') continue;
    const overlap = Math.min(region.end, clipEnd(clip)) - Math.max(region.start, clip.start);
    if (overlap <= EPS || overlap < 0.5 * Math.min(length, clip.length) - EPS) continue;
    if (overlap > bestOverlap) {
      best = clip;
      bestOverlap = overlap;
    }
  }
  const takes = (clipStart: Beats): Take[] =>
    region.offsets.map((offset) => ({
      id: newId('take'),
      file: t.file,
      offset: offset + (clipStart - region.start) * spb,
    }));
  if (best) {
    const start = Math.min(best.start, region.start);
    const end = Math.max(clipEnd(best), region.end);
    for (const take of best.takes) take.offset -= (best.start - start) * spb;
    best.start = start;
    best.length = end - start;
    const added = takes(start);
    best.activeTake = best.takes.length + region.active;
    best.takes.push(...added);
    // The grown clip may now reach its neighbours: it wins, like any recording.
    track.clips = track.clips.filter((c) => c !== best);
    placeClip(track, best, song.tempo);
    return best.id;
  }
  const clip: AudioClip = {
    id: newId('clip'),
    kind: 'audio',
    name: `${track.name} take ${t.takeNumber}`,
    start: region.start,
    length,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: takes(region.start),
    activeTake: region.active,
  };
  placeClip(track, clip, song.tempo);
  return clip.id;
}

/** File-name friendly: lowercase letters, digits and dashes ("track" when nothing is left). */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'track';
}

/** The `n` of a take file named `…-take-<n>-…` (`takeFileName`), else null. */
export function takeNumberOf(fileName: string): number | null {
  const m = /-take-(\d+)-/.exec(fileName);
  return m ? Number(m[1]) : null;
}

/** The highest `-take-<n>-` among the files, else 0. */
export function highestTakeNumber(fileNames: string[]): number {
  return Math.max(0, ...fileNames.map((name) => takeNumberOf(name) ?? 0));
}

/** 1 + the highest `-take-<n>-` among the files in audio/. */
export function nextTakeNumber(fileNames: string[]): number {
  return highestTakeNumber(fileNames) + 1;
}

/** `audio/<slug>-take-<n>-<stamp>.<ext>`, made unique within `taken`. */
export function takeFileName(
  trackName: string,
  takeNumber: number,
  stamp: string,
  taken: Set<string>,
  ext = 'wav',
): string {
  const base = `audio/${slugify(trackName)}-take-${takeNumber}-${stamp}`;
  let file = `${base}.${ext}`;
  for (let n = 2; taken.has(file); n++) file = `${base}-${n}.${ext}`;
  taken.add(file);
  return file;
}
