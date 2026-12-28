// Reads the drums of a whole record on several threads. Every thread hears a stretch of it, and the
// curves of the stretches are put end to end like those of one long reading. Then one thread makes
// hits of them and two look for the beats, while the others listen to pieces of the record for what
// the music says about beats and bars.
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { HINTS_A_SECOND } from '../music/beat-hints.ts';
import type { BeatHints } from '../music/beat-hints.ts';
import type { Beats, Count } from '../music/drum-beats.ts';
import type { HeardRecord } from './drum-finish.ts';
import { gainOf, LEVELS_A_FRAME } from './drum-hear.ts';
import type { DrumModels, DrumReply, DrumWork } from './drum-worker.ts';
import { PIECE } from './dsp/beat-net.ts';
import { DRUM_RATE, FRAMES_PER_SECOND, framesOf } from './dsp/drum-bands.ts';
import { RANGES } from './dsp/drum-levels.ts';
import { HEARD } from './dsp/drum-net.ts';
import { readWavInfo } from './wav.ts';

/** Half of what the processor has, so that sound and window keep theirs. */
const THREADS = Math.max(1, Math.min(5, Math.floor(availableParallelism() / 2)));
/** A stretch is at most this long, so that there is something to tell while it reads. */
const LONGEST = 60 * 100;
/** Below this the edges cost more than another thread gains. */
const SHORTEST = 15 * 100;
/** Every job takes a second or two; a thread that says nothing for this long is stuck. */
const LIMIT_MS = 120_000;
/** How much of the time the hearing takes, the rest being the search for the beats. */
const HEARING = 0.5;
/** Pieces the second network listens to; with the search for beats that makes a job for each thread. */
const PIECES = 3;
/** One shorter than this (frames) says too little about bars. */
const SHORTEST_PIECE = 5 * HINTS_A_SECOND;

export interface ReadDrumsOptions {
  /** The files of the weights (drum-model.ts); without the second one there are no hints. */
  model: string;
  beatModel?: string | null;
  count: Count;
  /** Told after every stretch: how much of the record was read, 0 to 1. */
  onProgress?: (part: number) => void;
  signal?: AbortSignal;
}

export interface DrumReading extends HeardRecord {
  /** What the searches for beats have found; nothing when there are too few hits. */
  beats: Beats[];
  hints: BeatHints[];
}

const FAILED = 'The drums of this record could not be read';

/** Equal stretches, one for every thread or more when the record is long. */
export function stretchesOf(frames: number, threads = THREADS): { from: number; to: number }[] {
  const count = Math.max(
    Math.ceil(frames / LONGEST),
    Math.min(threads, Math.max(1, Math.floor(frames / SHORTEST))),
  );
  const edge = (i: number) => Math.round((i * frames) / count);
  return Array.from({ length: count }, (_, i) => ({ from: edge(i), to: edge(i + 1) }));
}

/**
 * Where to listen for beats: the record in equal parts, and of each the piece in which most drums
 * were heard. `curves` are those of the whole record.
 */
export function piecesOf(curves: Float32Array): { start: number; frames: number }[] {
  const a = FRAMES_PER_SECOND / HINTS_A_SECOND;
  const all = Math.floor(curves.length / HEARD.length / a);
  const frames = Math.min(PIECE, Math.floor(all / 16) * 16);
  if (frames < SHORTEST_PIECE) return [];
  /** How much was heard until each frame. */
  const until = new Float64Array(all + 1);
  for (let i = 0; i < all; i++) {
    until[i + 1] = until[i]!;
    for (let k = i * a * HEARD.length; k < (i + 1) * a * HEARD.length; k++)
      until[i + 1]! += curves[k]!;
  }
  const count = Math.min(PIECES, Math.floor(all / frames));
  return Array.from({ length: count }, (_, i) => {
    const first = Math.floor((i * all) / count);
    const last = Math.floor(((i + 1) * all) / count) - frames;
    let best = first;
    const heard = (from: number) => until[from + frames]! - until[from]!;
    for (let from = first; from <= last; from += HINTS_A_SECOND)
      if (heard(from) > heard(best)) best = from;
    return { start: best / HINTS_A_SECOND, frames };
  });
}

/** A thread that answers one job at a time; exported for its test, which gives it another file. */
export class Thread {
  readonly #worker: Worker;
  #answer: ((reply: DrumReply | Error) => void) | null = null;
  /** Why it ended; that can happen before it is asked for anything. */
  #ended: Error | null = null;

  constructor(models: DrumModels, file = new URL('./drum-worker.ts', import.meta.url)) {
    this.#worker = new Worker(file, { workerData: models });
    this.#worker.on('message', (reply: DrumReply) => this.#answer?.(reply));
    const ended = (why: Error) => {
      this.#ended ??= why;
      this.#answer?.(why);
    };
    this.#worker.on('error', ended);
    this.#worker.on('exit', (code) => ended(new Error(`ended with code ${code}`)));
  }

  ask<K extends keyof DrumWork>(
    what: K,
    job: DrumWork[K]['job'],
    moved: ArrayBuffer[] = [],
  ): Promise<DrumWork[K]['reply']> {
    return new Promise((resolve, reject) => {
      if (this.#ended) return reject(this.#ended);
      const limit = setTimeout(() => reject(new Error('a thread is stuck')), LIMIT_MS);
      this.#answer = (reply) => {
        clearTimeout(limit);
        this.#answer = null;
        if (reply instanceof Error) reject(reply);
        else if ('failed' in reply) reject(new Error(reply.failed));
        else resolve(reply.done as DrumWork[K]['reply']);
      };
      this.#worker.postMessage({ what, job }, moved);
    });
  }

  async end(): Promise<void> {
    await this.#worker.terminate();
  }
}

/** Every thread takes the next piece of work as long as there is one. */
async function share(threads: Thread[], work: ((thread: Thread) => Promise<void>)[]) {
  const left = [...work];
  await Promise.all(
    threads.map(async (thread) => {
      for (let next = left.shift(); next; next = left.shift()) await next(thread);
    }),
  );
}

/** What `work` gives, or the reason of `signal`; what the threads do then no longer matters. */
async function whole<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  try {
    signal?.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      work().then(resolve, reject);
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    log.error('Drum reader failed', error);
    throw new UserError(FAILED);
  }
}

/** The search for the beats, once for straight ones and once for some that swing. */
function searches(record: Promise<HeardRecord>, count: Count, found: Beats[][]) {
  return [false, true].map((swinging, i) => async (thread: Thread) => {
    const { hits, seconds } = await record;
    const heard = hits.map(({ time, curve, strength }) => ({ time, curve, strength }));
    found[i] = await thread.ask('count', { hits: heard, seconds, count: { ...count, swinging } });
  });
}

/** The beats of a record that was read, counted in another way. */
export async function countBeats(
  record: HeardRecord,
  count: Count,
  signal?: AbortSignal,
): Promise<Beats[]> {
  const threads = Array.from({ length: Math.min(THREADS, 2) }, () => new Thread({}));
  const found: Beats[][] = [];
  try {
    await whole(signal, () => share(threads, searches(Promise.resolve(record), count, found)));
    return found.flat();
  } finally {
    await Promise.all(threads.map((t) => t.end()));
  }
}

/** All hits, the beats and what else tells about them, of the whole WAV `file` (44.1 kHz). */
export async function readDrums(
  file: string,
  { model, beatModel, count, onProgress, signal }: ReadDrumsOptions,
): Promise<DrumReading> {
  const info = await readWavInfo(file);
  if (info.sampleRate !== DRUM_RATE) throw new Error(`a WAV at ${info.sampleRate} Hz`);
  const frames = framesOf(info.frames);
  const curves = new Float32Array(frames * HEARD.length);
  const levels = new Float32Array(frames * LEVELS_A_FRAME * RANGES.length);
  const threads: Thread[] = [];
  const work = async (): Promise<DrumReading> => {
    for (let i = 0; i < THREADS; i++) threads.push(new Thread({ model, beatModel }));
    const gain = await gainOf(file);
    // The threads may be gone by now, and would never answer.
    signal?.throwIfAborted();
    let done = 0;
    const hearing = stretchesOf(frames).map(({ from, to }, _, all) => async (thread: Thread) => {
      const heard = await thread.ask('hear', { file, from, to, gain });
      curves.set(heard.curves, from * HEARD.length);
      levels.set(heard.levels, from * LEVELS_A_FRAME * RANGES.length);
      onProgress?.((HEARING * ++done) / all.length);
    });
    await share(threads, hearing);

    const pieces = beatModel ? piecesOf(curves) : [];
    const beats: Beats[][] = [];
    const hints: BeatHints[] = [];
    let ready: (record: HeardRecord) => void;
    const finished = new Promise<HeardRecord>((resolve) => {
      ready = resolve;
    });
    // The first one in the queue: the searches further down wait for it.
    const finish = async (thread: Thread) => {
      const moved = [curves.buffer, levels.buffer];
      ready(await thread.ask('finish', { file, curves, levels }, moved));
    };
    const listening = pieces.map(({ start, frames: long }, i) => async (thread: Thread) => {
      hints[i] = { start, said: await thread.ask('listen', { file, start, frames: long }) };
    });
    await share(threads, [finish, ...listening, ...searches(finished, count, beats)]);
    onProgress?.(1);
    return { ...(await finished), beats: beats.flat(), hints };
  };
  try {
    return await whole(signal, work);
  } finally {
    await Promise.all(threads.map((t) => t.end()));
  }
}
