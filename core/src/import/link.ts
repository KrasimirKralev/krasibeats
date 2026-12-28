// The sound of a YouTube video, fetched by the yt-dlp that is installed on the computer. What was
// pasted never reaches that program: the address is built again from the video's id.
import { spawn } from 'node:child_process';
import { nodeChildEnv } from '../agent/node-child.ts';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { INSTALL_YTDLP } from './video-in.ts';

export interface FetchedSound {
  path: string;
  title: string;
  /** As YouTube says; the file itself may be a little longer or shorter. */
  seconds: number;
}

export interface FetchOptions {
  /** Full path of yt-dlp. */
  ytdlp: string;
  /** An empty folder that is deleted afterwards. */
  dir: string;
  /** The second from which on it is read. */
  start?: number;
  /** A video that is longer than this from there on is not fetched (seconds). */
  longest: number;
  /** How much is here, 0 to 1. */
  onProgress?: (part: number) => void;
  signal?: AbortSignal;
}

/** More than 20 minutes in the best quality YouTube has. */
const MOST_BYTES = '200M';
/** The whole download; a slow line needs a minute or two. */
const LIMIT_MS = 10 * 60_000;
/** Enough for its reasons. */
const KEPT = 16 * 1024;

/**
 * YouTube turns down about one in three downloads, or asks whether this is a bot, whatever the video;
 * the next try mostly gets through.
 */
const BY_CHANCE = /http error 403|not a bot/i;
const TRIES = 6;
class TurnedDown extends UserError {}

/** What yt-dlp says, and what it means for the one who pasted the link. */
const REASONS: [RegExp, string][] = [
  [/private video|members|join this channel/i, 'the video is private'],
  [/confirm your age|age.restricted/i, 'YouTube shows it only to people who are signed in'],
  [/not a bot/i, 'YouTube wants a sign-in from this computer right now: try again later'],
  // Before the videos that are gone: it says that this one is not available, too.
  [
    /rate.?limit|try again later|http error 429|too many requests/i,
    'YouTube gives this computer nothing for now: try again in an hour',
  ],
  [/live event has ended/i, 'the broadcast is over, and its recording is not there yet'],
  [/in your country|geo.?restrict/i, 'it is blocked in this country'],
  [/premieres in|will begin|live event/i, 'it has not started yet'],
  [
    /name resolution|resolve host|timed out|unreachable|refused|unable to connect/i,
    'YouTube could not be reached: is this computer online?',
  ],
  [
    /http error 403/i,
    'YouTube does not hand out its sound right now. Try again later, or update yt-dlp',
  ],
  [
    /requested format|javascript|challenge/i,
    'YouTube has changed something: update yt-dlp and try again',
  ],
  [/unavailable|not available|removed|does not exist|terminated/i, 'there is no such video'],
  [/no space left/i, 'the disk is full'],
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const minutes = (seconds: number) => plural(Math.ceil(seconds / 60), 'minute');

function whyNot(said: string): string {
  const known = REASONS.find(([pattern]) => pattern.test(said));
  return known ? known[1] : 'yt-dlp could not fetch it: update yt-dlp and try again';
}

/** What to do about a record that is too long. */
export const IN_PARTS = 'The agent can read a part of it: say where it starts and ends';

export const NO_YTDLP =
  'Reading a link needs yt-dlp, which is not on this computer. ' +
  `Install it with: ${INSTALL_YTDLP}`;

/** Fetches the sound of the video `id` into `dir`. */
export async function fetchSound(id: string, opts: FetchOptions): Promise<FetchedSound> {
  for (let tries = 1; ; tries++) {
    try {
      return await fetchOnce(id, opts);
    } catch (error) {
      if (!(error instanceof TurnedDown) || tries === TRIES) throw error;
    }
  }
}

function fetchOnce(id: string, opts: FetchOptions): Promise<FetchedSound> {
  const { ytdlp, dir, start = 0, longest, onProgress, signal } = opts;
  const refuse = (why: string) => new UserError(`Could not read this link: ${why}`);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn(
      ytdlp,
      [
        // Only what stands here counts: a config file may name other formats and places.
        ...['--ignore-config', '--no-update', '--no-playlist', '--no-mtime', '--no-simulate'],
        ...['--print', 'pre_process:%(.{title,duration,live_status})j'],
        ...['--print', 'after_move:%(filepath)j'],
        ...['--progress', '--newline', '--progress-delta', '0.3'],
        ...['--progress-template', 'download:part %(progress._percent)s'],
        ...['--max-filesize', MOST_BYTES, '--socket-timeout', '15'],
        // YouTube hides its addresses behind scripts: this program is there to run them.
        ...['--js-runtimes', `node:${process.execPath}`],
        ...['-f', 'bestaudio/best', '-o', 'sound.%(ext)s'],
        ...['--', `https://www.youtube.com/watch?v=${id}`],
      ],
      {
        cwd: dir,
        env: { ...process.env, ...nodeChildEnv() },
        stdio: ['ignore', 'pipe', 'pipe'],
        // A group of its own: what it starts for YouTube's scripts has to end together with it.
        detached: true,
      },
    );
    let refused: unknown;
    let title = '';
    let seconds = 0;
    let path = '';
    let said = '';
    let rest = '';
    const stop = (why: unknown) => {
      refused ??= why;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // It is over already.
      }
    };
    const limit = setTimeout(() => stop(refuse('it took too long')), LIMIT_MS);
    const onAbort = () => stop(signal!.reason);
    signal?.addEventListener('abort', onAbort, { once: true });

    const line = (text: string) => {
      if (text.startsWith('part ')) {
        const percent = Number(text.slice(5));
        if (percent >= 0) onProgress?.(Math.min(1, percent / 100));
      } else if (text.startsWith('{')) {
        const info = JSON.parse(text) as Record<string, unknown>;
        title = typeof info.title === 'string' ? info.title : '';
        seconds = typeof info.duration === 'number' ? info.duration : 0;
        const live = info.live_status === 'is_live' || info.live_status === 'is_upcoming';
        if (live) stop(refuse('it is a live broadcast'));
        else if (seconds - start > longest) {
          const most = `at most ${minutes(longest)} are read at once`;
          stop(refuse(`it is ${minutes(seconds)} long, and ${most}. ${IN_PARTS}`));
        }
      } else if (text.startsWith('"')) path = JSON.parse(text) as string;
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      try {
        for (const text of lines) line(text);
      } catch (error) {
        log.error('yt-dlp said something that cannot be read', error);
        stop(refuse(whyNot('')));
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      said = (said + chunk).slice(-KEPT);
    });
    const settle = (error: unknown) => {
      clearTimeout(limit);
      signal?.removeEventListener('abort', onAbort);
      if (refused ?? error) return reject(refused ?? error);
      resolve({ path, title, seconds });
    };
    child.on('error', (error) => {
      log.error('yt-dlp did not start', error);
      refused ??= new UserError(NO_YTDLP);
      settle(refused);
    });
    child.on('close', (code) => {
      if (code === 0 && path) return settle(null);
      if (refused === undefined) log.warn(`yt-dlp ended with code ${code}`, said.trim());
      if (code === 0) return settle(refuse('its sound is too large'));
      const errors = said
        .split('\n')
        .filter((l) => l.startsWith('ERROR'))
        .join('\n');
      const why = refuse(whyNot(errors));
      settle(BY_CHANCE.test(errors) ? new TurnedDown(why.message) : why);
    });
  });
}
