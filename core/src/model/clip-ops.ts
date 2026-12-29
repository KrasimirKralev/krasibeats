// Clip commands (docs/api.md) as functions on a draft song. They throw UserError and never touch
// disk.
import { UserError } from '../errors.ts';
import {
  canSplitAt,
  clipSeconds,
  copyClip,
  neighbours,
  placeClip,
  setClipEnd,
  setClipStart,
  splitClipAt,
} from './clip-core.ts';
import { newId } from './ids.ts';
import { checkTakeFile } from './paths.ts';
import {
  assertKindFits,
  clipEnd,
  findAudioClip,
  findClip,
  findClips,
  findTrack,
} from './lookup.ts';
import { EPS, MIN_CLIP_BEATS, secondsPerBeat } from './time.ts';
import { DRUM_IDS } from './types.ts';
import type { AudioClip, Clip, DrumId, Song, Track } from './types.ts';

/**
 * The clips to move or copy with the track each goes to, in time order, and how far they go: the
 * group keeps its shape and stops at the song start. `rows` counts tracks down (negative: up).
 */
function planMove(
  song: Song,
  clipIds: string[],
  delta: number,
  toTrackId: string | undefined,
  rows: number,
): { goes: { clip: Clip; from: Track; to: Track }[]; shift: number } {
  if (toTrackId !== undefined && rows !== 0)
    throw new UserError('Give toTrackId or rows, not both');
  const goes = findClips(song, clipIds)
    .map(({ clip, track }) => {
      const to =
        toTrackId === undefined
          ? song.tracks[song.tracks.indexOf(track) + rows]
          : findTrack(song, toTrackId);
      if (!to) {
        const far = Math.abs(rows) === 1 ? '1 track' : `${Math.abs(rows)} tracks`;
        const way = rows > 0 ? 'down' : 'up';
        throw new UserError(`${clip.name} cannot go ${far} ${way}: the song has no track there`);
      }
      assertKindFits(clip, to);
      return { clip, from: track, to };
    })
    .sort((a, b) => a.clip.start - b.clip.start);
  const earliest = Math.min(...goes.map(({ clip }) => clip.start));
  return { goes, shift: Math.max(delta, -earliest) || 0 }; // `|| 0`: a clip at the start gives -0
}

/** Returns how far the clips really moved: less than `delta` when the song start held them back. */
export function moveClips(
  song: Song,
  clipIds: string[],
  delta: number,
  toTrackId?: string,
  rows = 0,
): number {
  const { goes, shift } = planMove(song, clipIds, delta, toTrackId, rows);
  // All of them leave first: one that lands where another was must not cut it.
  for (const { clip, from } of goes) from.clips = from.clips.filter((c) => c !== clip);
  for (const { clip, to } of goes) {
    clip.start += shift;
    placeClip(to, clip, song.tempo);
  }
  return shift;
}

/** As `moveClips`, but the clips stay and copies go; `created` is in time order. */
export function copyClips(
  song: Song,
  clipIds: string[],
  delta: number,
  toTrackId?: string,
  rows = 0,
): { moved: number; created: string[] } {
  const { goes, shift } = planMove(song, clipIds, delta, toTrackId, rows);
  // Copied before the first one lands: it may lie over a clip that is still to be copied.
  const copies = goes.map(({ clip, to }) => ({ copy: copyClip(clip), to }));
  for (const { copy, to } of copies) {
    copy.start += shift;
    placeClip(to, copy, song.tempo);
  }
  return { moved: shift, created: copies.map(({ copy }) => copy.id) };
}

export function trimClip(song: Song, clipId: string, edge: 'start' | 'end', to: number): void {
  const { track, clip } = findClip(song, clipId);
  const { prev, next } = neighbours(track, clip);
  // A clip already under one tick (after a tempo change) has no room: it stays as it is.
  if (edge === 'start') {
    const low = Math.max(0, prev ? clipEnd(prev) : 0);
    const high = clipEnd(clip) - MIN_CLIP_BEATS;
    if (high >= low) setClipStart(clip, Math.min(high, Math.max(low, to)), song.tempo);
  } else {
    const low = clip.start + MIN_CLIP_BEATS;
    const high = next ? next.start : Infinity;
    if (high >= low) setClipEnd(clip, Math.min(high, Math.max(low, to)), song.tempo);
  }
}

/** Splits the chosen clips (default: all) that lie under `at`; returns the new right parts. */
export function splitClips(
  song: Song,
  at: number,
  clipIds?: string[],
  trackIds?: string[],
): string[] {
  let candidates: { track: Track; clip: Clip }[];
  if (clipIds) {
    candidates = findClips(song, clipIds);
  } else {
    const tracks = trackIds ? trackIds.map((id) => findTrack(song, id)) : song.tracks;
    candidates = tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })));
  }
  const under = candidates.filter((ref) => canSplitAt(ref.clip, at));
  if (under.length === 0) throw new UserError(`No clip at beat ${at} to split`);
  const created: string[] = [];
  for (const { track, clip } of under) {
    const right = splitClipAt(clip, at, song.tempo);
    track.clips.push(right);
    track.clips.sort((a, b) => a.start - b.start);
    created.push(right.id);
  }
  return created;
}

/**
 * Copies land right after the end of the last chosen clip, keeping their spacing; `count` copies
 * of the whole selection go end to end. Returns the new ids in timeline order.
 */
export function duplicateClips(song: Song, clipIds: string[], count = 1): string[] {
  const refs = findClips(song, clipIds).sort((a, b) => a.clip.start - b.clip.start);
  const first = Math.min(...refs.map((r) => r.clip.start));
  const span = Math.max(...refs.map((r) => clipEnd(r.clip))) - first;
  const created: string[] = [];
  for (let k = 1; k <= count; k++) {
    for (const { track, clip } of refs) {
      const copy = copyClip(clip);
      copy.start = clip.start + k * span;
      placeClip(track, copy, song.tempo);
      created.push(copy.id);
    }
  }
  return created;
}

export function deleteClips(song: Song, clipIds: string[]): void {
  for (const { track, clip } of findClips(song, clipIds)) {
    track.clips = track.clips.filter((c) => c !== clip);
  }
}

export interface JoinPlan {
  track: Track;
  clips: Clip[];
}

/** Clips to join: two or more, one track, in time order. */
export function planJoin(song: Song, clipIds: string[]): JoinPlan {
  if (clipIds.length < 2) throw new UserError('Pick at least two clips to join');
  const refs = findClips(song, clipIds);
  const track = refs[0]!.track;
  if (refs.some((r) => r.track !== track))
    throw new UserError('Clips to join must be on one track');
  const clips = refs.map((r) => r.clip).sort((a, b) => a.start - b.start);
  const from = clips[0]!.start;
  const to = clipEnd(clips[clips.length - 1]!);
  const between = track.clips.find(
    (c) => !clips.includes(c) && c.start < to - EPS && clipEnd(c) > from + EPS,
  );
  if (between) {
    throw new UserError(
      `Another clip lies between the clips to join (${between.name}); select it too`,
    );
  }
  return { track, clips };
}

function sameAudio(a: AudioClip, b: AudioClip, index: number, tempo: number): boolean {
  const ta = a.takes[index];
  const tb = b.takes[index];
  if (!ta || !tb || ta.file !== tb.file) return false;
  return Math.abs(ta.offset + clipSeconds(a, tempo) - tb.offset) < 1e-6;
}

/** The clips touch and play one file continuously (same gain, no inner fades). */
function mergeable(song: Song, clips: AudioClip[]): boolean {
  for (let i = 1; i < clips.length; i++) {
    const a = clips[i - 1]!;
    const b = clips[i]!;
    if (Math.abs(b.start - clipEnd(a)) > EPS) return false;
    if (a.gain !== b.gain || a.fadeOut > 0 || b.fadeIn > 0) return false;
    const ta = a.takes[a.activeTake];
    const tb = b.takes[b.activeTake];
    if (!ta || !tb || ta.file !== tb.file) return false;
    if (Math.abs(ta.offset + clipSeconds(a, song.tempo) - tb.offset) >= 1e-6) return false;
  }
  return true;
}

/** Pieces of one multi-take clip: every take index plays on across all of them. */
function keepsEveryTake(song: Song, clips: AudioClip[]): boolean {
  const head = clips[0]!;
  return (
    clips.every((c) => c.takes.length === head.takes.length && c.activeTake === head.activeTake) &&
    head.takes.every((_, i) =>
      clips.every((c, k) => k === 0 || sameAudio(clips[k - 1]!, c, i, song.tempo)),
    )
  );
}

/**
 * The takes a join leaves out, per clip: every take but the playing one, unless the clips are
 * pieces of one multi-take clip that merge back. The files stay on disk; undo brings them back.
 * For the window to warn before it joins; `clip.join` returns the total as `droppedTakes`.
 */
export function takesLostByJoin(
  song: Song,
  clipIds: string[],
): { clipId: string; name: string; lost: number }[] {
  const plan = planJoin(song, clipIds);
  if (plan.clips[0]!.kind !== 'audio') return [];
  const clips = plan.clips as AudioClip[];
  if (mergeable(song, clips) && keepsEveryTake(song, clips)) return [];
  return clips
    .filter((c) => c.takes.length > 1)
    .map((c) => ({ clipId: c.id, name: c.name, lost: c.takes.length - 1 }));
}

/**
 * Joins without new audio when the clips touch and play one file continuously (same gain, no
 * inner fades). Returns the joined clip id, or null when the audio has to be consolidated.
 */
export function mergeJoin(song: Song, plan: JoinPlan): string | null {
  const { track } = plan;
  const first = plan.clips[0]!;
  const lastClip = plan.clips[plan.clips.length - 1]!;
  if (first.kind === 'drums') {
    const notes = plan.clips.flatMap((c) =>
      c.kind === 'drums'
        ? c.notes.map((n) => ({ ...n, beat: n.beat + c.start - first.start }))
        : [],
    );
    first.notes = notes;
    first.length = clipEnd(lastClip) - first.start;
    track.clips = track.clips.filter((c) => c === first || !plan.clips.includes(c));
    return first.id;
  }
  const clips = plan.clips as AudioClip[];
  if (!mergeable(song, clips)) return null;
  const head = clips[0]!;
  const tail = clips[clips.length - 1]!;
  // Pieces of one multi-take clip keep every take; otherwise only the audio that plays survives.
  if (!keepsEveryTake(song, clips)) {
    head.takes = [head.takes[head.activeTake]!];
    head.activeTake = 0;
  }
  head.fadeOut = tail.fadeOut;
  head.length = clipEnd(tail) - head.start;
  track.clips = track.clips.filter((c) => c === head || !plan.clips.includes(c));
  return head.id;
}

/** Replaces the joined clips with one clip playing the consolidated file from its start. */
export function consolidatedJoin(song: Song, plan: JoinPlan, file: string): string {
  const clips = plan.clips as AudioClip[];
  const head = clips[0]!;
  const tail = clips[clips.length - 1]!;
  const joined: AudioClip = {
    id: head.id,
    kind: 'audio',
    name: head.name,
    start: head.start,
    length: clipEnd(tail) - head.start,
    gain: 0,
    fadeIn: head.fadeIn,
    fadeOut: tail.fadeOut,
    takes: [{ id: newId('take'), file, offset: 0 }],
    activeTake: 0,
  };
  plan.track.clips = plan.track.clips.filter((c) => !plan.clips.includes(c));
  plan.track.clips.push(joined);
  plan.track.clips.sort((a, b) => a.start - b.start);
  return joined.id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UserError(`${what} must be a finite number`);
  }
  return value || 0;
}

/** Checks a clip from the clipboard and gives it fresh ids. */
export function sanitizePastedClip(raw: unknown, index: number): Clip {
  const where = `clips[${index}]`;
  if (!isRecord(raw)) throw new UserError(`${where} must be a clip`);
  const start = finite(raw.start, `${where}.start`);
  const length = finite(raw.length, `${where}.length`);
  if (start < 0) throw new UserError(`${where}.start must not be negative`);
  if (length < MIN_CLIP_BEATS) throw new UserError(`${where}.length is too short`);
  const name = typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 200) : 'Clip';
  if (raw.kind === 'audio') {
    if (!Array.isArray(raw.takes) || raw.takes.length === 0) {
      throw new UserError(`${where} needs at least one take`);
    }
    const takes = raw.takes.map((t, i) => {
      if (!isRecord(t)) throw new UserError(`${where}.takes[${i}] must be a take`);
      return {
        id: newId('take'),
        file: checkTakeFile(t.file),
        offset: finite(t.offset, `${where}.takes[${i}].offset`),
      };
    });
    const activeTake = raw.activeTake ?? 0;
    if (typeof activeTake !== 'number' || !Number.isInteger(activeTake) || !takes[activeTake]) {
      throw new UserError(`${where}.activeTake is not a take index`);
    }
    return {
      id: newId('clip'),
      kind: 'audio',
      name,
      start,
      length,
      gain: finite(raw.gain ?? 0, `${where}.gain`),
      fadeIn: Math.max(0, finite(raw.fadeIn ?? 0, `${where}.fadeIn`)),
      fadeOut: Math.max(0, finite(raw.fadeOut ?? 0, `${where}.fadeOut`)),
      takes,
      activeTake,
    };
  }
  if (raw.kind === 'drums') {
    const notes = Array.isArray(raw.notes) ? raw.notes : [];
    return {
      id: newId('clip'),
      kind: 'drums',
      name,
      start,
      length,
      notes: notes
        .map((n, i) => {
          if (!isRecord(n) || !DRUM_IDS.includes(n.drum as never)) {
            throw new UserError(`${where}.notes[${i}] is not a drum note`);
          }
          const velocity = finite(n.velocity ?? 100, `${where}.notes[${i}].velocity`);
          return {
            id: newId('note'),
            beat: finite(n.beat, `${where}.notes[${i}].beat`),
            drum: n.drum as DrumId,
            velocity: Math.min(127, Math.max(1, Math.round(velocity))),
          };
        })
        .filter((n) => n.beat >= 0 && n.beat < length),
    };
  }
  throw new UserError(`${where}.kind must be audio or drums`);
}

/** Pastes clipboard clips (starts relative to 0) at `at` on one track, overwriting. */
export function pasteClips(song: Song, rawClips: unknown[], trackId: string, at: number): string[] {
  const track = findTrack(song, trackId);
  const clips = rawClips.map((raw, i) => sanitizePastedClip(raw, i));
  for (const clip of clips) assertKindFits(clip, track);
  const created: string[] = [];
  for (const clip of clips.sort((a, b) => a.start - b.start)) {
    clip.start += at;
    placeClip(track, clip, song.tempo);
    created.push(clip.id);
  }
  return created;
}

export function setTake(song: Song, clipId: string, take: number): void {
  const { clip } = findAudioClip(song, clipId);
  if (!clip.takes[take]) throw new UserError(`Clip ${clip.name} has no take ${take + 1}`);
  clip.activeTake = take;
}

/** The same take plays on; when it is the one that goes, the take that gets its place plays. */
export function removeTake(song: Song, clipId: string, take: number): void {
  const { clip } = findAudioClip(song, clipId);
  if (!clip.takes[take]) throw new UserError(`Clip ${clip.name} has no take ${take + 1}`);
  if (clip.takes.length === 1) {
    throw new UserError(`${clip.name} has only this take: delete the clip instead`);
  }
  clip.takes.splice(take, 1);
  if (take < clip.activeTake) clip.activeTake -= 1;
  clip.activeTake = Math.min(clip.activeTake, clip.takes.length - 1);
}

export function setClipGain(song: Song, clipId: string, db: number): void {
  findAudioClip(song, clipId).clip.gain = db;
}

export function setClipFades(song: Song, clipId: string, fadeIn?: number, fadeOut?: number): void {
  const { clip } = findAudioClip(song, clipId);
  const total = clip.length * secondsPerBeat(song.tempo);
  if (fadeIn !== undefined) clip.fadeIn = Math.min(fadeIn, total);
  if (fadeOut !== undefined) clip.fadeOut = Math.min(fadeOut, total - clip.fadeIn);
  clip.fadeOut = Math.min(clip.fadeOut, total - clip.fadeIn);
}

export function renameClip(song: Song, clipId: string, name: string): void {
  findClip(song, clipId).clip.name = name;
}
