// The written bass played with recorded notes of two real basses (share/bass, CC0, built by
// scripts/make-bass-kit.ts): each note takes the nearest recorded one, moved by a semitone at
// most, in the layer its velocity asks for, and the takes of one note go round so a row of equal
// notes never sounds like one copied note. One voice, as on one string: a note is damped just
// before the next is struck.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { Resampler } from './dsp/resample.ts';
import { readWavFrames, readWavInfo } from './wav.ts';

/**
 * finger: played with the fingers. pick: with a pick. both: the lows of the fingers under the
 * attack of the pick. dirt: the pick through a driven amp.
 */
export type SampledSound = 'both' | 'finger' | 'pick' | 'dirt';

/** One note to play, in output frames. */
export interface SampledVoice {
  start: number;
  frames: number;
  midi: number;
  velocity: number;
}

interface KitSample {
  file: string;
  midi: number;
  /** Cents the recording sits off its note: all of it, what is under SPLIT_HZ, what is over it. */
  cents: number;
  low: number;
  high: number;
  /** RMS of the note itself in the file, dBFS. */
  db: number;
}

interface KitLayer {
  /** Highest velocity this layer plays. */
  to: number;
  samples: KitSample[];
}

interface KitSound {
  rate: number;
  layers: KitLayer[];
}

interface Kit {
  /** Seconds of the file before the attack. */
  attack: number;
  sounds: Record<'finger' | 'pick', KitSound>;
}

const KIT_DIR = join(import.meta.dirname, '..', '..', '..', 'share', 'bass');

/** RMS of a note at velocity 100 (as loud as a guitar track), and the dB of a step of velocity. */
const NOTE_DB = -15.5;
const DB_PER_VELOCITY = 0.11;
/** `both`: the fingers under this, the pick over it. The kit is measured with the same. */
const SPLIT_HZ = 150;
/** Over KNEE a sample is bent towards CEILING (-4 dBFS), never past it. */
const KNEE = 0.35;
const CEILING = 10 ** (-4 / 20);
/** The hand stops the string over this long at the end of a note. */
const DAMP_S = 0.05;
/** A note this close behind another is struck on the same string. */
const JOIN_S = 0.03;
/** How long before the next attack, and after it, the string before it is stopped. */
const STOP_BEFORE_S = 0.007;
const STOP_AFTER_S = 0.002;

let kitOnce: Promise<Kit> | undefined;

function loadKit(): Promise<Kit> {
  kitOnce ??= readFile(join(KIT_DIR, 'kit.json'), 'utf8').then((text) => JSON.parse(text) as Kit);
  return kitOnce.catch((error: unknown) => {
    kitOnce = undefined;
    log.error('Could not read the bass sounds', error);
    throw new UserError('The bass sounds are missing. Install KrasiBeats again');
  });
}

async function loadSample(file: string): Promise<Float32Array> {
  const path = join(KIT_DIR, file);
  try {
    const info = await readWavInfo(path);
    const [x] = await readWavFrames(path, info, 0, info.frames);
    return x!;
  } catch (error) {
    log.error(`Could not read the bass sound ${file}`, error);
    throw new UserError('A bass sound is missing. Install KrasiBeats again');
  }
}

/** The recorded take for each note: nearest note, layer by velocity, the takes in turn. */
function chooser(layers: KitLayer[]): (midi: number, velocity: number) => KitSample {
  const turn = new Map<string, number>();
  return (midi, velocity) => {
    const l = Math.max(
      0,
      layers.findIndex((layer) => velocity <= layer.to),
    );
    const { samples } = layers[l]!;
    let near = samples[0]!.midi;
    for (const s of samples) if (Math.abs(s.midi - midi) < Math.abs(near - midi)) near = s.midi;
    const takes = samples.filter((s) => s.midi === near);
    const key = `${l}:${near}`;
    const n = turn.get(key) ?? 0;
    turn.set(key, n + 1);
    return takes[n % takes.length]!;
  };
}

/** A second-order filter (Audio EQ Cookbook), Q of a Butterworth pair by default. */
function biquad(kind: 'low' | 'high' | 'peak', hz: number, rate: number, q = Math.SQRT1_2, db = 0) {
  // A song may run at 8 kHz: above half the rate there is nothing to filter, and it would blow up.
  const w = (2 * Math.PI * Math.min(hz, 0.45 * rate)) / rate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a = 10 ** (db / 40);
  let [b0, b1, b2] = [1 + alpha * a, -2 * cos, 1 - alpha * a];
  let [a0, a1, a2] = [1 + alpha / a, -2 * cos, 1 - alpha / a];
  if (kind !== 'peak') {
    const side = kind === 'low' ? 1 - cos : 1 + cos;
    [b0, b1, b2] = [side / 2, kind === 'low' ? side : -side, side / 2];
    [a0, a1, a2] = [1 + alpha, -2 * cos, 1 - alpha];
  }
  [b0, b1, b2, a1, a2] = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  let z1 = 0;
  let z2 = 0;
  return (x: number): number => {
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  };
}

const soften = (x: number): number => {
  const a = Math.abs(x);
  if (a <= KNEE) return x;
  return Math.sign(x) * (KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE)));
};

type Filter = (x: number) => number;

const through = (chain: Filter[], x: number) => {
  let v = x;
  for (const filter of chain) v = filter(v);
  return v;
};

/** One recorded bass of a sound, and what it goes through. */
interface Bass {
  from: KitSound;
  amp: Filter;
  /** The part of the recording that is heard: its pitch is the one that counts. */
  part: 'cents' | 'low' | 'high';
}

/** Two filters in a row: together with their other half they split a sound without a bump. */
const split = (kind: 'low' | 'high', hz: number, rate: number): Filter[] => [
  biquad(kind, hz, rate),
  biquad(kind, hz, rate),
];

/**
 * The recordings come straight from the pickup, too dark to be heard beside a guitar: they get the
 * lift of a bass amp around 1 and 2 kHz. `both` never lets the two basses sound at the same
 * height: two recordings of one low note would now add up and now cancel.
 */
function bassesOf(sound: SampledSound, kit: Kit, rate: number): Bass[] {
  const { finger, pick } = kit.sounds;
  const chain = (...filters: Filter[]): Filter => {
    return (x) => through(filters, x);
  };
  const click = () => biquad('peak', 1100, rate, 0.7, 7);
  if (sound === 'finger') {
    const lift = [biquad('peak', 900, rate, 0.6, 7), biquad('peak', 2300, rate, 0.7, 9)];
    return [{ from: finger, amp: chain(...lift), part: 'cents' }];
  }
  if (sound === 'pick') return [{ from: pick, amp: chain(click()), part: 'cents' }];
  if (sound === 'dirt') return [{ from: pick, amp: overdrive(rate), part: 'cents' }];
  return [
    { from: finger, amp: chain(...split('low', SPLIT_HZ, rate)), part: 'low' },
    { from: pick, amp: chain(...split('high', SPLIT_HZ, rate), click()), part: 'high' },
  ];
}

/**
 * The lows stay clean and round, what is above them is driven, as with an overdrive that has a
 * blend knob. The drive is fed without its highs, so it folds nothing back.
 */
function overdrive(rate: number): Filter {
  const lows = split('low', 170, rate);
  const highs = [
    ...split('high', 170, rate),
    biquad('peak', 1400, rate, 0.6, 9),
    biquad('low', 3600, rate),
  ];
  const cabinet = [
    biquad('high', 110, rate),
    biquad('peak', 1700, rate, 0.6, 6),
    ...split('low', 4600, rate),
  ];
  const lean = Math.tanh(0.2);
  return (x) => {
    const driven = Math.tanh(20 * through(highs, x) + 0.2) - lean;
    return 1.1 * through(lows, x) + 0.14 * through(cabinet, driven);
  };
}

/** Frames handed on at once: a rest of minutes in one go would hold up the whole core. */
const PIECE = 16_384;

/** A sounding stretch of the output, for measuring the level of the notes without the rests. */
export interface Sounding {
  from: number;
  to: number;
}

/**
 * Plays the voices (in time order, none reaching past the next one's start) and hands the output
 * on piece by piece, each with the stretches of it in which a note is held. `total` frames in all;
 * the last note is over by then.
 */
export async function playSampled(
  voices: SampledVoice[],
  total: number,
  sound: SampledSound,
  rate: number,
  tuningCents: number,
  piece: (samples: Float32Array, sounding: Sounding[]) => Promise<void>,
): Promise<void> {
  const kit = await loadKit();
  /** `mix`: what is not handed on yet, the output from frame `at` on. */
  const basses = bassesOf(sound, kit, rate).map(({ from, amp, part }) => ({
    off: (sample: KitSample) => sample[part],
    choose: chooser(from.layers),
    rate: from.rate,
    amp,
    mix: new Float32Array(rate),
  }));
  const loaded = new Map<string, Float32Array>();
  const resamplers = new Map<number, Resampler>();

  const before = Math.round(kit.attack * rate);
  const joinFrames = Math.round(JOIN_S * rate);
  let at = 0;
  /** The first voice that is not over at frame `at`. */
  let held = 0;
  const heldIn = (from: number, to: number): Sounding[] => {
    const out: Sounding[] = [];
    for (; held < voices.length && voices[held]!.start < to; held++) {
      const { start, frames } = voices[held]!;
      const end = start + frames;
      if (end > from) out.push({ from: Math.max(0, start - from), to: Math.min(to, end) - from });
      if (end > to) break;
    }
    return out;
  };
  const handOn = async (to: number) => {
    while (at < to) {
      const count = Math.min(PIECE, to - at);
      const out = new Float32Array(count);
      for (const { mix, amp } of basses) {
        const have = Math.min(count, mix.length);
        for (let i = 0; i < count; i++) out[i] = out[i]! + amp(i < have ? mix[i]! : 0);
        mix.copyWithin(0, have);
        mix.fill(0, mix.length - have);
      }
      for (let i = 0; i < count; i++) out[i] = soften(out[i]!);
      const sounding = heldIn(at, at + count);
      at += count;
      await piece(out, sounding);
    }
  };

  for (const [i, v] of voices.entries()) {
    const next = voices[i + 1];
    // The recording begins a few ms before its attack; the attack sits on the note.
    const lead = Math.min(v.start, before);
    const first = v.start - lead;
    const end = v.start + v.frames;
    const joined = next !== undefined && next.start - end < joinFrames;
    const fade = Math.round((joined ? STOP_BEFORE_S + STOP_AFTER_S : DAMP_S) * rate);
    // At the end of the clip the note stops in time: cut off, it would click.
    const fadeFrom = Math.min(
      joined ? next.start - Math.round(STOP_BEFORE_S * rate) : end,
      total - fade,
    );
    const count = fadeFrom + fade - first;
    await handOn(first);
    if (count <= 0) continue;
    const fadeAt = Math.max(1, fadeFrom - first);
    for (const bass of basses) {
      const sample = bass.choose(v.midi, v.velocity);
      let x = loaded.get(sample.file);
      if (!x) loaded.set(sample.file, (x = await loadSample(sample.file)));
      const pitch = 2 ** ((v.midi - sample.midi) / 12 + (tuningCents - bass.off(sample)) / 1200);
      const recorded = bass.rate * pitch;
      let resampler = resamplers.get(recorded);
      if (!resampler) resamplers.set(recorded, (resampler = new Resampler(recorded, rate)));
      if (count > bass.mix.length) {
        const wider = new Float32Array(count + rate);
        wider.set(bass.mix);
        bass.mix = wider;
      }
      const from = kit.attack * bass.rate - (lead * recorded) / rate;
      const level = 10 ** ((NOTE_DB + (v.velocity - 100) * DB_PER_VELOCITY - sample.db) / 20);
      resampler.addInto(x, 0, from, bass.mix, 0, count, (k) => {
        const rise = k < before / 2 ? k / (before / 2) : 1;
        const fall = k < fadeAt ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (k - fadeAt)) / fade);
        return level * rise * fall;
      });
    }
  }
  await handOn(total);
}
