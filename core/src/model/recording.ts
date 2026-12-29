// Turning a finished recording into clips and takes (the take rules of docs/design-decisions.md,
// with the pre-roll and the loop passes). Pure: file names in, song edits out.
import { canSplitAt, cutForTake, placeTake, setClipStart } from './clip-core.ts';
import { newId } from './ids.ts';
import { clipEnd, findTrack } from './lookup.ts';
import { beatsPerBar, EPS, MIN_CLIP_BEATS, secondsPerBeat } from './time.ts';
import type { AudioClip, Beats, Song, Take, Track } from './types.ts';

export interface LandingTake {
  trackId: string;
  /** Relative to the song folder: audio/x.wav */
  file: string;
  /** Beat of the file's sample 0 (earlier than `from` when the count-in pre-roll was recorded). */
  start: Beats;
  seconds: number;
  /** Where recording was asked to start (record.start `from`). */
  from: Beats;
  /** Later than `from`: the first note, after waiting over an older recording (take-start.ts). */
  playedFrom?: Beats;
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
    const start = Math.max(t.start, t.playedFrom ?? t.from);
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

/** The clip a take stacks onto: the one it overlaps most, by ≥ 50 % of the shorter one. */
function clipUnder(track: Track, region: Region): AudioClip | null {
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
  return best;
}

/** What an old try leaves over is a scrap up to half a bar, and a quarter of the clip. */
export function scrapBeats(song: Song, clip: AudioClip): Beats {
  return Math.min(beatsPerBar(song.timeSig) / 2, clip.length / 4) + EPS;
}

/**
 * Cuts the part a take was played over out of the clip under it; what the clip plays before and
 * after stays as it is, in clips of its own. The end of an old try is not left over as a scrap:
 * it goes along with the new one.
 */
function cutOut(track: Track, clip: AudioClip, region: Region, song: Song): AudioClip {
  let part = clip;
  if (canSplitAt(part, region.start)) {
    part = cutForTake(part, region.start, song.tempo);
    track.clips.push(part);
  }
  const rest = clipEnd(part) - region.end;
  if (rest > scrapBeats(song, part) && canSplitAt(part, region.end)) {
    track.clips.push(cutForTake(part, region.end, song.tempo));
  }
  return part;
}

/** The second of a take's file that plays at beat 0: equal for all pieces of one recording. */
const origin = (clip: AudioClip, take: Take, spb: number) => take.offset - clip.start * spb;

/**
 * The tries that would go with the other pieces of the same section under the part (one a take
 * cut out earlier): they stay choices. A piece belongs to it when they share a take in place; a
 * copy of the section elsewhere in the song does not.
 */
function triesOfPieces(track: Track, part: AudioClip, end: Beats, spb: number): Take[] {
  const has = (takes: { clip: AudioClip; take: Take }[], clip: AudioClip, take: Take) =>
    takes.some(
      (o) =>
        o.take.file === take.file &&
        Math.abs(origin(o.clip, o.take, spb) - origin(clip, take, spb)) < 1e-6,
    );
  const own = part.takes.map((take) => ({ clip: part, take }));
  const found: { clip: AudioClip; take: Take }[] = [];
  for (const clip of track.clips) {
    if (clip.kind !== 'audio' || clip === part) continue;
    if (clip.start < part.start - EPS || clipEnd(clip) > end + EPS) continue;
    if (!clip.takes.some((take) => has(own, clip, take))) continue;
    for (const take of clip.takes) {
      if (!has([...own, ...found], clip, take)) found.push({ clip, take });
    }
  }
  return found.map(({ clip, take }) => ({
    ...take,
    offset: origin(clip, take, spb) + part.start * spb,
  }));
}

/**
 * Lands one take. It changes only what it was played over: there it stacks onto the clip it
 * overlaps by ≥ 50 % of the shorter one (new take active), else it becomes a new clip that
 * overwrites what is under it. Returns the clip id, or null when nothing playable was recorded.
 */
export function applyRecordedTake(song: Song, t: LandingTake): string | null {
  const region = regionFor(song, t);
  if (!region) return null;
  const track = findTrack(song, t.trackId);
  const spb = secondsPerBeat(song.tempo);
  const length = region.end - region.start;
  const takes = (clipStart: Beats): Take[] =>
    region.offsets.map((offset) => ({
      id: newId('take'),
      file: t.file,
      offset: offset + (clipStart - region.start) * spb,
    }));
  const under = clipUnder(track, region);
  if (under) {
    const part = cutOut(track, under, region, song);
    if (region.start < part.start) setClipStart(part, region.start, song.tempo);
    part.length = Math.max(clipEnd(part), region.end) - part.start;
    part.takes.push(...triesOfPieces(track, part, clipEnd(part), spb));
    part.activeTake = part.takes.length + region.active;
    part.takes.push(...takes(part.start));
    // The grown clip may now reach its neighbours: it wins, like any recording.
    track.clips = track.clips.filter((c) => c !== part);
    placeTake(track, part, song.tempo);
    return part.id;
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
  placeTake(track, clip, song.tempo);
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
