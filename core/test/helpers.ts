// Throwaway dirs for tests: always under ~/.cache/kb-test.*, never the user's real config or songs.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface TestEnv {
  root: string;
  home: string;
  xdgConfigHome: string;
  /** `$XDG_CONFIG_HOME/krasibeats` */
  configDir: string;
  runtimeDir: string;
  songsDir: string;
  /** Env for spawned processes (core, kb, fake claude). */
  env: NodeJS.ProcessEnv;
  cleanup(): Promise<void>;
}

export async function makeTempDir(label = 'tmp'): Promise<string> {
  const base = join(homedir(), '.cache');
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `kb-test.${label}-`));
}

export async function makeTestEnv(label = 'env'): Promise<TestEnv> {
  const root = await makeTempDir(label);
  const home = join(root, 'home');
  const xdgConfigHome = join(root, 'config');
  const runtimeDir = join(root, 'run');
  const songsDir = join(root, 'songs');
  for (const dir of [home, xdgConfigHome, runtimeDir, songsDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_RUNTIME_DIR: runtimeDir,
    KB_SONGS_DIR: songsDir,
  };
  delete env.KB_AGENT_GROUP;
  delete env.CLAUDE_CONFIG_DIR;
  return {
    root,
    home,
    xdgConfigHome,
    configDir: join(xdgConfigHome, 'krasibeats'),
    runtimeDir,
    songsDir,
    env,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/** Polls `check` until it returns a truthy value or the time runs out. */
export async function waitFor<T>(
  check: () => T | Promise<T>,
  { timeout = 5000, interval = 20, what = 'condition' } = {},
): Promise<NonNullable<T>> {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
