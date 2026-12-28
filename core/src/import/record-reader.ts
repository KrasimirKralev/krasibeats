// Hears the drums of a record, a YouTube link or a sound file, for drums.fromRecord. What was heard of
// the last few records is kept, so that another tempo or another start of the bar needs no new
// reading. The sound itself is deleted as soon as it was heard.
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  BEAT_MODEL,
  beatModelPath,
  DRUM_MODEL,
  drumModelPath,
  fetchDrumModel,
} from '../audio/drum-model.ts';
import type { HeardRecord } from '../audio/drum-finish.ts';
import { countBeats, readDrums } from '../audio/drum-read.ts';
import { DRUM_RATE } from '../audio/dsp/drum-bands.ts';
import { runFfmpeg } from '../audio/ffmpeg.ts';
import { readWavInfo } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { findExecutable } from '../locations.ts';
import { log } from '../log.ts';
import type { BeatHints } from '../music/beat-hints.ts';
import { readBars } from '../music/drum-bars.ts';
import type { Bars } from '../music/drum-bars.ts';
import { isThere, roomForBeats } from '../music/drum-beats.ts';
import type { Beats, Count } from '../music/drum-beats.ts';
import { isDoubtful, meterOfRecord, METERS } from '../music/record-meter.ts';
import type { TimeSig } from '../music/record-meter.ts';
import { soundName, whyNotDecoded, whyNotReadable } from './audio-files.ts';
import { fetchSound, IN_PARTS, NO_YTDLP } from './link.ts';

/** A YouTube video by its id, or a sound file by its full path. */
export type RecordSource = { video: string } | { path: string };

export interface RecordRequest {
  source: RecordSource;
  /** Only this part of the record, in seconds from its start. */
  start?: number;
  end?: number;
  count: Count;
}

export interface HeardDrums extends HeardRecord {
  title: string;
  /** Null when there are too few hits, or when they cannot be counted at the tempo asked for. */
  bars: Bars | null;
  /** The time signature its drums fit when they do not fit the one they were counted in. */
  seemsIn: TimeSig | null;
  /** The second network was not here, so the first beat of the bar is wrong more often. */
  withoutHelper: boolean;
}

interface Kept extends HeardRecord {
  title: string;
  /** What was found for each time signature. */
  beats: Map<string, Beats[]>;
  hints: BeatHints[];
  withoutHelper: boolean;
}

/** What the reader is doing now, for the window. */
export interface ReadingState {
  step: 'fetch' | 'hear';
  /** How much of the step is done, 0 to 1. */
  part: number;
}

export interface RecordTools {
  /** Full path of ffmpeg. */
  ffmpeg: string;
}

/** For tests: programs and a network that are not on every computer. */
export interface RecordReaderOptions {
  ytdlp?: string;
  readDrums?: typeof readDrums;
  fetchModel?: typeof fetchDrumModel;
  /** PATIENCE. */
  patience?: readonly [first: number, later: number];
}

/** The longest stretch that is read at once, in seconds. */
export const LONGEST_RECORD = 20 * 60;
/** Records whose hits are kept. */
const KEPT = 4;
const WORK = 'work-';
/**
 * How long a record waits for the second network, from its start on (ms). Its server may be slow or
 * silent: the later ones only wait for a file that is here already.
 */
const PATIENCE = [20_000, 2000] as const;

/**
 * Bytes the search for beats may take. Twenty minutes in any usual time signature stay below;
 * bars of 32/4 would take gigabytes.
 */
const MOST_ROOM = 320e6;

const refused = (why: string) => new UserError(`Could not read this record: ${why}`);
const TOO_SHORT = 'there is less than a second of sound in it';
const TOO_LONG = `it is longer than ${LONGEST_RECORD / 60} minutes. ${IN_PARTS}`;

export class RecordReader {
  readonly #configDir: string;
  readonly #tell: (state: ReadingState | null) => void;
  readonly #options: RecordReaderOptions;
  /** The last ones used come last. */
  readonly #kept = new Map<string, Kept>();
  #running: AbortController | null = null;
  /** The second network on its way: that goes on beside the readings, until the program closes. */
  #coming: Promise<string | null> | null = null;
  /** Its file, once it is here. */
  #here: string | null = null;
  readonly #closing = new AbortController();
  #waited = false;
  /** What it does now; null when it rests. */
  state: ReadingState | null = null;
  /** Settles when the last reading is over and its folder is gone. */
  #over: Promise<unknown> = Promise.resolve();

  constructor(
    configDir: string,
    tell: (state: ReadingState | null) => void,
    options: RecordReaderOptions = {},
  ) {
    this.#configDir = configDir;
    this.#tell = (state) => {
      this.state = state;
      tell(state);
    };
    this.#options = options;
  }

  /** The hits and the bars of a record, from memory when it was read a moment ago. */
  async read(request: RecordRequest, tools: RecordTools): Promise<HeardDrums> {
    return await this.job((read) => read(request, tools));
  }

  /**
   * One job at a time: `work` reads, and then does something with what was heard. A stop ends all of
   * it, so `work` has to look at the signal before it changes anything.
   */
  async job<T>(work: (read: RecordReader['read'], signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#running) {
      throw new UserError('Another record is being read: wait until it is done, or stop it first');
    }
    const running = new AbortController();
    this.#running = running;
    const { signal } = running;
    const job = work((request, tools) => this.#read(request, tools, signal), signal).finally(() => {
      this.#running = null;
    });
    this.#over = job.catch(() => {});
    return await job;
  }

  async #read(request: RecordRequest, tools: RecordTools, signal: AbortSignal) {
    try {
      const key = await keyOf(request);
      const kept = this.#kept.get(key);
      // What was read without the second network is read again as soon as that is here.
      const heard =
        kept && !(kept.withoutHelper && this.#here)
          ? kept
          : await this.#hear(request, tools, signal);
      this.#kept.delete(key);
      this.#kept.set(key, heard);
      for (const old of [...this.#kept.keys()].slice(0, -KEPT)) this.#kept.delete(old);
      const { title, seconds, hits, withoutHelper } = heard;
      const bars = await this.#bars(heard, request.count, signal);
      const seemsIn = await this.#seemsIn(heard, request.count, bars, signal);
      // From memory nothing above has looked at it.
      signal.throwIfAborted();
      return { title, seconds, hits, bars, seemsIn, withoutHelper };
    } finally {
      this.#tell(null);
    }
  }

  /** Ends the job that runs; false when none does. */
  stop(why = 'Reading the record was stopped'): boolean {
    if (!this.#running) return false;
    this.#running.abort(new UserError(why));
    return true;
  }

  /** Ends the job that runs and waits until nothing of it is left. */
  async close(): Promise<void> {
    const why = 'The program is closing';
    this.stop(why);
    this.#closing.abort(new UserError(why));
    await Promise.all([this.#over, this.#coming]);
  }

  async #bars(heard: Kept, { timeSig, bpm }: Count, signal: AbortSignal): Promise<Bars | null> {
    const { hits, seconds, hints } = heard;
    const meter = timeSig.join('/');
    let beats = heard.beats.get(meter);
    if (beats === undefined) {
      checkRoom(seconds, timeSig);
      beats = await countBeats(heard, { timeSig }, signal);
      heard.beats.set(meter, beats);
    }
    const bars = readBars(hits, beats, seconds, { bpm, hints });
    if (bars || beats.length === 0 || bpm === undefined) return bars;
    // None of the readings has that tempo: the hits are searched for it alone.
    const others = await countBeats(heard, { timeSig, bpm }, signal);
    const read = readBars(hits, beats, seconds, { hints });
    // Twice and half of what was read are for the player to choose, however well they fit. At any
    // other tempo the search finds something too, whether the record has it or not.
    const there =
      read && isOctave(bpm / read.bpm) ? others : others.filter((found) => isThere(found, beats));
    return readBars(hits, there, seconds, { bpm, hints });
  }

  async #seemsIn(heard: Kept, { timeSig, bpm }: Count, bars: Bars | null, signal: AbortSignal) {
    // With a tempo of the player's own the bars are not in question.
    if (!bars || bpm !== undefined || !isDoubtful(heard.hits, bars)) return null;
    const counted: { timeSig: TimeSig; bars: Bars | null }[] = [];
    for (const other of METERS) {
      if (other.join('/') === timeSig.join('/')) continue;
      // One after the other: each search has two threads and much memory of its own.
      counted.push({ timeSig: other, bars: await this.#bars(heard, { timeSig: other }, signal) });
    }
    return meterOfRecord(heard.hits, counted);
  }

  async #hear(request: RecordRequest, tools: RecordTools, signal: AbortSignal): Promise<Kept> {
    const { start = 0, end = Infinity, count } = request;
    if (end - start < 1) throw refused(TOO_SHORT);
    if (end !== Infinity && end - start > LONGEST_RECORD) throw refused(TOO_LONG);
    const model = drumModelPath(this.#configDir);
    const dir = await this.#workDir(dirname(model));
    try {
      const { fetchModel = fetchDrumModel, readDrums: read = readDrums } = this.#options;
      this.#tell({ step: 'fetch', part: 0 });
      const useless = new AbortController();
      const either = AbortSignal.any([signal, useless.signal]);
      const fetching = this.#sound(request, dir, either);
      const helping = this.#helper(signal);
      let sound: Awaited<typeof fetching>;
      try {
        const network = fetchModel(model, DRUM_MODEL, { signal: either });
        [sound] = await Promise.all([fetching, network]);
      } catch (error) {
        // One of them without the other is of no use, and the folder is about to go.
        useless.abort();
        await fetching.catch(() => {});
        throw error;
      }
      signal.throwIfAborted();
      this.#tell({ step: 'hear', part: 0 });
      const file = join(dir, 'record.wav');
      const length = await decode(tools.ffmpeg, sound.path, file, { start, end, signal });
      const { timeSig } = count;
      checkRoom(length, timeSig);
      // It may have come after all, while the sound was still on its way.
      const beatModel = (await helping) ?? this.#here;
      signal.throwIfAborted();
      const { hits, seconds, beats, hints } = await read(file, {
        model,
        beatModel,
        count: { timeSig },
        signal,
        onProgress: (part) => this.#tell({ step: 'hear', part }),
      });
      const found = new Map([[timeSig.join('/'), beats]]);
      const withoutHelper = beatModel === null;
      return { title: sound.title, hits, seconds, beats: found, hints, withoutHelper };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
        log.warn(`Drum reader: ${dir} could not be deleted`, error);
      });
    }
  }

  /**
   * The file of the second network, or null when it does not come in time: without it the beats are
   * found all the same, but the first one of the bar less often (65 of 100 instead of 90).
   */
  async #helper(signal: AbortSignal): Promise<string | null> {
    const { fetchModel = fetchDrumModel, patience: [first, later] = PATIENCE } = this.#options;
    const path = beatModelPath(this.#configDir);
    this.#coming ??= fetchModel(path, BEAT_MODEL, { signal: this.#closing.signal })
      .then(
        () => (this.#here = path),
        () => null,
      )
      .finally(() => (this.#coming = null));
    const enough = sleep(this.#waited ? later : first, null, { signal, ref: false });
    const file = await Promise.race([this.#coming, enough.catch(() => null)]);
    // One that was stopped has not waited.
    if (!signal.aborted) this.#waited ||= file === null;
    return file;
  }

  async #sound({ source, start, end = Infinity }: RecordRequest, dir: string, signal: AbortSignal) {
    if ('path' in source) return { path: source.path, title: soundName(source.path) };
    const ytdlp = this.#options.ytdlp ?? (await findExecutable('yt-dlp'));
    if (ytdlp === undefined) throw new UserError(NO_YTDLP);
    return await fetchSound(source.video, {
      ytdlp,
      dir,
      // Of a longer one a part can be read, which is refused later when it is too long as well.
      start,
      longest: end === Infinity ? LONGEST_RECORD : Infinity,
      onProgress: (part) => this.#tell({ step: 'fetch', part }),
      signal,
    });
  }

  /** A new empty folder; what a crash left behind of earlier ones goes first. */
  async #workDir(parent: string): Promise<string> {
    try {
      await mkdir(parent, { recursive: true });
      for (const name of await readdir(parent)) {
        if (name.startsWith(WORK)) await rm(join(parent, name), { recursive: true, force: true });
      }
      return await mkdtemp(join(parent, WORK));
    } catch (error) {
      log.error('Drum reader: no folder to work in', error);
      throw new UserError('The disk takes no new files: free some space and try again');
    }
  }
}

/** What `work` gives, or the reason of `signal` as soon as that is stopped. */
export function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

function checkRoom(seconds: number, timeSig: TimeSig) {
  if (roomForBeats(seconds, timeSig) <= MOST_ROOM) return;
  throw refused(`it is too long for bars of ${timeSig.join('/')}. ${IN_PARTS}`);
}

/** Whether one tempo is twice or half of another one, about as exactly as a tempo is shown. */
const isOctave = (ratio: number) => Math.abs(Math.abs(Math.log2(ratio)) - 1) < 0.05;

/** What a reading is kept under: a file that has changed since is another record. */
async function keyOf({ source, start = 0, end }: RecordRequest): Promise<string> {
  if ('video' in source) return JSON.stringify(['video', source.video, start, end]);
  const { path } = source;
  const why = await whyNotReadable(path);
  if (why) throw new UserError(`Could not read ${basename(path)}: ${why}`);
  const { size, mtimeMs, ctimeMs } = await stat(path);
  return JSON.stringify(['file', path, size, mtimeMs, ctimeMs, start, end]);
}

interface Cut {
  start: number;
  end: number;
  signal: AbortSignal;
}

/** Any sound file as the reader wants it, 44.1 kHz and as loud as it is; gives its seconds. */
async function decode(ffmpeg: string, from: string, to: string, { start, end, signal }: Cut) {
  const args = [
    ...['-v', 'error', '-y'],
    // A playlist dressed as a sound file must not make it fetch anything from the network.
    ...['-protocol_whitelist', 'file', '-ss', String(start), '-i', `file:${from}`],
    ...['-map', '0:a:0', '-map_metadata', '-1'],
    '-af',
    `aformat=sample_fmts=s16:sample_rates=${DRUM_RATE}:channel_layouts=mono|stereo`,
    ...['-t', String(Math.min(end - start, LONGEST_RECORD + 1))],
    ...['-c:a', 'pcm_s16le', '-f', 'wav', to],
  ];
  try {
    await runFfmpeg(ffmpeg, args, signal);
  } catch (error) {
    signal.throwIfAborted();
    log.warn(`Drum reader: ${from} could not be decoded`, String((error as Error).message));
    throw refused(whyNotDecoded(error));
  }
  const { frames } = await readWavInfo(to);
  if (frames < DRUM_RATE) throw refused(TOO_SHORT);
  if (frames > LONGEST_RECORD * DRUM_RATE) throw refused(TOO_LONG);
  return frames / DRUM_RATE;
}
