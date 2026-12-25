// `song.demo`: a song to press PLAY on before anything is recorded. No sound file ships with the
// program: the score (score.ts) is played by code (guitar.ts, the bass writer, the drum kit).
import { basename } from 'node:path';
import { writeFloatWav } from '../audio/wav.ts';
import { isUserError, UserError } from '../errors.ts';
import { log } from '../log.ts';
import { newId } from '../model/ids.ts';
import { takePath } from '../model/paths.ts';
import { createSong, makeEffect, makeTrack, tidySong } from '../model/song-factory.ts';
import { secondsPerBeat } from '../model/time.ts';
import type { AudioClip, DrumClip, Effect, Song, Track } from '../model/types.ts';
import { writeBassFiles } from '../music/bass-files.ts';
import { createSongFolder, removeNewSongFolder, writeSong } from '../store/song-store.ts';
import { playGuitar } from './guitar.ts';
import { bass, CHORUS, drums, END, picking, riff, TEMPO, tune, VERSE } from './score.ts';

const PARTS = [
  { name: 'VERSE', start: VERSE, end: CHORUS },
  { name: 'CHORUS', start: CHORUS, end: END },
];
/** The last chord dies away instead of stopping. */
const RING_OUT_SECONDS = 1.2;

interface Files {
  guitar: string;
  lead: string;
  bass: string;
}

/** One recording, cut where the chorus starts. */
function cutTake(file: string, names: string[]): AudioClip[] {
  return PARTS.map(({ start, end }, i) => ({
    id: newId('clip'),
    kind: 'audio',
    name: names[i]!,
    start,
    length: end - start,
    gain: 0,
    fadeIn: 0,
    fadeOut: end === END ? RING_OUT_SECONDS : 0,
    takes: [{ id: newId('take'), file, offset: start * secondsPerBeat(TEMPO) }],
    activeTake: 0,
  }));
}

function drumClips(names: string[]): DrumClip[] {
  const hits = drums();
  return PARTS.map(({ start, end }, i) => ({
    id: newId('clip'),
    kind: 'drums',
    name: names[i]!,
    start,
    length: end - start,
    notes: hits
      .filter((hit) => hit.beat >= start && hit.beat < end)
      .map((hit) => ({ ...hit, id: newId('note'), beat: hit.beat - start })),
  }));
}

type Mix = Pick<Track, 'color' | 'volume' | 'pan' | 'reverbSend'> & { effects?: Effect[] };

function track(name: string, mix: Mix, clips: AudioClip[] | DrumClip[]): Track {
  const kind = clips[0]!.kind;
  return { ...makeTrack(kind, name, mix.color), effects: [], ...mix, clips };
}

/** The song around the recordings. Its levels come from measuring: `demo.spec.ts` holds them. */
function demoSong(name: string, files: Files): Song {
  const eighth = 1000 * 0.5 * secondsPerBeat(TEMPO);
  const song: Song = {
    ...createSong(name),
    tempo: TEMPO,
    tracks: [
      track(
        'GUITAR',
        { color: 'orange', volume: -10.5, pan: -0.35, reverbSend: -24 },
        cutTake(files.guitar, ['Riff', 'Chords']),
      ),
      track(
        'LEAD',
        {
          color: 'yellow',
          volume: -8,
          pan: 0.35,
          reverbSend: -15,
          // Dotted eighths, the echo that fills the gaps of a tune in quarters.
          effects: [makeEffect('delay', { time: Math.round(1.5 * eighth), feedback: 25, mix: 18 })],
        },
        cutTake(files.lead, ['Picking', 'Tune']),
      ),
      track(
        'BASS',
        {
          color: 'blue',
          volume: -5.5,
          pan: 0,
          reverbSend: -60,
          effects: [makeEffect('compressor', { threshold: -24, output: 4 })],
        },
        cutTake(files.bass, ['Bass verse', 'Bass chorus']),
      ),
      track(
        'DRUMS',
        { color: 'green', volume: -5, pan: 0, reverbSend: -20 },
        drumClips(['Beat', 'Beat chorus']),
      ),
    ],
    markers: PARTS.map((part) => ({ id: newId('mark'), beat: part.start, name: part.name })),
  };
  song.session.click = false;
  song.session.loop = { on: false, start: CHORUS, end: END };
  tidySong(song);
  return song;
}

/**
 * Plays the parts, then writes the song into a new folder: `Demo Song`, `Demo Song 2`, …. When
 * that fails the folder is removed again.
 */
export async function writeDemoSong(
  songsDir: string,
  now: Date,
  write: typeof writeFloatWav = writeFloatWav,
): Promise<{ dir: string; song: Song }> {
  const { sampleRate } = createSong('');
  const take = { tempo: TEMPO, sampleRate, lengthBeats: END };
  const { ringing, muted } = riff();
  const guitar = await playGuitar({
    ...take,
    strings: [
      { tone: { highs: 1.5, toneHz: 6000 }, notes: ringing },
      { tone: { ring: 0.3, highs: 0.1, toneHz: 4000 }, notes: muted },
    ],
    amp: { biteHz: 700, drive: 18, speakerHz: 4300, peak: 0.5 },
  });
  const lead = await playGuitar({
    ...take,
    strings: [{ tone: { highs: 1.8, toneHz: 7000 }, notes: picking() }],
    amp: { biteHz: 1500, drive: 1.5, speakerHz: 5000, peak: 0.6 },
  });
  const solo = await playGuitar({
    ...take,
    strings: [{ tone: { ring: 5, highs: 1.8, toneHz: 6000 }, notes: [tune()] }],
    amp: { biteHz: 700, drive: 15, speakerHz: 3800, peak: 0.3 },
  });
  for (let i = 0; i < lead.length; i++) lead[i]! += solo[i]!;

  let dir: string | null = null;
  try {
    dir = await createSongFolder(songsDir, 'Demo Song');
    await write(takePath(dir, 'audio/guitar-demo.wav'), [guitar], sampleRate);
    await write(takePath(dir, 'audio/lead-demo.wav'), [lead], sampleRate);
    const written = await writeBassFiles({
      ...take,
      songDir: dir,
      now,
      notes: bass(),
      sound: 'pluck',
    });
    const song = demoSong(basename(dir), {
      guitar: 'audio/guitar-demo.wav',
      lead: 'audio/lead-demo.wav',
      bass: written.file,
    });
    await writeSong(dir, song);
    return { dir, song };
  } catch (error) {
    if (dir) await removeNewSongFolder(dir);
    if (isUserError(error)) throw error;
    log.error('Could not make the demo song', error);
    const full = (error as NodeJS.ErrnoException).code === 'ENOSPC';
    throw new UserError(
      `Could not make the demo song: ${
        full ? 'the disk is full' : 'the songs folder cannot be written to'
      }`,
    );
  }
}
