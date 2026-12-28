// Test support for the hearing: a song folder with made recordings on one audio track, and the
// call to `listen` on it. Only tests import this.
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { makeTempDir } from '../../test/helpers.ts';
import { createSong } from '../model/song-factory.ts';
import type { AudioClip, Song } from '../model/types.ts';
import { listen } from './listen.ts';
import type { ListenResult } from './listen-types.ts';
import { writeFloatWav, writePcm24Wav } from './listen-synth.ts';

export interface MadeClip {
  /** Mono samples of the file (the whole file, not only what the clip plays). */
  sound: Float32Array;
  /** Song beat the clip starts at. */
  start: number;
  /** Seconds into the file at the clip start (default 0). */
  offset?: number;
  /** Clip length in beats (default: the whole file from `offset`). */
  length?: number;
  /** File sample rate (default 48 kHz). */
  rate?: number;
  format?: 'float' | 'pcm24';
  /** Extra takes before the sounding one (the clip's activeTake points at the made sound). */
  otherTakes?: Float32Array[];
}

export interface Made {
  song: Song;
  songDir: string;
  trackId: string;
  clipIds: string[];
  cleanup(): Promise<void>;
}

let fileNo = 0;

export async function makeSong(
  tempo: number,
  clips: MadeClip[],
  timeSig: [number, number] = [4, 4],
): Promise<Made> {
  const songDir = await makeTempDir('listen');
  await mkdir(join(songDir, 'audio'), { recursive: true });
  const song = createSong('Made');
  song.tempo = tempo;
  song.timeSig = timeSig;
  const track = song.tracks[0]!;
  track.clips = [];
  for (const c of clips) {
    const rate = c.rate ?? 48000;
    const takes = [];
    for (const sound of [...(c.otherTakes ?? []), c.sound]) {
      const file = `audio/made-${++fileNo}.wav`;
      if (c.format === 'pcm24') await writePcm24Wav(join(songDir, file), [sound], rate);
      else await writeFloatWav(join(songDir, file), [sound], rate);
      takes.push({ id: `take-${fileNo}`, file, offset: c.offset ?? 0 });
    }
    const seconds = c.sound.length / rate - (c.offset ?? 0);
    const clip: AudioClip = {
      id: `clip-${fileNo}`,
      kind: 'audio',
      name: `Made ${fileNo}`,
      start: c.start,
      length: c.length ?? (seconds * tempo) / 60,
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
      takes,
      activeTake: takes.length - 1,
    };
    track.clips.push(clip);
  }
  return {
    song,
    songDir,
    trackId: track.id,
    clipIds: track.clips.map((c) => c.id),
    cleanup: () => rm(songDir, { recursive: true, force: true }),
  };
}

/** Makes the song, hears its first track (or the given span), cleans up. */
export async function hear(
  tempo: number,
  clips: MadeClip[],
  opts: {
    timeSig?: [number, number];
    start?: number;
    end?: number;
    timeoutMs?: number;
    riff?: boolean;
  } = {},
): Promise<ListenResult> {
  const made = await makeSong(tempo, clips, opts.timeSig);
  try {
    return await listen({
      song: made.song,
      songDir: made.songDir,
      trackId: made.trackId,
      ...(opts.start !== undefined ? { start: opts.start } : {}),
      ...(opts.end !== undefined ? { end: opts.end } : {}),
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.riff ? { riff: true } : {}),
    });
  } finally {
    await made.cleanup();
  }
}

/** Eighth notes of one pitch (or chord) over [from, to) beats, each `fill` of an eighth long. */
export function eighths(
  midi: number | number[],
  from: number,
  to: number,
  fill = 0.9,
): { beat: number; length: number; midi: number | number[] }[] {
  const out = [];
  for (let b = from; b < to - 1e-9; b += 0.5) out.push({ beat: b, length: 0.5 * fill, midi });
  return out;
}
