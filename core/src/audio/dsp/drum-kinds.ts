// Which drum of the kit a hit is, and how hard it was. The reader (drum-net.ts) knows five sorts; a
// hi-hat may be open or closed and a cymbal a crash or a ride, which is told from how long it rings
// (drum-levels.ts) and what is played around it. The numbers were fitted on MDB Drums. Pure.
import { LEVELS_PER_SECOND, RANGES } from './drum-levels.ts';
import type { DrumPeak } from './drum-peaks.ts';

/** The curves of the reader, in the order of HEARD. */
export const [KICK, SNARE, TOM, HAT, CYMBAL] = [0, 1, 2, 3, 4] as const;
/** The ranges of drum-levels.ts. */
const [LOW, BODY, WIRES, METAL] = [0, 1, 2, 3];
/** The range that tells how hard each sort was hit. */
const OWN = [LOW, WIRES, BODY, METAL, METAL];

export interface HitSound {
  /** Level at the hit in each range, dB. */
  loud: number[];
  /** What the hit itself added in the range of its drum, dB. */
  added: number;
  /** What is left 65, 90 and 150 ms later of the highest range, dB (0 = as loud as the hit). */
  ring: [number, number, number];
  /** Seconds to the next hit of any drum, at most 0.4. */
  rest: number;
  /** Hits of the same sort less than 1.5 s away, at most 8. */
  around: number;
  /** 1 when a kick falls with it. */
  kick: number;
}

const db = (power: number) => 10 * Math.log10(power);
/** A hit that is not above what sounded before it is taken for this part of it. */
const HIDDEN = 0.05;

/** What the levels say about every hit; `hits` in the order of time. */
export function hitSounds(hits: readonly DrumPeak[], levels: Float32Array): HitSound[] {
  const wide = RANGES.length;
  const frames = levels.length / wide;
  const at = (range: number, frame: number) =>
    levels[Math.max(0, Math.min(frames - 1, frame)) * wide + range]!;
  return hits.map((hit, i) => {
    const frame = Math.round(hit.time * LEVELS_PER_SECOND);
    const peak = (range: number) => {
      let most = 0;
      for (let f = frame - 1; f <= frame + 4; f++) most = Math.max(most, at(range, f));
      return most;
    };
    let next = i + 1;
    while (next < hits.length && hits[next]!.time <= hit.time + 0.03) next++;
    const rest = Math.min(0.4, (hits[next]?.time ?? Infinity) - hit.time);
    const metal = peak(METAL);
    // Never into the next hit: then what was left just before it counts.
    const left = (seconds: number) => {
      const f = frame + Math.round(Math.max(0.02, Math.min(seconds, rest - 0.012)) * 200);
      return db((at(METAL, f - 1) + at(METAL, f) + at(METAL, f + 1)) / 3 / metal);
    };
    let around = 0;
    for (const step of [-1, 1]) {
      for (let k = i + step; Math.abs((hits[k]?.time ?? Infinity) - hit.time) < 1.5; k += step)
        if (hits[k]!.curve === hit.curve) around++;
    }
    const near = (k: number) => Math.abs((hits[k]?.time ?? Infinity) - hit.time) < 0.03;
    let kick = 0;
    for (const step of [-1, 1])
      for (let k = i + step; near(k); k += step) if (hits[k]!.curve === KICK) kick = 1;
    const own = OWN[hit.curve]!;
    const before = Math.min(at(own, frame - 5), at(own, frame - 4), at(own, frame - 3));
    return {
      loud: RANGES.map((_, r) => db(peak(r))),
      added: db(Math.max(peak(own) - before, HIDDEN * peak(own))),
      ring: [left(0.065), left(0.09), left(0.15)],
      rest,
      around: Math.min(8, around),
      kick,
    };
  });
}

/** Above 0: an open hi-hat. */
export const openness = ({ ring, rest, around }: HitSound) =>
  0.0225 * ring[0] + 0.314 * ring[1] - 1.6 * rest - 0.52 * around + 5.4;
/** Above 0: a crash, not a ride. */
export const crashing = ({ ring, loud, around, kick }: HitSound) =>
  0.246 * ring[2] + 0.0128 * (loud[WIRES]! - loud[METAL]!) - 0.506 * around + 2.24 * kick + 2.9;
