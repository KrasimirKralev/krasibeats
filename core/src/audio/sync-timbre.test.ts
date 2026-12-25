// Which references sync.fix may trust, on made takes of four timbres (48 kHz, 16-bit, the
// format of a recorded take). Against the grid a chord take on the beats reads 29 ms late: the
// energy of a chord ripples at the difference of its notes (41 Hz for E2 + B2), and the ripple 46
// and 95 ms after each strum is read as more note starts. Against drum notes or another take the
// timing is read the same way on both sides; these tests show how far that holds.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLogSink } from '../log.ts';
import { createSong, makeTrack } from '../model/song-factory.ts';
import type { AudioClip, DrumClip, Song, Track } from '../model/types.ts';
import { makeTempDir } from '../../test/helpers.ts';
import type { SyncReading } from './parts-types.ts';
import { checkSync } from './sync.ts';

const RATE = 48000;
const E2 = 40;
const G2 = 43;
const A2 = 45;
let songDir: string;
let n = 0;

beforeAll(async () => {
  setLogSink(() => {});
  songDir = await makeTempDir('sync-timbre');
  await mkdir(join(songDir, 'audio'));
});
afterAll(async () => {
  await rm(songDir, { recursive: true, force: true });
  setLogSink(null);
});

const midiHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** A mono 16-bit PCM WAV, like a recorded take. */
function wav16(samples: Float64Array): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) =>
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2),
  );
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

interface Strums {
  tempo: number;
  /** MIDI notes sounding together, one list per strum. */
  chords: number[][];
  /** Strums per beat. */
  perBeat: number;
  lateMs: number;
  attackMs: number;
  /** Amplitude decay per second (exp(-decay·t)). */
  decay: number;
  harmonics: number;
  /** Each strum stops at the next one (as `chordTake`), else it rings on under it. */
  cut: boolean;
  /** tanh drive (0 = clean), like a distorted amp. */
  drive: number;
  amp: number;
}

/** Strums on the song grid, every one `lateMs` late. */
function strums(s: Strums): Buffer {
  const step = 60 / s.tempo / s.perBeat;
  const frames = Math.round(s.chords.length * step * RATE);
  const out = new Float64Array(frames);
  const late = Math.round((s.lateMs / 1000) * RATE);
  const attack = Math.max(1, Math.round((s.attackMs / 1000) * RATE));
  s.chords.forEach((chord, k) => {
    const first = Math.round(k * step * RATE) + late;
    const count = s.cut ? Math.round(step * RATE) : frames;
    const freqs = chord.map(midiHz);
    for (let i = 0; i < count && first + i < frames; i++) {
      const t = i / RATE;
      const fall = Math.exp(-t * s.decay);
      if (fall < 1e-4) break;
      const env = fall * Math.min(1, i / attack);
      let v = 0;
      for (const f of freqs) {
        for (let h = 1; h <= s.harmonics; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
      }
      out[first + i]! += s.amp * env * v;
    }
  });
  if (s.drive > 0) {
    const norm = Math.tanh(s.drive);
    for (let i = 0; i < frames; i++) out[i] = Math.tanh(s.drive * out[i]!) / norm;
  }
  return wav16(out);
}

/** `chordTake`: 7 bars of power chords E2, G2, A2, one strum per beat. */
const chordTake = (lateMs: number) =>
  strums({
    tempo: 120,
    chords: Array.from({ length: 28 }, (_, k) => {
      const root = [E2, G2, A2][Math.floor(k / 4) % 3]!;
      return [root, root + 7, root + 12];
    }),
    perBeat: 1,
    lateMs,
    attackMs: 1,
    decay: 5,
    harmonics: 4,
    cut: true,
    drive: 0,
    amp: 0.45 / 6.25,
  });

/** Bright single notes (E4-B4 with eight harmonics), eighths at 105 bpm, ringing on. */
const brightNotes = (lateMs: number) =>
  strums({
    tempo: 105,
    chords: Array.from({ length: 64 }, (_, k) => [[64, 67, 69, 71, 69, 67][k % 6]!]),
    perBeat: 2,
    lateMs,
    attackMs: 1,
    decay: 8,
    harmonics: 8,
    cut: false,
    drive: 0,
    amp: 0.15,
  });

/** Distorted power chords in drop C (C2, D#2, F2), eighths at 105 bpm, sustaining. */
const distortedChords = (lateMs: number) =>
  strums({
    tempo: 105,
    chords: Array.from({ length: 64 }, (_, k) => {
      const root = [36, 36, 39, 41][Math.floor(k / 8) % 4]!;
      return [root, root + 7, root + 12];
    }),
    perBeat: 2,
    lateMs,
    attackMs: 2,
    decay: 1.5,
    harmonics: 6,
    cut: false,
    drive: 4,
    amp: 0.12,
  });

/** Clean power chords in drop C, eighths at 105 bpm, ringing on under the next. */
const cleanDropC = (lateMs: number) =>
  strums({
    tempo: 105,
    chords: Array.from({ length: 64 }, (_, k) => {
      const root = [36, 36, 39, 41][Math.floor(k / 8) % 4]!;
      return [root, root + 7, root + 12];
    }),
    perBeat: 2,
    lateMs,
    attackMs: 2,
    decay: 3,
    harmonics: 6,
    cut: false,
    drive: 0,
    amp: 0.05,
  });

interface Timbre {
  name: string;
  make: (lateMs: number) => Buffer;
  tempo: number;
  beats: number;
  /** Strums per beat. */
  perBeat: number;
  /** The known shift tested. */
  shiftMs: number;
}

const TIMBRES: Timbre[] = [
  { name: 'battery chords', make: chordTake, tempo: 120, beats: 28, perBeat: 1, shiftMs: 40 },
  {
    name: 'bright single notes',
    make: brightNotes,
    tempo: 105,
    beats: 32,
    perBeat: 2,
    shiftMs: 30,
  },
  {
    name: 'distorted drop-C chords',
    make: distortedChords,
    tempo: 105,
    beats: 32,
    perBeat: 2,
    shiftMs: 20,
  },
  { name: 'clean drop-C chords', make: cleanDropC, tempo: 105, beats: 32, perBeat: 2, shiftMs: 20 },
];

async function audioTrack(name: string, bytes: Buffer, beats: number): Promise<Track> {
  const file = `audio/t${++n}.wav`;
  await writeFile(join(songDir, file), bytes);
  const clip: AudioClip = {
    id: `clip-${n}`,
    kind: 'audio',
    name: `${name} take`,
    start: 0,
    length: beats,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: `take-${n}`, file, offset: 0 }],
    activeTake: 0,
  };
  const t = makeTrack('audio', name, 'blue');
  t.clips = [clip];
  return t;
}

/** A drum track with a kick on every beat. */
function drumTrack(beats: number, perBeat = 1): Track {
  const t = makeTrack('drums', 'DRUMS', 'green');
  const clip: DrumClip = {
    id: `clip-drums-${++n}`,
    kind: 'drums',
    name: 'Beat',
    start: 0,
    length: beats,
    notes: Array.from({ length: beats * perBeat }, (_, i) => ({
      id: `note-${n}-${i}`,
      beat: i / perBeat,
      drum: i % 2 ? 'snare' : 'kick',
      velocity: 100,
    })),
  };
  t.clips = [clip];
  return t;
}

async function read(tempo: number, tracks: Track[], reference?: string): Promise<SyncReading> {
  const s: Song = createSong('Timbre');
  s.tempo = tempo;
  s.tracks = tracks;
  const r = await checkSync({ song: s, songDir, ...(reference ? { reference } : {}) });
  return r.clips[0]!;
}

/** Every number these tests read, printed once for the report. */
const table: string[] = [];
afterAll(() => console.log(`sync timbre readings:\n${table.join('\n')}`));
const note = (what: string, r: SyncReading, truth: number) =>
  table.push(
    `${what}: ${r.offsetMs.toFixed(1)} ms (truth ${truth}, conf ${r.confidence.toFixed(2)}, ${r.verdict})`,
  );

describe('sync.check against the grid (known defect, sync.fix skips grid readings)', () => {
  // Fails today: the battery chord take on the beats reads 29.1 ms late. Cause: the difference-
  // tone ripple of a chord (41 Hz for E2 + B2) is read as note starts 46 and 95 ms after each
  // strum. The rework: find the strums on a ripple-free envelope, then time each on its rise.
  it.fails('reads the battery chord take on the beats within 5 ms', async () => {
    const t = TIMBRES[0]!;
    const r = await read(t.tempo, [await audioTrack('GTR', t.make(0), t.beats)]);
    note('battery chords on time vs grid', r, 0);
    expect(Math.abs(r.offsetMs)).toBeLessThanOrEqual(5);
  });
});

// Against drum notes the take is read by its note starts, as against the grid, so the ripple
// bias stays: clean drop-C chords read 14.6 ms late on time (drums on every strum), distorted
// ones 6 ms; eighth notes against drums on the beats alone cannot tell (half a beat matches as
// well). That fails the 5 ms mark, so sync.fix skips drum-track readings too. Printed, not pinned.
describe('sync.check against a drum track (numbers for the report)', () => {
  for (const t of TIMBRES) {
    it(`reads ${t.name} on time and ${t.shiftMs} ms late`, async () => {
      for (const perBeat of new Set([1, t.perBeat])) {
        for (const truth of [0, t.shiftMs]) {
          const drums = drumTrack(t.beats, perBeat);
          const take = await audioTrack('GTR', t.make(truth), t.beats);
          const r = await read(t.tempo, [drums, take], drums.id);
          note(`${t.name} ${truth} ms vs drums x${perBeat}/beat`, r, truth);
        }
      }
    });
  }
});

describe('sync.check against another take', () => {
  for (const t of TIMBRES) {
    it(`reads ${t.name} ${t.shiftMs} ms late against an on-time take of the same sound`, async () => {
      const ref = await audioTrack('REF', t.make(0), t.beats);
      const take = await audioTrack('GTR', t.make(t.shiftMs), t.beats);
      const r = await read(t.tempo, [ref, take], ref.id);
      note(`${t.name} ${t.shiftMs} ms vs the same sound`, r, t.shiftMs);
      expect(Math.abs(r.offsetMs - t.shiftMs)).toBeLessThanOrEqual(5);
    });
  }

  // Two different sounds, where the two sides' errors could not cancel: still within 5 ms
  // (29.7 for 30, 20.1 for 20), because the track reading matches whole envelopes.
  it('reads chords against single notes, and clean chords against distorted ones', async () => {
    const bright = await audioTrack('REF', brightNotes(0), 32);
    const chords105 = (lateMs: number) =>
      strums({
        tempo: 105,
        chords: Array.from({ length: 64 }, (_, k) => {
          const root = [E2, G2, A2][Math.floor(k / 8) % 3]!;
          return [root, root + 7, root + 12];
        }),
        perBeat: 2,
        lateMs,
        attackMs: 1,
        decay: 5,
        harmonics: 4,
        cut: true,
        drive: 0,
        amp: 0.45 / 6.25,
      });
    const chords = await audioTrack('GTR', chords105(30), 32);
    const across = await read(105, [bright, chords], bright.id);
    note('E2-A2 chords 30 ms late vs bright notes', across, 30);
    expect(Math.abs(across.offsetMs - 30)).toBeLessThanOrEqual(5);
    const dist = await audioTrack('REF', distortedChords(0), 32);
    const clean = await audioTrack('GTR', cleanDropC(20), 32);
    const drop = await read(105, [dist, clean], dist.id);
    note('clean drop-C 20 ms late vs distorted drop-C', drop, 20);
    expect(Math.abs(drop.offsetMs - 20)).toBeLessThanOrEqual(5);
  });
});
