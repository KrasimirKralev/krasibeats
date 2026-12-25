// Song comparisons for the agent battery's verdicts: a verdict is what the turn did to the song,
// never what the agent said.
import { clipEnd } from '../../core/src/model/lookup.ts';
import type { AudioClip, Clip, DrumClip, Song, Track } from '../../core/src/model/types.ts';

export const clone = <T>(value: T): T => structuredClone(value);

const close = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

/** Paths where two JSON values differ ("tracks[1].volume: -2 → -5"), at most `limit` of them. */
export function diffPaths(a: unknown, b: unknown, limit = 40): string[] {
  const out: string[] = [];
  const show = (v: unknown) => {
    const text = JSON.stringify(v);
    return text === undefined ? 'undefined' : text.length > 80 ? `${text.slice(0, 77)}…` : text;
  };
  const walk = (x: unknown, y: unknown, path: string) => {
    if (out.length >= limit) return;
    if (typeof x === 'number' && typeof y === 'number') {
      if (!close(x, y)) out.push(`${path}: ${show(x)} → ${show(y)}`);
      return;
    }
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) {
        out.push(`${path}: ${x.length} items → ${y.length} items`);
        return;
      }
      x.forEach((item, i) => walk(item, y[i], `${path}[${i}]`));
      return;
    }
    if (x && y && typeof x === 'object' && typeof y === 'object') {
      const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
      for (const key of keys) {
        walk(
          (x as Record<string, unknown>)[key],
          (y as Record<string, unknown>)[key],
          path ? `${path}.${key}` : key,
        );
      }
      return;
    }
    if (x !== y) out.push(`${path}: ${show(x)} → ${show(y)}`);
  };
  walk(a, b, '');
  return out;
}

export function trackNamed(song: Song, name: string): Track | undefined {
  return song.tracks.find((t) => t.name.toLowerCase() === name.toLowerCase());
}

export function mustTrack(song: Song, name: string): Track {
  const track = trackNamed(song, name);
  if (!track) throw new Error(`no track ${name}`);
  return track;
}

/** The song without its session part (session settings are never undone, by design). */
export function withoutSession(song: Song): Omit<Song, 'session'> {
  const { session: _session, ...rest } = song;
  return rest;
}

/** Every (file, offset) take in the song, as "file@offset" strings with repeats. */
export function takeKeys(song: Song): string[] {
  const keys: string[] = [];
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      if (clip.kind !== 'audio') continue;
      for (const take of clip.takes) keys.push(`${take.file}@${take.offset}`);
    }
  }
  return keys.sort();
}

export function audioFiles(song: Song): Set<string> {
  return new Set(takeKeys(song).map((k) => k.slice(0, k.lastIndexOf('@'))));
}

/** Drum hits of a track as "drum@songBeat" strings (song beats, rounded to 1/1000). */
export function drumHits(track: Track | undefined): string[] {
  const hits: string[] = [];
  for (const clip of track?.clips ?? []) {
    if (clip.kind !== 'drums') continue;
    for (const note of clip.notes) {
      // A hit past the clip end does not play.
      if (note.beat >= clip.length - 1e-9) continue;
      hits.push(`${note.drum}@${Math.round((clip.start + note.beat) * 1000) / 1000}`);
    }
  }
  return hits.sort();
}

export interface ClipShape {
  start: number;
  length: number;
  content: string;
}

/** What a clip plays, independent of its id and position (takes or drum notes). */
export function clipContent(clip: Clip): string {
  if (clip.kind === 'audio') {
    const a = clip as AudioClip;
    const take = a.takes[a.activeTake];
    return `audio ${take?.file}@${take?.offset} gain ${a.gain}`;
  }
  const d = clip as DrumClip;
  return `drums ${d.notes
    .map((n) => `${n.drum}@${n.beat}v${n.velocity}`)
    .sort()
    .join(',')}`;
}

export function clipShapes(track: Track): ClipShape[] {
  return track.clips.map((c) => ({ start: c.start, length: c.length, content: clipContent(c) }));
}

export { clipEnd };
