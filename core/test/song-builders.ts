// Small builders for model tests.
import { createSong } from '../src/model/song-factory.ts';
import type { AudioClip, DrumClip, Song, Take } from '../src/model/types.ts';

let n = 0;
const id = (p: string) => `${p}-t${++n}`;

export function audioClip(
  start: number,
  length: number,
  takes: Partial<Take>[] = [{}],
  extra: Partial<AudioClip> = {},
): AudioClip {
  return {
    id: id('clip'),
    kind: 'audio',
    name: 'Clip',
    start,
    length,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: takes.map((t) => ({ id: id('take'), file: 'audio/a.wav', offset: 0, ...t })),
    activeTake: 0,
    ...extra,
  };
}

export function drumClip(
  start: number,
  length: number,
  notes: [number, DrumClip['notes'][number]['drum']][] = [],
): DrumClip {
  return {
    id: id('clip'),
    kind: 'drums',
    name: 'DRUMS',
    start,
    length,
    notes: notes.map(([beat, drum]) => ({ id: id('note'), beat, drum, velocity: 100 })),
  };
}

/** Default song (tempo 120: one beat = 0.5 s) with the given clips on GUITAR. */
export function songWith(...clips: AudioClip[]): Song {
  const song = createSong('Test');
  song.tracks[0]!.clips = clips;
  return song;
}

export const guitar = (song: Song) => song.tracks[0]!;
export const vocals = (song: Song) => song.tracks[1]!;
export const drums = (song: Song) => song.tracks[2]!;
