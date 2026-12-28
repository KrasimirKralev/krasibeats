// Where things live for the core and `kb`: config dir, runtime dir (engine socket), songs dir,
// and helper programs (ffmpeg, claude).
import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { Settings } from './store/settings.ts';

export interface CorePaths {
  /** $XDG_CONFIG_HOME (default ~/.config) */
  xdgConfigHome: string;
  /** $XDG_CONFIG_HOME/krasibeats: settings.json, token, core.json */
  configDir: string;
  /** $XDG_RUNTIME_DIR (default /run/user/<uid>): the engine socket lives under it */
  runtimeDir: string;
}

function home(env: NodeJS.ProcessEnv): string {
  return env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
}

// The XDG spec says relative values are invalid and must be ignored.
function absoluteOr(value: string | undefined, fallback: string): string {
  return value && isAbsolute(value) ? value : fallback;
}

export function corePaths(env: NodeJS.ProcessEnv = process.env): CorePaths {
  const xdgConfigHome = absoluteOr(env.XDG_CONFIG_HOME, join(home(env), '.config'));
  const runtimeDir = absoluteOr(env.XDG_RUNTIME_DIR, join('/run/user', String(userInfo().uid)));
  return { xdgConfigHome, configDir: join(xdgConfigHome, 'krasibeats'), runtimeDir };
}

/** KB_SONGS_DIR, else settings.songsDir, else ~/Music/KrasiBeats. */
export function songsDirFor(settings: Settings, env: NodeJS.ProcessEnv = process.env): string {
  const expand = (path: string) => (path.startsWith('~/') ? join(home(env), path.slice(2)) : path);
  for (const candidate of [env.KB_SONGS_DIR, settings.songsDir]) {
    if (candidate && isAbsolute(expand(candidate))) return expand(candidate);
  }
  return join(home(env), 'Music', 'KrasiBeats');
}

/** Whether `path` is a file this computer can run (a folder is not). */
export async function isProgram(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The program's version: package.json lies beside core/, in a checkout and a packaged copy. */
export async function programVersion(): Promise<string> {
  try {
    const file = join(import.meta.dirname, '..', '..', 'package.json');
    const { version } = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : 'unknown';
  } catch {
    return 'unknown';
  }
}

const ownPrograms = (env: NodeJS.ProcessEnv): string => join(home(env), '.local', 'bin');

/** The first executable `name` on PATH, then in ~/.local/bin (user units often lack it on PATH). */
export async function findExecutable(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const dirs = [...(env.PATH ?? '').split(delimiter), ownPrograms(env)];
  for (const dir of dirs) {
    if (!dir || !isAbsolute(dir)) continue;
    const path = join(dir, name);
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      // Not here.
    }
  }
  return undefined;
}

/**
 * yt-dlp, first of all the one that `pipx` put into ~/.local/bin: the system's own is often too old
 * for YouTube, and the one that was installed because of that must not lose against it.
 */
export function findYtdlp(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  return findExecutable('yt-dlp', {
    ...env,
    PATH: `${ownPrograms(env)}${delimiter}${env.PATH ?? ''}`,
  });
}
