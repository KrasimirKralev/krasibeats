// What the curves and the levels of a whole record (drum-read.ts) come to: every hit with its drum
// and its loudness. Work of a thread of the drum reader (drum-worker.ts).
import type { DrumId } from '../model/types.ts';
import type { HeardHit } from '../music/drum-beats.ts';
import type { RecordHit } from '../music/drums-of-record.ts';
import { DRUM_RATE } from './dsp/drum-bands.ts';
import { crashing, CYMBAL, HAT, hitSounds, openness, SNARE, TOM } from './dsp/drum-kinds.ts';
import type { HitSound } from './dsp/drum-kinds.ts';
import { drumPeaks } from './dsp/drum-peaks.ts';
import type { DrumPeak } from './dsp/drum-peaks.ts';
import { TOM_AFTER, TOM_BEFORE, tomAt, tomPitch } from './dsp/drum-toms.ts';
import type { Stretch } from './drum-hear.ts';
import { readWavFrames, readWavInfo } from './wav.ts';
import type { WavInfo } from './wav.ts';

export interface FinishJob extends Stretch {
  /** The WAV at 44.1 kHz they were read from. */
  file: string;
}

export interface HeardRecord {
  /** How long the record is, in seconds. */
  seconds: number;
  /** In the order of time. */
  hits: (HeardHit & RecordHit)[];
}

/** The pitch of the tom hit at `time`, from the record itself. */
async function pitchAt(file: string, info: WavInfo, time: number): Promise<number> {
  const at = Math.round(time * DRUM_RATE);
  const from = Math.max(0, at - TOM_BEFORE);
  const channels = await readWavFrames(file, info, from, at + TOM_AFTER - from);
  const mono = channels[0]!;
  for (const other of channels.slice(1)) for (const [i, v] of other.entries()) mono[i]! += v;
  return tomPitch(mono, at - from);
}

/** Two hits this close (s) sound together. */
const TOGETHER = 0.03;
/** Neighbours of a hit that say how hard it was (s). */
const NEIGHBOURS = 1.5;

/**
 * How loud every hit is. A hi-hat or a cymbal under a snare cannot be measured, for the snare is
 * louder in their range: it is as loud as those around it.
 */
function loudness(hits: readonly DrumPeak[], sounds: readonly HitSound[]): number[] {
  const metal = (h: DrumPeak) => h.curve === HAT || h.curve === CYMBAL;
  const near = (i: number, within: number, test: (h: DrumPeak, k: number) => boolean) => {
    const found: number[] = [];
    for (const step of [-1, 1]) {
      for (let k = i + step; Math.abs((hits[k]?.time ?? Infinity) - hits[i]!.time) < within;) {
        if (test(hits[k]!, k)) found.push(k);
        k += step;
      }
    }
    return found;
  };
  const covered = hits.map(
    (h, i) => metal(h) && near(i, TOGETHER, (other) => other.curve === SNARE).length > 0,
  );
  return hits.map((h, i) => {
    if (!covered[i]) return sounds[i]!.added;
    const around = near(i, NEIGHBOURS, (other, k) => other.curve === h.curve && !covered[k]);
    const levels = around.map((k) => sounds[k]!.added).sort((a, b) => a - b);
    // Never louder than what is there.
    return Math.min(sounds[i]!.added, levels[levels.length >> 1] ?? Infinity);
  });
}

export async function finishRecord({ file, curves, levels }: FinishJob): Promise<HeardRecord> {
  const info = await readWavInfo(file);
  const seconds = info.frames / info.sampleRate;
  const peaks = drumPeaks(curves).filter((p) => p.time < seconds);
  const sounds = hitSounds(peaks, levels);
  const loud = loudness(peaks, sounds);
  const hits: HeardRecord['hits'] = [];
  for (const [i, { time, curve, height }] of peaks.entries()) {
    let drum: DrumId = 'kick';
    if (curve === SNARE) drum = 'snare';
    if (curve === TOM) drum = tomAt(await pitchAt(file, info, time));
    if (curve === HAT) drum = openness(sounds[i]!) > 0 ? 'hatOpen' : 'hatClosed';
    if (curve === CYMBAL) drum = crashing(sounds[i]!) > 0 ? 'crash' : 'ride';
    hits.push({ time, curve, strength: height, drum, loud: loud[i]! });
  }
  return { seconds, hits };
}
