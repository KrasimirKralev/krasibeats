// How `kb` reaches a running core: port from core.json, token from the 0600 token file, sent as a
// Bearer header (never in a URL or on a command line).
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import { text } from 'node:stream/consumers';
import { readCoreInfo, readToken } from '../store/settings.ts';
import type { CoreInfo } from '../store/settings.ts';

// The window's port-owner check (app/core-check.cjs), shared so kb and the window agree.
const { ownsPort } = createRequire(import.meta.url)('../../../app/core-check.cjs') as {
  ownsPort: (pid: unknown, port: unknown) => boolean;
};

export interface CoreConnection {
  baseUrl: string;
  token: string;
  port: number;
  pid: number;
}

/** The core is not running or not answering: a plain message for the user. */
export class CoreUnavailable extends Error {}

export type CallOutcome =
  { ok: true; result: unknown; rev: number } | { ok: false; error: string; status: number };

// Also what an agent reads: it can start the sound without a window by itself.
const NOT_RUNNING =
  'The KrasiBeats core is not running: open KrasiBeats, or start it without its window with ' +
  '"systemctl --user start krasibeats-engine krasibeats-core"';

/** The core that runs with these settings, or null: a crashed one leaves core.json behind. */
export async function runningCore(configDir: string): Promise<CoreInfo | null> {
  const info = await readCoreInfo(configDir);
  return info && ownsPort(info.pid, info.port) ? info : null;
}

export async function connectCore(configDir: string): Promise<CoreConnection> {
  const info = await readCoreInfo(configDir);
  if (!info) throw new CoreUnavailable(`${NOT_RUNNING} (no core.json in ${configDir})`);
  // A crashed core leaves core.json behind: whoever took its port must not get the token.
  if (!ownsPort(info.pid, info.port)) {
    throw new CoreUnavailable(
      `${NOT_RUNNING} (pid ${info.pid} in core.json does not hold port ${info.port})`,
    );
  }
  let token: string;
  try {
    token = await readToken(configDir);
  } catch {
    throw new CoreUnavailable(`Cannot read the KrasiBeats token in ${configDir}`);
  }
  return { baseUrl: `http://127.0.0.1:${info.port}`, token, port: info.port, pid: info.pid };
}

function notAnswering(conn: CoreConnection): CoreUnavailable {
  return new CoreUnavailable(
    `The KrasiBeats core is not answering on port ${conn.port} (pid ${conn.pid}): ` +
      '"krasibeats doctor" says what to do',
  );
}

/**
 * Sends a command and waits for its answer, however long that takes: the core answers at the end,
 * and the stems of a long song need more than the five minutes after which `fetch` gives up.
 */
async function post(
  conn: CoreConnection,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; text: string }> {
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    request(`${conn.baseUrl}/api/cmd`, { method: 'POST', headers, agent: false })
      .on('response', resolve)
      .on('error', reject)
      .end(body);
  });
  return { status: res.statusCode ?? 0, text: await text(res) };
}

interface CommandAnswer {
  ok?: boolean;
  result?: unknown;
  rev?: number;
  error?: string;
}

function parsedAnswer(json: string): CommandAnswer | null {
  try {
    return JSON.parse(json) as CommandAnswer | null;
  } catch {
    return null;
  }
}

export async function callCore(
  conn: CoreConnection,
  name: string,
  args: unknown,
  group?: string,
): Promise<CallOutcome> {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${conn.token}`,
    ...(group ? { 'X-KB-Group': group } : {}),
  };
  const answer = await post(conn, headers, JSON.stringify({ name, args: args ?? {} })).catch(() => {
    throw notAnswering(conn);
  });
  const { status } = answer;
  const said = parsedAnswer(answer.text);
  if (status === 200 && said?.ok) return { ok: true, result: said.result, rev: said.rev ?? 0 };
  return { ok: false, status, error: said?.error ?? `HTTP ${status}` };
}

/** Reads the first SSE events with the given names (the core sends hello and song on connect). */
export async function readFirstEvents(
  conn: CoreConnection,
  names: string[],
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  const found: Record<string, unknown> = {};
  try {
    const res = await fetch(`${conn.baseUrl}/api/events`, {
      headers: { Authorization: `Bearer ${conn.token}`, Accept: 'text/event-stream' },
      signal: abort.signal,
    });
    if (!res.ok || !res.body) {
      throw new CoreUnavailable(`The core refused its events (HTTP ${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new CoreUnavailable('The core closed its event stream');
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        if (event && names.includes(event) && !(event in found)) found[event] = JSON.parse(data);
        if (names.every((n) => n in found)) return found;
      }
    }
  } catch (error) {
    if (error instanceof CoreUnavailable) throw error;
    if (abort.signal.aborted) throw new CoreUnavailable('The core did not send its status in time');
    throw notAnswering(conn);
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
