// Hearing: what a track's or a clip's audio plays (docs/api.md, listen-types.ts).
// The main thread only resolves the clips and checks their files; reading, decoding and every
// number go to a worker thread, so the core keeps serving meters and guarding the takes.
import { stat } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { findAudioClip, findTrack } from '../model/lookup.ts';
import { takePath } from '../model/paths.ts';
import type { AudioClip, Beats, Song } from '../model/types.ts';
import type { AnalyseJob } from './listen-analyse.ts';
import type { RenderSource } from './listen-render.ts';
import { listenText } from './listen-text.ts';
import type { ListenData, ListenResult } from './listen-types.ts';
import { WavError, readWavInfo } from './wav.ts';

export interface ListenRequest {
  song: Song;
  songDir: string;
  /** Exactly one of the two: an audio track (its clips as they play) or one audio clip. */
  trackId?: string;
  clipId?: string;
  /** Song beats; default: from the first to the last audio of the target. */
  start?: Beats;
  end?: Beats;
  /** Also read the playing note by note (ListenData.riff): about twice the work. */
  riff?: boolean;
  /**
   * Give up after this long, waiting in line included (a command holding the core's queue asks
   * for 20 s, or 40 s with `riff`, so stop and record never wait longer than that behind a hearing).
   */
  timeoutMs?: number;
}

/** Longest span heard in one call (memory: 16 kHz mono floats, about 115 MB at this length). */
const MAX_SECONDS = 30 * 60;
/** A worker that has not answered by then is stopped (a 3-minute track takes about a second). */
const WORKER_TIMEOUT_MS = 120_000;

interface Plan {
  job: AnalyseJob;
  /** "track 1 Track" / "clip Take 3": for the text. */
  label: string;
}

function readable(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') return 'the file is missing';
  if (code === 'EACCES') return 'the file may not be read';
  if (code === 'EISDIR') return 'it is a folder, not a file';
  if (error instanceof WavError)
    return error.message.charAt(0).toLowerCase() + error.message.slice(1);
  return 'the file cannot be opened';
}

async function plan(request: ListenRequest): Promise<Plan> {
  const { song, songDir } = request;
  if ((request.trackId === undefined) === (request.clipId === undefined)) {
    throw new UserError('Give exactly one of trackId or clipId');
  }
  let clips: AudioClip[];
  let label: string;
  if (request.trackId !== undefined) {
    const track = findTrack(song, request.trackId);
    if (track.kind !== 'audio') {
      throw new UserError(`Track ${track.name} is a drum track: it has no audio to hear`);
    }
    clips = track.clips.filter((c): c is AudioClip => c.kind === 'audio');
    if (clips.length === 0) throw new UserError(`Track ${track.name} has no audio clips`);
    label = `track ${track.name}`;
  } else {
    const { clip } = findAudioClip(song, request.clipId!);
    clips = [clip];
    label = `clip ${clip.name}`;
  }
  clips = [...clips].sort((a, b) => a.start - b.start);
  const spb = 60 / song.tempo;
  const first = clips[0]!.start;
  const last = Math.max(...clips.map((c) => c.start + c.length));
  const start = request.start ?? first;
  const end = request.end ?? last;
  if (!(end > start)) throw new UserError('The end must be after the start');
  if (start < 0) throw new UserError('The start cannot be before the song start');
  if ((end - start) * spb > MAX_SECONDS) {
    throw new UserError('That span is longer than 30 minutes: hear it in parts');
  }
  const inSpan = clips.filter((c) => c.start < end - 1e-9 && c.start + c.length > start + 1e-9);
  if (inSpan.length === 0) {
    throw new UserError(`The ${label} has no audio between beat ${start} and beat ${end}`);
  }
  const sources: RenderSource[] = [];
  for (const clip of inSpan) {
    const take = clip.takes[clip.activeTake];
    if (!take) throw new UserError(`Clip ${clip.name} has no take to hear`);
    const file = takePath(songDir, take.file);
    try {
      await readWavInfo(file);
    } catch (error) {
      log.warn(`Hearing: ${file} cannot be read`, error);
      throw new UserError(
        `The recording of clip ${clip.name} (${take.file}) cannot be read: ${readable(error)}`,
      );
    }
    const from = Math.max(start, clip.start);
    const to = Math.min(end, clip.start + clip.length);
    sources.push({
      clipId: clip.id,
      clipName: clip.name,
      takeFile: take.file,
      file,
      fileStartSec: take.offset + (from - clip.start) * spb,
      outStartSec: (from - start) * spb,
      durationSec: (to - from) * spb,
      gainDb: clip.gain,
      fadeInSec: clip.fadeIn,
      fadeOutSec: clip.fadeOut,
      clipTimeStartSec: (from - clip.start) * spb,
      clipDurationSec: clip.length * spb,
    });
  }
  return {
    job: {
      sources,
      start,
      end,
      tempo: song.tempo,
      timeSig: song.timeSig,
      regions: regionsOf(inSpan, start, end, spb),
      ...(request.riff ? { riff: true } : {}),
    },
    label,
  };
}

/**
 * Stretches judged by themselves: one per clip, except that clips which touch and go on in the
 * same file where the one before stopped (a take split into pieces) are one stretch.
 */
function regionsOf(
  clips: AudioClip[],
  start: Beats,
  end: Beats,
  spb: number,
): AnalyseJob['regions'] {
  const out: { start: Beats; end: Beats; file: string; fileEnd: number }[] = [];
  for (const clip of clips) {
    const take = clip.takes[clip.activeTake]!;
    const from = Math.max(start, clip.start);
    const to = Math.min(end, clip.start + clip.length);
    const prev = out[out.length - 1];
    const fileAtStart = take.offset + (from - clip.start) * spb;
    if (
      prev &&
      Math.abs(prev.end - from) < 1e-6 &&
      prev.file === take.file &&
      Math.abs(prev.fileEnd - fileAtStart) < 0.001
    ) {
      prev.end = to;
      prev.fileEnd = take.offset + (to - clip.start) * spb;
      continue;
    }
    out.push({
      start: from,
      end: to,
      file: take.file,
      fileEnd: take.offset + (to - clip.start) * spb,
    });
  }
  return out.map((r) => ({ start: r.start, end: r.end }));
}

/**
 * The last hearings that read every note: the ways of a bass are tried one after the other on the
 * same recording, and each would take as long as the first (seconds for a whole song).
 */
const KEEP = 2;
const kept: { key: string; data: ListenData }[] = [];

/** The whole question, with the state of its files: a take cut or restored by hand is another one. */
async function keyOf(job: AnalyseJob): Promise<string> {
  const files = await Promise.all(
    job.sources.map(async ({ file }) => {
      // ctime as well: a copy that is put back can carry the old time and size.
      const { mtimeMs, ctimeMs, size } = await stat(file);
      return [mtimeMs, ctimeMs, size];
    }),
  );
  return JSON.stringify([job, files]);
}

type WorkerReply = { ok: true; data: ListenData } | { ok: false; message: string };

/** At most this many hearings wait behind the running one, so the line cannot grow without end. */
const MAX_WAITING = 2;

interface Pending {
  job: AnalyseJob;
  resolve: (data: ListenData) => void;
  reject: (error: Error) => void;
  /** Ends the running worker with this error (set while it runs). */
  stop?: (error: Error) => void;
  /** When it joined the line, and when its worker started (ms of the process clock). */
  queuedAt: number;
  startedAt?: number;
}

/** What a caller hears when its worker could not be made or sent its job. */
const START_FAILED = 'Hearing failed to start: try again in a moment';
/** What a caller hears when the wait behind another hearing used most of its time. */
const ANOTHER_RAN = 'Another hearing ran first and the time ran out: try again in a moment';

/** One at a time: a second request waits (the laptop runs hot; each takes about a second). */
const waiting: Pending[] = [];
/**
 * The next one, while the old worker's thread still exits. It has left `waiting` as soon as the
 * hearing before it was answered, so that a new hearing is not refused for a place that is free.
 */
let starting: Pending | null = null;
/** The hearing being answered now. */
let running: Pending | null = null;
/**
 * Set from a worker's start until its thread has exited, which can be a moment after its hearing
 * was answered: the next hearing starts only then.
 */
let threadBusy: Promise<void> | null = null;

/** Moves the first one in line to the start, if nothing runs or starts already. */
function callNext(): void {
  if (!running) starting ??= waiting.shift() ?? null;
}

/** Takes a hearing that has not started out of the line; false when it is not in it. */
function leaveLine(p: Pending): boolean {
  if (starting === p) {
    starting = null;
    callNext();
    return true;
  }
  const at = waiting.indexOf(p);
  if (at < 0) return false;
  waiting.splice(at, 1);
  return true;
}

function pump(): void {
  callNext();
  if (threadBusy || !starting) return;
  const next = starting;
  starting = null;
  running = next;
  next.startedAt = performance.now();
  // Only the place moves up here. The start waits for the thread's end: a worker that could not
  // be made answers before `threadBusy` is set, and pump() would then start two.
  const answered = () => {
    if (running !== next) return;
    running = null;
    callNext();
  };
  // runWorker settles its job itself; should it still throw, that one caller fails and the next
  // one runs: a stuck line would fail every later hearing until a restart.
  threadBusy = runWorker(next, answered)
    .catch((error: unknown) => {
      log.error('Hearing worker failed', error);
      next.reject(new UserError(START_FAILED));
    })
    .finally(() => {
      answered();
      threadBusy = null;
      pump();
    });
}

/** The longest the next hearing waits for the old worker's thread to exit. */
const EXIT_WAIT_MS = 5_000;

/**
 * Stops the worker; resolves once its thread has exited (at once if it already has): only then
 * may the next hearing start, as two workers can hold about 115 MB each. A thread
 * that never exits must not hold the line for good, so at most EXIT_WAIT_MS.
 */
function exited(worker: Worker): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      log.warn(`Hearing worker had not exited after ${EXIT_WAIT_MS} ms: the next one starts`);
      resolve(undefined);
    }, EXIT_WAIT_MS);
    // Never keeps a closing core alive.
    timer.unref();
  });
  return Promise.race([worker.terminate(), late]).finally(() => clearTimeout(timer));
}

/**
 * Runs one job in a fresh worker; settles the job (then calls `answered`) and resolves when the
 * worker is gone.
 */
function runWorker(p: Pending, answered: () => void): Promise<void> {
  return new Promise<void>((done) => {
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      p.stop = undefined;
      const gone = worker ? exited(worker) : Promise.resolve();
      fn();
      answered();
      void gone.then(
        () => done(),
        (error: unknown) => {
          log.warn(`Hearing worker did not stop cleanly: ${String(error)}`);
          done();
        },
      );
    };
    try {
      const w = new Worker(new URL('./listen-worker.ts', import.meta.url));
      worker = w;
      timer = setTimeout(() => {
        finish(() => p.reject(new UserError('Hearing took too long and was stopped')));
      }, WORKER_TIMEOUT_MS);
      p.stop = (error) => finish(() => p.reject(error));
      w.once('message', (reply: WorkerReply) => {
        if (reply.ok) finish(() => p.resolve(reply.data));
        else {
          log.error(`Hearing failed: ${reply.message}`);
          finish(() =>
            p.reject(new UserError('Hearing failed: the recording could not be analysed')),
          );
        }
      });
      w.once('error', (error) => {
        log.error('Hearing worker crashed', error);
        finish(() =>
          p.reject(new UserError('Hearing failed: the recording could not be analysed')),
        );
      });
      w.once('exit', (code) => {
        if (!settled) log.warn(`Hearing worker exited with code ${code}`);
        finish(() => p.reject(new UserError('Hearing stopped unexpectedly')));
      });
      w.postMessage(p.job);
    } catch (error) {
      // No known trigger (no thread left, a job that cannot be sent), but then only this one
      // caller fails and the line goes on.
      log.error('Could not start a hearing worker', error);
      finish(() => p.reject(new UserError(START_FAILED)));
    }
  });
}

function inWorker(job: AnalyseJob, deadline?: { ms: number; error: Error }): Promise<ListenData> {
  if (waiting.length >= MAX_WAITING) {
    return Promise.reject(new UserError('Two hearings are already waiting: try again in a moment'));
  }
  return new Promise<ListenData>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const p: Pending = {
      job,
      queuedAt: performance.now(),
      resolve: (data) => {
        clearTimeout(timer);
        resolve(data);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    };
    if (deadline) {
      // The deadline covers the wait in line too: a job still waiting leaves the line, with words
      // that say why (its own stretch had nothing to do with it). One that has started
      // is to blame only when its own work, not the wait, took most of the time.
      timer = setTimeout(() => {
        if (leaveLine(p)) {
          p.reject(new UserError('Another hearing is still running: try again in a moment'));
          return;
        }
        const waitedMs = (p.startedAt ?? p.queuedAt) - p.queuedAt;
        p.stop?.(waitedMs > deadline.ms / 2 ? new UserError(ANOTHER_RAN) : deadline.error);
      }, deadline.ms);
    }
    waiting.push(p);
    pump();
  });
}

/** How many hearings run and wait now (tests wait on it instead of guessing a delay). */
export function hearingsInLine(): { running: number; waiting: number } {
  return { running: running ? 1 : 0, waiting: waiting.length + (starting ? 1 : 0) };
}

/** Ends the running hearing and every waiting one (Core.close: no worker outlives the core). */
export function stopHearing(): void {
  const error = new UserError('The hearing was stopped');
  const line = [...(starting ? [starting] : []), ...waiting.splice(0)];
  starting = null;
  for (const p of line) p.reject(error);
  running?.stop?.(error);
}

export async function listen(request: ListenRequest): Promise<ListenResult> {
  const { job, label } = await plan(request);
  const key = job.riff ? await keyOf(job) : undefined;
  const before = kept.find((k) => k.key === key);
  if (before) return { data: structuredClone(before.data), text: listenText(before.data, label) };
  // "A shorter stretch" only for a caller who picked one: MAKE DRUMS / MAKE BASS in the window
  // hears the whole track and has no stretch to pick.
  const picked = request.start !== undefined || request.end !== undefined;
  const words =
    `${label[0]!.toUpperCase()}${label.slice(1)} took too long to hear` +
    (picked ? ': try a shorter stretch' : '');
  const data = await inWorker(
    job,
    request.timeoutMs === undefined
      ? undefined
      : { ms: request.timeoutMs, error: new UserError(words) },
  );
  if (key !== undefined) {
    kept.unshift({ key, data: structuredClone(data) });
    kept.length = Math.min(kept.length, KEEP);
  }
  return { data, text: listenText(data, label) };
}
