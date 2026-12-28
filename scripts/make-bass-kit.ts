// Builds share/bass (the sampled bass) from the wave files of "Black And Blue Basses" by Karoryfer
// Samples (CC0 1.0, https://github.com/sfzinstruments/karoryfer.black-and-blue-basses).
// usage: node scripts/make-bass-kit.ts FOLDER-WITH-THE-WAVE-FILES [OUT, default share/bass]
// Every third note is kept, so a sample is never moved by more than a semitone. For each one the
// attack, the tuning and the level are measured here, so playing it needs no analysis.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { RealFFT, hann } from '../core/src/audio/dsp/fft.ts';
import { Resampler } from '../core/src/audio/dsp/resample.ts';
import { readWavFrames, readWavInfo } from '../core/src/audio/wav.ts';

/** Sound kept before the attack: the finger or the pick touching the string. */
const BEFORE_S = 0.006;
/** A whole bar at 55 bpm: the recordings end half a second later. */
const LENGTH_S = 4.4;
const FADE_S = 0.4;
/**
 * The attack of a hard note stands up to 18 dB over the note itself. A studio compressor holds it
 * to about this; done here once, so the bass can be as loud as a guitar without being clipped.
 */
const CREST_DB = 11.5;
/** Where `both` hands over from the fingers to the pick (bass-sampler.ts). */
const SPLIT_HZ = 150;
/** The names in the library count octaves one higher than MIDI does (its b1 is B0, MIDI 23). */
const NOTES: Record<string, number> = {
  b1: 23, d2: 26, f2: 29, ab2: 32, b2: 35, d3: 38, f3: 41, ab3: 44, b3: 47, d4: 50, f4: 53,
}; // prettier-ignore
interface Layer {
  /** Name in the library. */
  from: string;
  /** Highest velocity this layer plays. */
  to: number;
  takes: number;
}
/** `rate`: nothing of the fingers' sound lies over 5 kHz, so half the samples hold it. */
const SOUNDS: Record<string, { bass: string; rate: number; layers: Layer[] }> = {
  finger: {
    bass: 'darkblack',
    rate: 12000,
    layers: [
      { from: 'mp', to: 64, takes: 2 },
      { from: 'mf', to: 92, takes: 3 },
      { from: 'f', to: 127, takes: 3 },
    ],
  },
  pick: {
    bass: 'babyblue',
    rate: 24000,
    layers: [
      { from: 'f', to: 92, takes: 3 },
      { from: 'ff', to: 127, takes: 4 },
    ],
  },
};

const db = (v: number) => 20 * Math.log10(v + 1e-12);
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

function attackOf(x: Float32Array, rate: number): number {
  const w = Math.round(rate * 0.002);
  let sum = 0;
  const env = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    sum += x[i]! ** 2 - (i >= w ? x[i - w]! ** 2 : 0);
    env[i] = Math.sqrt(Math.max(0, sum) / w);
  }
  let peak = 0;
  for (let i = 0; i < rate * 0.4; i++) peak = Math.max(peak, env[i]!);
  const at = env.findIndex((v) => v > peak * 0.25);
  return Math.max(0, at - Math.round(w / 2));
}

/**
 * Cents the sample sits off its note, from six partials in a row. A string struck hard starts
 * sharp and settles within a second: measured over the first half second, as long as most notes of
 * a riff last, so those are in tune with the guitar and a held one ends a few cents flat. The upper
 * partials of a thick string are sharper than its lower ones, so a part of the sound that is heard
 * alone is measured alone (`under`, `over` Hz).
 */
function centsOf(
  x: Float32Array,
  rate: number,
  attack: number,
  midi: number,
  { over = 0, under = Infinity } = {},
): number {
  const size = 1 << 17;
  const fft = new RealFFT(size);
  const mag = new Float32Array(size / 2 + 1);
  fft.magnitude(x, attack + Math.round(rate * 0.05), hann(Math.round(rate * 0.55)), mag);
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  let num = 0;
  let den = 0;
  const first = Math.max(1, Math.ceil(over / f0));
  for (let h = first; h < first + 6 && (h === first || h * f0 < under); h++) {
    const lo = Math.floor((h * f0 * 2 ** (-60 / 1200) * size) / rate);
    const hi = Math.ceil((h * f0 * 2 ** (60 / 1200) * size) / rate);
    let k = lo;
    for (let i = lo; i <= hi; i++) if (mag[i]! > mag[k]!) k = i;
    // Between two bins: one bin is up to 18 cents of a low note.
    const [a, b, c] = [mag[k - 1]!, mag[k]!, mag[k + 1]!];
    const top = k + (b > a && b > c ? (0.5 * (a - c)) / (a - 2 * b + c) : 0);
    num += b * ((top * rate) / size / h);
    den += mag[k]!;
  }
  return 1200 * Math.log2(num / den / f0);
}

/** Holds the peaks under `most`: down over 3 ms before a peak, held one low period, then let go. */
function limit(x: Float32Array, rate: number, most: number): void {
  const ahead = Math.round(0.003 * rate);
  const hold = Math.round(0.035 * rate);
  const back = 1 - Math.exp(-1 / (0.06 * rate));
  const need = Float32Array.from(x, (v) => Math.min(1, most / (Math.abs(v) + 1e-9)));
  const gain = new Float32Array(x.length + ahead).fill(1);
  let g = 1;
  for (let i = 0; i < x.length; i++) {
    let least = 1;
    for (let k = Math.max(0, i - hold); k <= Math.min(x.length - 1, i + ahead); k++)
      least = Math.min(least, need[k]!);
    g = Math.min(least, g + (1 - g) * back);
    gain[i] = g;
  }
  for (let i = 0; i < x.length; i++) {
    let sum = 0;
    for (let k = i; k < i + ahead; k++) sum += gain[k]!;
    x[i] = Math.max(-most, Math.min(most, (x[i]! * sum) / ahead));
  }
}

function rms(x: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i]! ** 2;
  return Math.sqrt(sum / (to - from));
}

function wav16(x: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + x.length * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++)
    b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i]! * 32767))), 44 + i * 2);
  return b;
}

const [source, outArg] = process.argv.slice(2);
if (!source) throw new Error('usage: node scripts/make-bass-kit.ts FOLDER [OUT]');
const out = resolve(outArg ?? join(import.meta.dirname, '..', 'share', 'bass'));
await mkdir(out, { recursive: true });
const files = new Set(await readdir(source));
const kit: Record<string, unknown> = {};
let bytes = 0;
/** How far under its note a string still sounds where its file ends, the loudest of all. */
let tail = -Infinity;
for (const [sound, { bass, rate, layers }] of Object.entries(SOUNDS)) {
  await mkdir(join(out, sound), { recursive: true });
  const made: unknown[] = [];
  kit[sound] = { rate, layers: made };
  for (const layer of layers) {
    const samples: unknown[] = [];
    for (const [name, midi] of Object.entries(NOTES)) {
      for (let n = 1; n <= layer.takes; n++) {
        const file = `${bass}_${name}_${layer.from}_rr${n}.wav`;
        if (!files.has(file)) throw new Error(`${file} is missing in ${source}`);
        const path = join(source, file);
        const info = await readWavInfo(path);
        const [x] = await readWavFrames(path, info, 0, info.frames);
        const attack = attackOf(x!, info.sampleRate);
        const from = attack - Math.round(BEFORE_S * info.sampleRate);
        const y = new Float32Array(Math.round(LENGTH_S * rate));
        const fade = Math.round(FADE_S * rate);
        const r = new Resampler(info.sampleRate, rate, 16);
        const fades = (i: number) => Math.min(1, (y.length - i) / fade, i / (0.001 * rate));
        r.addInto(x!, 0, from, y, 0, y.length, fades);
        const at = (s: number) => Math.round((BEFORE_S + s) * rate);
        const note = () => rms(y, at(0.05), at(0.35));
        limit(y, rate, note() * 10 ** (CREST_DB / 20));
        const end = y.length - fade;
        tail = Math.max(tail, db(rms(y, end - Math.round(0.2 * rate), end)) - db(note()));
        let peak = 0;
        for (const v of y) peak = Math.max(peak, Math.abs(v));
        // Each file as loud as 16 bits hold; `db` is how loud its note is there.
        const up = 0.98 / peak;
        for (let i = 0; i < y.length; i++) y[i] = y[i]! * up;
        const short = `${midi}-${layer.from}-${n}.wav`;
        const data = wav16(y, rate);
        bytes += data.length;
        await writeFile(join(out, sound, short), data);
        samples.push({
          file: `${sound}/${short}`,
          midi,
          cents: round(centsOf(x!, info.sampleRate, attack, midi)),
          low: round(centsOf(x!, info.sampleRate, attack, midi, { under: SPLIT_HZ })),
          high: round(centsOf(x!, info.sampleRate, attack, midi, { over: SPLIT_HZ })),
          db: round(db(note())),
        });
      }
    }
    made.push({ to: layer.to, samples });
  }
}
await writeFile(
  join(out, 'kit.json'),
  `${JSON.stringify({ format: 'krasibeats-bass-kit', version: 1, attack: BEFORE_S, sounds: kit }, null, 1)}\n`,
);
console.log(`${out}: ${(bytes / 2 ** 20).toFixed(1)} MB, loudest tail ${tail.toFixed(1)} dB`);
