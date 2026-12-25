// Level over time, the noise floor, and silence. Recorded tracks often never go silent, so the
// floor is the quietest stretch and silence is judged against both the floor and the playing level,
// never against a percentile of the track alone.

/** Digital silence reads as this instead of -Infinity (the same value as analysis.ts). */
export const FLOOR_DB = -120;
/** Margin over the quietest stretch below which a frame counts as silent. */
const OVER_FLOOR_DB = 6;
/** Depth under the playing level below which a frame counts as silent. */
const UNDER_PLAYING_DB = 28;

export interface LevelInfo {
  /** dB per frame; frame b is centred on block b (10 ms blocks, 30 ms window). */
  db: Float32Array;
  /** The quietest stretch of the audio (2nd percentile of frames that hold sound). */
  floorDb: number;
  /** The playing level (90th percentile). */
  playingDb: number;
  thresholdDb: number;
  /** 1 = silent frame (also where no clip plays). */
  silent: Uint8Array;
  /** The floor is real: there is a stretch at least 20 dB under the playing level. */
  floorSeen: boolean;
}

export function toDb(power: number): number {
  return power > 1e-12 ? Math.max(FLOOR_DB, 10 * Math.log10(power)) : FLOOR_DB;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return FLOOR_DB;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]!;
}

export function levels(blockPower: Float64Array, covered: Uint8Array): LevelInfo {
  const n = blockPower.length;
  const db = new Float32Array(n);
  for (let b = 0; b < n; b++) {
    let sum = 0;
    let count = 0;
    for (let k = b - 1; k <= b + 1; k++) {
      if (k < 0 || k >= n) continue;
      sum += blockPower[k]!;
      count++;
    }
    db[b] = toDb(sum / count);
  }
  const sounding: number[] = [];
  for (let b = 0; b < n; b++) if (covered[b] && db[b]! > -100) sounding.push(db[b]!);
  sounding.sort((a, b) => a - b);
  let coveredCount = 0;
  for (let b = 0; b < n; b++) if (covered[b]) coveredCount++;
  // A take that is digital silence most of the time has no floor to speak of.
  const hasSound = sounding.length >= Math.max(3, 0.05 * coveredCount);
  const floorDb = hasSound ? percentile(sounding, 0.02) : FLOOR_DB;
  const playingDb = hasSound ? percentile(sounding, 0.9) : FLOOR_DB;
  // When the take never goes quiet, its quietest stretch is playing, not a floor: only the
  // depth under the playing level can tell silence then.
  const floorSeen = hasSound && playingDb - floorDb >= 20;
  const thresholdDb = !hasSound
    ? -100
    : floorSeen
      ? Math.max(floorDb + OVER_FLOOR_DB, playingDb - UNDER_PLAYING_DB)
      : playingDb - UNDER_PLAYING_DB;
  const silent = new Uint8Array(n);
  for (let b = 0; b < n; b++) silent[b] = !covered[b] || db[b]! < thresholdDb ? 1 : 0;
  // A blip shorter than 30 ms inside silence (a click, a noise burst) does not end the silence.
  // Frames are 30 ms windows, so a 30 ms burst lights up to 5 of them.
  let b = 0;
  while (b < n) {
    if (silent[b]) {
      b++;
      continue;
    }
    let e = b;
    while (e < n && !silent[e]) e++;
    if (e - b <= 5 && b > 0 && e < n) for (let k = b; k < e; k++) silent[k] = 1;
    b = e;
  }
  return {
    db,
    floorDb,
    playingDb,
    thresholdDb,
    silent,
    floorSeen,
  };
}

export interface Silence {
  /** Seconds from the span start. */
  start: number;
  end: number;
}

/**
 * Silent stretches of at least `minSeconds`. The start is moved back to where the sound fell away
 * (a muted note's release would otherwise make it late); the end is the next onset when one lies
 * within 30 ms of where the sound came back.
 */
export function silences(
  info: LevelInfo,
  minSeconds: number,
  blocksPerSecond: number,
  onsets: number[],
): Silence[] {
  const { silent, db } = info;
  const n = silent.length;
  const out: Silence[] = [];
  let b = 0;
  while (b < n) {
    if (!silent[b]) {
      b++;
      continue;
    }
    let e = b;
    while (e < n && silent[e]) e++;
    let startBlock = b;
    if (b > 0) {
      // The plateau before the drop: the loudest frame of the 150 ms before.
      let plateau = FLOOR_DB;
      for (let k = Math.max(0, b - 15); k < b; k++) plateau = Math.max(plateau, db[k]!);
      let j = b - 1;
      while (j > Math.max(0, b - 15) && db[j]! < plateau - 6) j--;
      startBlock = j + 1;
    }
    const start = b === 0 ? 0 : startBlock / blocksPerSecond;
    let end = e / blocksPerSecond;
    if (e < n) {
      // Frame e is the first that sounds again; its window spans blocks e-1..e+1.
      const near = onsets.filter((t) => Math.abs(t - (e + 0.5) / blocksPerSecond) <= 0.03);
      end = near.length > 0 ? near[0]! : (e + 1) / blocksPerSecond;
    } else {
      end = n / blocksPerSecond;
    }
    if (end - start >= minSeconds) out.push({ start, end });
    b = e;
  }
  return out;
}
