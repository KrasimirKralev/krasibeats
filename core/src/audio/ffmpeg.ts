// ffmpeg as a helper program: it decodes what is imported, encodes MP3 and measures loudness.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

/** Enough for its reports (loudness) and for the reason of a failure. */
const STDERR_KEPT = 64 * 1024;
/** No job here comes near this; a file on a network share that went away would hang for good. */
const LIMIT_MS = 15 * 60_000;

export class FfmpegError extends Error {
  override name = 'FfmpegError';
  /** Everything it wrote (its end, when that is long). */
  readonly stderr: string;
  /** `stopFfmpeg` ended it: the program is closing. */
  readonly stopped: boolean;
  constructor(stderr: string, fallback: string, stopped = false) {
    super(stderr.trim().split('\n').pop() || fallback);
    this.stderr = stderr;
    this.stopped = stopped;
  }
}

const running = new Set<ChildProcess>();
const ended = new WeakSet<ChildProcess>();

/**
 * Runs ffmpeg and returns what it wrote on stderr; its last line is the message of a failure. With
 * `signal` it can be ended before.
 */
export function runFfmpeg(ffmpeg: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn(ffmpeg, ['-nostdin', '-hide_banner', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    running.add(child);
    let stderr = '';
    const end = () => child.kill('SIGKILL');
    const limit = setTimeout(end, LIMIT_MS);
    signal?.addEventListener('abort', end, { once: true });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });
    const settle = (fail: FfmpegError | null) => {
      clearTimeout(limit);
      signal?.removeEventListener('abort', end);
      running.delete(child);
      if (signal?.aborted) reject(signal.reason);
      else if (fail) reject(fail);
      else resolve(stderr);
    };
    child.on('error', (error) => settle(new FfmpegError('', error.message)));
    child.on('close', (code, signal) => {
      const fallback = signal ? `it was ended (${signal})` : `exit code ${code}`;
      settle(code === 0 ? null : new FfmpegError(stderr, fallback, ended.has(child)));
    });
  });
}

/** Ends every run (Core.close: no helper outlives the core). */
export function stopFfmpeg(): void {
  for (const child of running) {
    ended.add(child);
    child.kill('SIGKILL');
  }
}
