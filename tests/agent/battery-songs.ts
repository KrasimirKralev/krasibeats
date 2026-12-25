// Song folders for the agent battery: small made songs with real WAV takes (synthesised plucks,
// never anybody's recordings).
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createSong,
  makeEffect,
  makeTrack,
  defaultTrackSession,
} from '../../core/src/model/song-factory.ts';
import type { AudioClip, DrumClip, DrumId, Song, Track } from '../../core/src/model/types.ts';
import { writeSong } from '../../core/src/store/song-store.ts';
import { buildWav } from '../../core/test/wav-builder.ts';

const RATE = 48000;

/** A decaying pluck on every beat (120 BPM: 0.5 s), so the take is not silence. */
function pluckWav(seconds: number, hz: number): Buffer {
  const frames = Math.round(seconds * RATE);
  const samples = new Array<number>(frames);
  for (let i = 0; i < frames; i++) {
    const t = i / RATE;
    const sinceBeat = t % 0.5;
    samples[i] = 0.3 * Math.exp(-sinceBeat * 6) * Math.sin(2 * Math.PI * hz * t);
  }
  return buildWav({ format: 'int', bits: 16, sampleRate: RATE, channels: [samples] });
}

let counter = 0;
const id = (prefix: string) => `${prefix}-bat${++counter}`;

function audioClip(name: string, start: number, length: number, files: string[]): AudioClip {
  return {
    id: id('clip'),
    kind: 'audio',
    name,
    start,
    length,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: files.map((file) => ({ id: id('take'), file, offset: 0 })),
    activeTake: files.length - 1,
  };
}

function drumClip(start: number, length: number, hits: [number, DrumId][]): DrumClip {
  return {
    id: id('clip'),
    kind: 'drums',
    name: 'DRUMS',
    start,
    length,
    notes: hits.map(([beat, drum]) => ({ id: id('note'), beat, drum, velocity: 100 })),
  };
}

function addTrack(song: Song, kind: Track['kind'], name: string, color: Track['color']): Track {
  const track = makeTrack(kind, name, color);
  song.tracks.push(track);
  song.session.tracks[track.id] = defaultTrackSession(kind === 'drums' ? 'midi' : 'in1');
  return track;
}

export type SongKind =
  | 'made'
  | 'made68'
  | 'loop'
  | 'after-drums'
  | 'after-bass'
  | 'after-tune'
  | 'after-sync'
  | 'after-consolidate';

/**
 * made: GUITAR bars 1-8 (two takes, -6 dB), VOCALS bars 5-8 (-2 dB), DRUMS empty, KEYS bars 1-4
 * (muted), AUDIO 5 empty. made68: the same in 6/8. loop: GUITAR and a drum beat in bars 1-4 only.
 */
export async function makeSongFolder(dir: string, kind: SongKind): Promise<string> {
  if (kind.startsWith('after-')) {
    await makeAfterSong(dir, kind);
    return dir;
  }
  await mkdir(join(dir, 'audio'), { recursive: true });
  const song = createSong('Battery Song');
  const [guitar, vocals, drums] = song.tracks as [Track, Track, Track];
  const files: Record<string, [number, number]> = {};
  if (kind === 'loop') {
    guitar.clips = [audioClip('GUITAR take 1', 0, 16, ['audio/guitar-1.wav'])];
    files['audio/guitar-1.wav'] = [8, 110];
    const hits: [number, DrumId][] = [];
    for (let b = 0; b < 16; b++) {
      hits.push([b, 'hatClosed']);
      if (b % 2 === 0) hits.push([b, 'kick']);
      else hits.push([b, 'snare']);
    }
    drums.clips = [drumClip(0, 16, hits)];
  } else {
    if (kind === 'made68') song.timeSig = [6, 8];
    guitar.volume = -6;
    guitar.clips = [
      audioClip('GUITAR take 2', 0, 32, ['audio/guitar-1.wav', 'audio/guitar-2.wav']),
    ];
    vocals.volume = -2;
    vocals.clips = [audioClip('VOCALS take 1', 16, 16, ['audio/vocals-1.wav'])];
    const keys = addTrack(song, 'audio', 'KEYS', 'blue');
    keys.clips = [audioClip('KEYS take 1', 0, 16, ['audio/keys-1.wav'])];
    song.session.tracks[keys.id]!.mute = true;
    addTrack(song, 'audio', 'AUDIO 5', 'pink');
    files['audio/guitar-1.wav'] = [16, 110];
    files['audio/guitar-2.wav'] = [16, 110];
    files['audio/vocals-1.wav'] = [8, 220];
    files['audio/keys-1.wav'] = [8, 330];
  }
  // Keeps the default master limiter and reverb bus: they are part of what every song has.
  song.master.effects = song.master.effects.length ? song.master.effects : [makeEffect('limiter')];
  for (const [file, [seconds, hz]] of Object.entries(files)) {
    await writeFile(join(dir, file), pluckWav(seconds, hz));
  }
  await writeSong(dir, song);
  return dir;
}

// ---- songs for the after-battery (drums, bass, hearing, sync): known ground truth ----------

/** What a made song really holds, written beside the case's results (truth.json). */
export interface SongTruth {
  kind: SongKind;
  /** The track the parts are written for. */
  sourceTrack: string;
  /** Silences in the source take, song beats [start, end). */
  pauses: { start: number; end: number }[];
  /** 1-based bars with playing, and how loud. */
  loudBars: number[];
  quietBars: number[];
  /** The pitch classes played in each bar (root and fifth of a power chord), 1-based bar. */
  barPitchClasses: Record<number, number[]>;
  /** 0 = C. */
  tonic: number | null;
  /** How far the take is tuned from A = 440 Hz. */
  tuningCents: number;
  /** after-sync: the clip whose playing is late, and by how much. */
  late?: { clip: string; ms: number };
  onTime?: { clip: string };
}

const TEMPO = 120;
const SPB = 60 / TEMPO;

interface BarSpec {
  level: 'loud' | 'quiet' | 'pause';
  /** MIDI note of the power chord's root. */
  root?: number;
}

const midiHz = (midi: number, cents: number) => 440 * 2 ** ((midi - 69) / 12) * 2 ** (cents / 1200);

/**
 * A take of power chords, one strum per beat (root, fifth, octave; four harmonics each, fast
 * decay), silent in the pause bars. `lateMs` delays every strum (the take plays late).
 */
function chordTake(bars: BarSpec[], { cents = 0, lateMs = 0 } = {}): Buffer {
  const beatsPerBar = 4;
  const seconds = bars.length * beatsPerBar * SPB;
  const frames = Math.round(seconds * RATE);
  const samples = new Float64Array(frames);
  const late = Math.round((lateMs / 1000) * RATE);
  bars.forEach((bar, b) => {
    if (bar.level === 'pause' || bar.root === undefined) return;
    const amp = bar.level === 'loud' ? 0.45 : 0.1;
    const freqs = [bar.root, bar.root + 7, bar.root + 12].map((m) => midiHz(m, cents));
    for (let beat = 0; beat < beatsPerBar; beat++) {
      const first = Math.round((b * beatsPerBar + beat) * SPB * RATE) + late;
      const count = Math.round(SPB * RATE);
      for (let i = 0; i < count && first + i < frames; i++) {
        const t = i / RATE;
        const env = Math.exp(-t * 5) * Math.min(1, i / 48);
        let v = 0;
        for (const f of freqs) {
          for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
        }
        samples[first + i]! += (amp / 6.25) * env * v;
      }
    }
  });
  return buildWav({ format: 'int', bits: 16, sampleRate: RATE, channels: [Array.from(samples)] });
}

const PC = (midi: number) => ((midi % 12) + 12) % 12;

function truthOf(kind: SongKind, bars: BarSpec[], cents: number): SongTruth {
  const pauses: { start: number; end: number }[] = [];
  bars.forEach((bar, b) => {
    if (bar.level !== 'pause') return;
    const last = pauses.at(-1);
    if (last && last.end === b * 4) last.end = (b + 1) * 4;
    else pauses.push({ start: b * 4, end: (b + 1) * 4 });
  });
  const barPitchClasses: Record<number, number[]> = {};
  bars.forEach((bar, b) => {
    if (bar.root !== undefined && bar.level !== 'pause') {
      barPitchClasses[b + 1] = [PC(bar.root), PC(bar.root + 7)];
    }
  });
  return {
    kind,
    sourceTrack: 'GUITAR',
    pauses,
    loudBars: bars.flatMap((bar, b) => (bar.level === 'loud' ? [b + 1] : [])),
    quietBars: bars.flatMap((bar, b) => (bar.level === 'quiet' ? [b + 1] : [])),
    barPitchClasses,
    tonic: null,
    tuningCents: cents,
  };
}

const E2 = 40;
const G2 = 43;
const A2 = 45;
const C2 = 36; // the low string of a guitar tuned down to C
const EB2 = 39;
const F2 = 41;

/** Bars 1-4 loud, 5-6 quiet, 7-8 silent, 9-14 loud, 15-16 quiet (E minor-ish riffs). */
const DRUM_BARS: BarSpec[] = [
  ...[E2, E2, G2, A2].map((root) => ({ level: 'loud' as const, root })),
  ...[A2, A2].map((root) => ({ level: 'quiet' as const, root })),
  { level: 'pause' },
  { level: 'pause' },
  ...[E2, E2, G2, A2, E2, G2].map((root) => ({ level: 'loud' as const, root })),
  ...[E2, E2].map((root) => ({ level: 'quiet' as const, root })),
];

/** C minor in drop C: C C Eb F, two silent bars, G F Eb C. */
const BASS_BARS: BarSpec[] = [
  ...[C2, C2, EB2, F2].map((root) => ({ level: 'loud' as const, root })),
  { level: 'pause' },
  { level: 'pause' },
  ...[G2, F2, EB2, C2].map((root) => ({ level: 'loud' as const, root })),
];

/** The notes the after-battery writes with bass.write before "change the third bass note". */
export const WRITTEN_BASS = [
  { beat: 0, length: 2, midi: C2 },
  { beat: 2, length: 2, midi: C2 },
  { beat: 4, length: 4, midi: C2 },
  { beat: 8, length: 4, midi: EB2 },
  { beat: 12, length: 4, midi: F2 },
];

async function makeAfterSong(dir: string, kind: SongKind): Promise<SongTruth> {
  await mkdir(join(dir, 'audio'), { recursive: true });
  const song = createSong('Battery After Song');
  const [guitar, , drums] = song.tracks as [Track, Track, Track];
  let truth: SongTruth;
  if (kind === 'after-drums') {
    await writeFile(join(dir, 'audio/guitar-riff.wav'), chordTake(DRUM_BARS));
    guitar.clips = [audioClip('GUITAR riff', 0, 64, ['audio/guitar-riff.wav'])];
    truth = { ...truthOf(kind, DRUM_BARS, 0), tonic: 4 };
  } else if (kind === 'after-bass' || kind === 'after-tune') {
    const cents = kind === 'after-tune' ? -25 : 0;
    await writeFile(join(dir, 'audio/guitar-dropc.wav'), chordTake(BASS_BARS, { cents }));
    guitar.clips = [audioClip('GUITAR drop C', 0, 40, ['audio/guitar-dropc.wav'])];
    truth = { ...truthOf(kind, BASS_BARS, cents), tonic: 0 };
  } else if (kind === 'after-sync') {
    // Both start at bar 2 so a clip can move earlier; GUITAR 2 plays 40 ms late.
    const bars = Array.from({ length: 7 }, (_, i) => ({
      level: 'loud' as const,
      root: [E2, G2, A2][i % 3],
    }));
    await writeFile(join(dir, 'audio/guitar-on-time.wav'), chordTake(bars));
    await writeFile(join(dir, 'audio/guitar-late.wav'), chordTake(bars, { lateMs: 40 }));
    guitar.clips = [audioClip('GUITAR on time', 4, 28, ['audio/guitar-on-time.wav'])];
    const second = addTrack(song, 'audio', 'GUITAR 2', 'blue');
    second.clips = [audioClip('GUITAR 2 late', 4, 28, ['audio/guitar-late.wav'])];
    // What the guitar plays to: a kick on every beat (a song with drums). Sync does not move a
    // clip against these notes or the grid (rough readings on chords), only against GUITAR.
    const kicks = Array.from({ length: 28 }, (_, i): [number, DrumId] => [i, 'kick']);
    drums.clips = [drumClip(4, 28, kicks)];
    truth = {
      ...truthOf(kind, bars, 0),
      late: { clip: 'GUITAR 2 late', ms: 40 },
      onTime: { clip: 'GUITAR on time' },
    };
  } else {
    // after-consolidate: three clips side by side, each its own take file.
    const parts: [string, number, number, BarSpec[]][] = [
      ['audio/guitar-a.wav', 0, 8, [E2, E2].map((root) => ({ level: 'loud', root }))],
      ['audio/guitar-b.wav', 8, 8, [G2, A2].map((root) => ({ level: 'loud', root }))],
      ['audio/guitar-c.wav', 16, 16, [E2, G2, A2, E2].map((root) => ({ level: 'loud', root }))],
    ];
    guitar.clips = [];
    for (const [file, start, length, bars] of parts) {
      await writeFile(join(dir, file), chordTake(bars));
      guitar.clips.push(audioClip(`GUITAR ${start / 4 + 1}`, start, length, [file]));
    }
    truth = truthOf(kind, [], 0);
  }
  await writeSong(dir, song);
  await writeFile(join(dir, 'truth.json'), `${JSON.stringify(truth, null, 2)}\n`);
  return truth;
}
