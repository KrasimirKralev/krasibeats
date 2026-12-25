// The demo song's guitars: the string of the bass synth with the ring of a guitar, several of them
// through one small amp. Together, because a chord through one amp growls and its strings through
// one each do not.
import { renderBassSamples } from '../audio/bass-synth.ts';
import type { StringTone } from '../audio/bass-synth.ts';
import type { BassNote } from '../audio/parts-types.ts';

export interface Strings {
  tone: StringTone;
  /** A list per string: a string plays one note at a time. */
  notes: BassNote[][];
}

export interface Amp {
  /** The lows below this (Hz) are thinned out before the clipper, or a chord turns to mud. */
  biteHz: number;
  /** How hard the strings hit the clipper: under 1 it stays clean. */
  drive: number;
  /** Where the speaker stops, in Hz. */
  speakerHz: number;
  /** The loudest sample of what comes out. */
  peak: number;
}

export interface GuitarTake {
  tempo: number;
  sampleRate: number;
  lengthBeats: number;
  strings: Strings[];
  amp: Amp;
}

/** Samples worked on before the event loop gets its turn: a few milliseconds. */
const BLOCK = 1 << 16;

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A lowpass of 12 dB an octave; `q` over 0.7 lifts the sound just before its edge. */
function lowpass(hz: number, q: number, sampleRate: number): (x: number) => number {
  const g = Math.tan((Math.PI * hz) / sampleRate);
  const a = 1 / (1 + g * (g + 1 / q));
  let one = 0;
  let two = 0;
  return (x) => {
    const high = x - two;
    const band = a * (one + g * high);
    const low = two + g * band;
    one = 2 * band - one;
    two = 2 * low - two;
    return low;
  };
}

/** A soft clipper that leans a little to one side, and a speaker behind it. */
async function throughAmp(x: Float32Array, sampleRate: number, amp: Amp): Promise<void> {
  const { drive, peak } = amp;
  const keep = Math.exp((-2 * Math.PI * amp.biteHz) / sampleRate);
  const speaker = lowpass(amp.speakerHz, 1.4, sampleRate);
  const cone = lowpass(amp.speakerHz * 1.3, 0.6, sampleRate);
  const lean = 0.12;
  let before = 0;
  let cut = 0;
  let loudest = 0;
  for (let from = 0; from < x.length; from += BLOCK) {
    for (let i = from; i < Math.min(x.length, from + BLOCK); i++) {
      cut = keep * (cut + x[i]! - before);
      before = x[i]!;
      const y = cone(speaker(Math.tanh(drive * cut + lean) - Math.tanh(lean)));
      x[i] = y;
      loudest = Math.max(loudest, Math.abs(y));
    }
    await yieldLoop();
  }
  if (loudest === 0) return;
  for (let i = 0; i < x.length; i++) x[i] = (x[i]! * peak) / loudest;
}

/** A whole take, mono. The event loop gets its turn between the strings. */
export async function playGuitar(take: GuitarTake): Promise<Float32Array> {
  const { tempo, sampleRate, lengthBeats } = take;
  const out = new Float32Array(Math.round(((lengthBeats * 60) / tempo) * sampleRate));
  for (const { tone, notes } of take.strings) {
    for (const string of notes) {
      const x = await renderBassSamples({
        notes: string,
        tempo,
        sound: tone,
        sampleRate,
        lengthBeats,
      });
      for (let i = 0; i < out.length; i++) out[i]! += x[i]!;
      await yieldLoop();
    }
  }
  await throughAmp(out, sampleRate, take.amp);
  return out;
}
