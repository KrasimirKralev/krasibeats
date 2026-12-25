// A scratch KrasiBeats core for the agent battery, run as its own systemd user unit: the agent
// runner hands the core's whole environment to `claude`, so the core must not inherit the
// environment of whoever starts the battery. Config, runtime and songs live in the run folder.
import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { callCore, connectCore, CoreUnavailable } from '../../core/src/client/core-client.ts';
import type { CoreConnection } from '../../core/src/client/core-client.ts';
import type { AgentEvent } from '../../core/src/core.ts';
import { findExecutable } from '../../core/src/locations.ts';
import type { Song } from '../../core/src/model/types.ts';

const run = promisify(execFile);

export const REPO_DIR = join(import.meta.dirname, '..', '..');
export const TRACE_WRAPPER = join(import.meta.dirname, 'claude-trace.mjs');

export interface StackOptions {
  /** Everything of this stack lives under here. */
  root: string;
  unit: string;
  /** settings.json's `agent` part (claudePath, claudeConfigDir, model). */
  agent: { claudePath?: string; claudeConfigDir?: string; model?: string };
  lastSong?: string;
}

export interface SseEvent {
  type: string;
  data: unknown;
  at: number;
}

export interface Stack {
  root: string;
  unit: string;
  configDir: string;
  songsDir: string;
  traceDir: string;
  conn: CoreConnection;
  events: SseEvent[];
  call<T = unknown>(name: string, args?: object): Promise<T>;
  /** The call's error text, or null when it worked. */
  tryCall(name: string, args?: object): Promise<string | null>;
  song(): Promise<Song>;
  stop(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForCore(configDir: string, timeoutMs: number): Promise<CoreConnection> {
  const until = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < until) {
    try {
      const conn = await connectCore(configDir);
      const out = await callCore(conn, 'history', {});
      if (out.ok) return conn;
    } catch (error) {
      if (!(error instanceof CoreUnavailable)) throw error;
      last = error;
    }
    await sleep(250);
  }
  throw new Error(`The scratch core did not come up in time (${String(last)})`);
}

/** Keeps the SSE stream open and appends every event (the token goes in a header, not the URL). */
function followEvents(conn: CoreConnection, sink: SseEvent[]): AbortController {
  const abort = new AbortController();
  void (async () => {
    const res = await fetch(`${conn.baseUrl}/api/events`, {
      headers: { Authorization: `Bearer ${conn.token}`, Accept: 'text/event-stream' },
      signal: abort.signal,
    });
    if (!res.ok || !res.body) throw new Error(`events refused: HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const type = /^event: (.*)$/m.exec(block)?.[1];
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        // The 30 Hz streams would drown the record; the battery needs songs and agent events.
        if (!type || type === 'meters' || type === 'transport') continue;
        try {
          sink.push({ type, data: JSON.parse(data) as unknown, at: Date.now() });
        } catch {
          sink.push({ type, data, at: Date.now() });
        }
      }
    }
  })().catch((error: unknown) => {
    if (!abort.signal.aborted) process.stderr.write(`battery: events stopped: ${String(error)}\n`);
  });
  return abort;
}

export async function startStack(opts: StackOptions): Promise<Stack> {
  const xdgConfigHome = join(opts.root, 'cfg');
  const configDir = join(xdgConfigHome, 'krasibeats');
  const runtimeDir = join(opts.root, 'run');
  const songsDir = join(opts.root, 'songs');
  const traceDir = join(opts.root, 'traces');
  for (const dir of [configDir, runtimeDir, songsDir, traceDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  await chmod(runtimeDir, 0o700);
  const settings = {
    ...(opts.lastSong ? { lastSong: opts.lastSong } : {}),
    agent: opts.agent,
  };
  await writeFile(join(configDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
  // The unit does not inherit this shell's PATH, so the real claude is looked up here.
  const realClaude = process.env.KB_BATTERY_REAL_CLAUDE || (await findExecutable('claude'));
  await run('systemd-run', [
    '--user',
    '--collect',
    `--unit=${opts.unit}`,
    `--setenv=XDG_CONFIG_HOME=${xdgConfigHome}`,
    `--setenv=XDG_RUNTIME_DIR=${runtimeDir}`,
    `--setenv=KB_SONGS_DIR=${songsDir}`,
    `--setenv=KB_BATTERY_TRACE_DIR=${traceDir}`,
    ...(realClaude ? [`--setenv=KB_BATTERY_REAL_CLAUDE=${realClaude}`] : []),
    `--working-directory=${REPO_DIR}`,
    '/usr/bin/node',
    'core/src/main.ts',
    '--engine',
    'fake',
    '--port',
    '0',
  ]);
  let conn: CoreConnection;
  try {
    conn = await waitForCore(configDir, 30_000);
  } catch (error) {
    await stopUnit(opts.unit, opts.root);
    throw error;
  }
  const events: SseEvent[] = [];
  const abort = followEvents(conn, events);
  const call = async <T>(name: string, args: object = {}): Promise<T> => {
    const out = await callCore(conn, name, args);
    if (!out.ok) throw new Error(`${name} failed: ${out.error}`);
    return out.result as T;
  };
  return {
    root: opts.root,
    unit: opts.unit,
    configDir,
    songsDir,
    traceDir,
    conn,
    events,
    call,
    tryCall: async (name, args = {}) => {
      const out = await callCore(conn, name, args);
      return out.ok ? null : out.error;
    },
    song: async () => (await call<{ song: Song }>('song.get')).song,
    stop: async () => {
      abort.abort();
      await stopUnit(opts.unit, opts.root);
    },
  };
}

/** Stops our unit (saving the song) and keeps its log beside the run. */
async function stopUnit(unit: string, root: string): Promise<void> {
  await run('systemctl', ['--user', 'stop', unit]).catch(() => {});
  try {
    const { stdout } = await run(
      'journalctl',
      ['--user', '-u', unit, '--no-pager', '-o', 'short-iso'],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    await writeFile(join(root, `${unit}.log`), stdout);
  } catch {
    // The log is a nice-to-have.
  }
}

export function agentEvents(events: SseEvent[], turnId: string): AgentEvent[] {
  return events
    .filter((e) => e.type === 'agent' && (e.data as AgentEvent).turnId === turnId)
    .map((e) => e.data as AgentEvent);
}

export async function readJsonLines(file: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(file, 'utf8').catch(() => '');
  const lines: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // A torn last line when claude was killed.
    }
  }
  return lines;
}
