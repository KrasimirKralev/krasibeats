// Waveform overviews from GET /api/peaks: Int8 [min, max] pairs (x127) per bucket of frames.
import { authHeader } from './client.ts';

export interface Peaks {
  data: Int8Array;
  framesPerPeak: number;
  sampleRate: number;
  frames: number;
}

interface HeaderSource {
  get(name: string): string | null;
}

export function decodePeaks(buf: ArrayBuffer, headers: HeaderSource): Peaks {
  const num = (name: string, fallback: number) => {
    const v = Number(headers.get(name));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  const data = new Int8Array(buf, 0, buf.byteLength - (buf.byteLength % 2));
  const framesPerPeak = num('X-Frames-Per-Peak', 256);
  const sampleRate = num('X-Sample-Rate', 48_000);
  const frames = num('X-Frames', (data.length / 2) * framesPerPeak);
  return { data, framesPerPeak, sampleRate, frames };
}

/** Min and max (-1..1) of the audio between two file times, or null where the file has none. */
export function peakColumn(p: Peaks, fromSec: number, toSec: number): [number, number] | null {
  const buckets = p.data.length / 2;
  const perSec = p.sampleRate / p.framesPerPeak;
  let b0 = Math.floor(fromSec * perSec);
  let b1 = Math.max(b0 + 1, Math.ceil(toSec * perSec));
  if (b1 <= 0 || b0 >= buckets) return null;
  b0 = Math.max(0, b0);
  b1 = Math.min(buckets, b1);
  let lo = 127;
  let hi = -128;
  for (let b = b0; b < b1; b++) {
    const mn = p.data[2 * b] ?? 0;
    const mx = p.data[2 * b + 1] ?? 0;
    if (mn < lo) lo = mn;
    if (mx > hi) hi = mx;
  }
  return [lo / 127, hi / 127];
}

type Entry =
  { state: 'ready'; peaks: Peaks } | { state: 'loading' } | { state: 'missing'; at: number };

const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();
const RETRY_MISSING_MS = 4000;
// Bumped when the cache is cleared, so a fetch started for the previous song cannot land in it.
let generation = 0;

function notify(): void {
  for (const l of listeners) l();
}

export function onPeaks(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Peaks for a take file if loaded; starts loading otherwise. */
export function getPeaks(file: string): Peaks | null {
  const entry = cache.get(file);
  if (entry?.state === 'ready') return entry.peaks;
  if (entry?.state === 'loading') return null;
  if (entry?.state === 'missing' && Date.now() - entry.at < RETRY_MISSING_MS) return null;
  cache.set(file, { state: 'loading' });
  void load(file);
  return null;
}

async function load(file: string): Promise<void> {
  const started = generation;
  try {
    const res = await fetch(`/api/peaks?file=${encodeURIComponent(file)}`, {
      headers: authHeader(),
    });
    if (!res.ok) throw new Error(`peaks ${res.status}`);
    const peaks = decodePeaks(await res.arrayBuffer(), res.headers);
    if (started !== generation) return;
    cache.set(file, { state: 'ready', peaks });
    notify();
  } catch (err) {
    if (started !== generation) return;
    // A take still being recorded or not written yet: try again a little later.
    console.warn('peaks unavailable for', file, err);
    cache.set(file, { state: 'missing', at: Date.now() });
  }
}

/**
 * Takes that changed on disk (a recording landed) must be fetched again; with no list, all of
 * them (another song is open: the same file name there is another recording).
 */
export function invalidatePeaks(files?: readonly string[]): void {
  if (!files) {
    generation += 1;
    cache.clear();
  } else for (const f of files) cache.delete(f);
  notify();
}
