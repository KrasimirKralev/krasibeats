// The song the window tests open: four tracks of an invented song (fixture-song.json: clip layout,
// waveform shapes and drum hits made by a seeded generator) plus a sung vocal track with takes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultParams } from '../../core/src/model/effects.ts';
import type {
  AudioClip,
  Clip,
  DrumClip,
  DrumId,
  Effect,
  EffectType,
  Song,
  Track,
  TrackColor,
  TrackSession,
} from '../../core/src/model/types.ts';

interface DesignClip {
  id: number;
  start: number;
  end: number;
  name: string;
}
interface DesignTrack {
  id: number;
  name: string;
  colour: TrackColor;
  clips: DesignClip[];
  peaks?: number[];
  notes?: [number, number, boolean][];
}
interface Design {
  bars: [number, number];
  width: number;
  tracks: DesignTrack[];
}

const design = JSON.parse(
  readFileSync(fileURLToPath(new URL('fixture-song.json', import.meta.url)), 'utf8'),
) as Design;

export const FIRST_BAR = design.bars[0];
export const BAR_COUNT = design.bars[1] - design.bars[0];
export const PEAK_WIDTH = design.width;

/** The seeded generator behind the sung vocal take. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function vocalPeaks(seed = 7): number[] {
  const r = rng(seed);
  const out: number[] = [];
  for (let i = 0; i < PEAK_WIDTH; i++) {
    const bar = FIRST_BAR + (i / PEAK_WIDTH) * BAR_COUNT;
    const inBar = bar - Math.floor(bar);
    const sung = inBar > 0.06 && inBar < 0.8;
    out.push(
      sung
        ? Math.min(1, (0.45 + 0.4 * Math.abs(Math.sin(i * 0.19))) * (0.7 + 0.3 * r()))
        : 0.03 * r(),
    );
  }
  return out;
}

const ROW_DRUM: Record<number, DrumId> = { 0: 'hatClosed', 1: 'snare', 2: 'kick' };

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function fx(id: string, type: EffectType, on = true): Effect {
  return { id, type, on, params: defaultParams(type) };
}

/** Song-wide amplitude (0..1) per picture column, by track id; used to draw synthetic peaks. */
export const lanePeaks = new Map<string, number[]>();

export function makeSong(): Song {
  const tracks: Track[] = [];
  const session: Record<string, TrackSession> = {};
  const all: DesignTrack[] = [
    ...design.tracks,
    {
      id: 99,
      name: 'VOCALS',
      colour: 'yellow',
      clips: [{ id: 990, start: 80, end: 96, name: 'VOCALS TAKE 3' }],
    },
  ];
  const volumes: Record<string, number> = {
    RHYTHM: -10.5,
    DOUBLE: -9.6,
    LEAD: -4,
    DRUMS: -9.1,
    VOCALS: -6,
  };
  const pans: Record<string, number> = { RHYTHM: 1, DOUBLE: -1 };
  const inserts: Record<string, EffectType[]> = {
    RHYTHM: ['gate', 'eq', 'compressor'],
    DOUBLE: ['eq'],
    LEAD: ['eq', 'delay'],
    DRUMS: ['compressor'],
    VOCALS: ['eq', 'compressor', 'delay'],
  };
  for (const t of all) {
    const id = `t${t.id}`;
    const kind = t.notes ? 'drums' : 'audio';
    const clips: Clip[] = t.clips.map((c) => {
      const cid = `c${c.id}`;
      if (kind === 'drums') {
        const notes = (t.notes ?? [])
          .filter(([beat]) => beat >= c.start && beat < c.end)
          .map(([beat, row, crash], i) => ({
            id: `${cid}n${i}`,
            beat: Math.round((beat - c.start) * 1000) / 1000,
            drum: crash ? ('crash' as const) : (ROW_DRUM[row] ?? 'kick'),
            velocity: 100,
          }));
        const clip: DrumClip = {
          id: cid,
          kind: 'drums',
          name: c.name,
          start: c.start,
          length: c.end - c.start,
          notes,
        };
        return clip;
      }
      const takeCount = t.name === 'VOCALS' ? 3 : 1;
      const clip: AudioClip = {
        id: cid,
        kind: 'audio',
        name: c.name,
        start: c.start,
        length: Math.round((c.end - c.start) * 1000) / 1000,
        gain: 0,
        fadeIn: 0,
        fadeOut: 0,
        takes: Array.from({ length: takeCount }, (_, k) => ({
          id: `${cid}k${k}`,
          file: `audio/${slug(c.name)}-${c.id}${takeCount > 1 ? `-take${k + 1}` : ''}.wav`,
          offset: 0,
        })),
        activeTake: takeCount - 1,
      };
      return clip;
    });
    tracks.push({
      id,
      name: t.name,
      kind,
      color: t.colour,
      volume: volumes[t.name] ?? 0,
      pan: pans[t.name] ?? 0,
      reverbSend: t.name === 'VOCALS' ? -12 : -60,
      effects: (inserts[t.name] ?? []).map((type, i) => fx(`${id}fx${i}`, type)),
      clips,
    });
    const input =
      t.name === 'RHYTHM'
        ? 'in1'
        : t.name === 'VOCALS'
          ? 'in2'
          : kind === 'drums'
            ? 'midi'
            : 'none';
    const armed = t.name === 'VOCALS';
    session[id] = { input, armed, monitor: armed, mute: false, solo: false };
    lanePeaks.set(id, t.peaks ?? (t.name === 'VOCALS' ? vocalPeaks() : []));
  }
  return {
    format: 'krasibeats-song',
    version: 1,
    id: 'song-guitar-test',
    name: 'Guitar-Test',
    tempo: 120,
    timeSig: [4, 4],
    sampleRate: 48000,
    tracks,
    groups: [],
    reverb: { volume: -12, effects: [fx('rvb', 'reverb')] },
    master: { volume: -0.8, effects: [fx('lim', 'limiter')] },
    markers: [],
    session: {
      loop: { on: true, start: 120, end: 128 },
      click: true,
      countInBars: 1,
      tracks: session,
      groups: {},
    },
  };
}

/** Amplitude 0..1 of a track at a song beat, from the peak columns. */
export function amplitudeAt(trackId: string, beat: number): number {
  const peaks = lanePeaks.get(trackId);
  if (!peaks || peaks.length === 0) return 0;
  const col = Math.floor(((beat / 4 + 1 - FIRST_BAR) / BAR_COUNT) * PEAK_WIDTH);
  if (col < 0 || col >= peaks.length) return 0.05;
  return peaks[col] ?? 0;
}
