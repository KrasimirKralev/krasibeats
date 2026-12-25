// The real core for the screen specs: attach to a running one (KB_REAL_CORE_CONFIG = its
// config dir), or start core/src/main.ts (KB_REAL_CORE_MAIN overrides the path) with the fake
// engine in throwaway dirs under ~/.cache. The token is read from its 0600 file, never passed on
// a command line, and the core's agent is pointed at /bin/false: no real `claude` runs in tests.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';

export interface RealCore {
  url: string;
  token: string;
  cmd<T = any>(name: string, args?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

const MAIN =
  process.env.KB_REAL_CORE_MAIN ??
  fileURLToPath(new URL('../../core/src/main.ts', import.meta.url));

async function waitForFile(
  path: string,
  child: ChildProcess | null,
  timeoutMs = 15_000,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (child && child.exitCode !== null) throw new Error(`core exited with ${child.exitCode}`);
    if (Date.now() > until) throw new Error(`no ${path} after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function attach(configDir: string, close: () => Promise<void>): Promise<RealCore> {
  const info = JSON.parse(await readFile(join(configDir, 'core.json'), 'utf8')) as { port: number };
  const token = (await readFile(join(configDir, 'token'), 'utf8')).trim();
  const url = `http://127.0.0.1:${info.port}`;
  const cmd = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await fetch(`${url}/api/cmd`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name, args }),
    });
    const body = (await res.json()) as { ok: boolean; result?: unknown; error?: string };
    if (!body.ok) throw new Error(`${name}: ${body.error}`);
    return body.result as any;
  };
  return { url, token, cmd, close };
}

/** The specs make and change songs: only a throwaway core under ~/.cache/kb-test.* will do. */
export function assertThrowaway(configDir: string): void {
  const inside = resolve(configDir).startsWith(join(homedir(), '.cache', 'kb-test.'));
  if (!inside) throw new Error(`refusing ${configDir}: a test core lives under ~/.cache/kb-test.*`);
}

/** Null when there is no real core to test against (the specs then skip). */
export async function realCore(): Promise<RealCore | null> {
  const given = process.env.KB_REAL_CORE_CONFIG;
  if (given) {
    assertThrowaway(given);
    return attach(given, async () => {});
  }
  if (!existsSync(MAIN)) return null;
  const base = join(homedir(), '.cache');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'kb-test.screen-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(root, 'home'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_RUNTIME_DIR: join(root, 'run'),
    KB_SONGS_DIR: join(root, 'songs'),
  };
  // Nothing of the user's Claude setup may reach the core's agent.
  for (const name of Object.keys(env)) {
    if (/^(CLAUDE|ANTHROPIC)_|^KB_AGENT_GROUP$/.test(name)) delete env[name];
  }
  const configDir = join(root, 'config', 'krasibeats');
  for (const dir of [join(root, 'home'), join(root, 'run'), join(root, 'songs'), configDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const settings = { agent: { claudePath: '/bin/false' } };
  await writeFile(join(configDir, 'settings.json'), `${JSON.stringify(settings)}\n`, {
    mode: 0o600,
  });
  const child = spawn(process.execPath, [MAIN, '--engine', 'fake', '--port', '0'], {
    env,
    stdio: 'ignore',
  });
  await waitForFile(join(configDir, 'core.json'), child);
  await waitForFile(join(configDir, 'token'), child);
  return attach(configDir, async () => {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
    await rm(root, { recursive: true, force: true });
  });
}

/** One real core for a spec file, which its tests take turns on (`mode: 'serial'`). */
export const test = base.extend<{}, { real: RealCore | null }>({
  real: [
    async ({}, use) => {
      const core = await realCore();
      await use(core);
      await core?.close();
    },
    { scope: 'worker' },
  ],
});
