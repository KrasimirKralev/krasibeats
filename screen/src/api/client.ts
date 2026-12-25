// POST /api/cmd with the Bearer token. The token comes from the shell or the #t= hash (see
// startup.ts) and stays in memory.
import type { TokenSource } from './startup.ts';

let token = '';
let source: TokenSource = 'hash';
let held = false;

export function setToken(value: string, from: TokenSource = 'hash'): void {
  token = value;
  source = from;
  held = false;
}

/**
 * The window lost its core: whatever answers on the port now may not be it, so the token is not
 * sent again until the shell has checked the core and handed one over.
 */
export function holdToken(): void {
  held = true;
}

/** Where the token came from: an empty one from the shell means the core could not be checked. */
export function tokenSource(): TokenSource {
  return source;
}

export function getToken(): string {
  return token;
}

export function authHeader(): Record<string, string> {
  return held ? {} : { Authorization: `Bearer ${token}` };
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

interface OkBody {
  ok: true;
  result?: unknown;
  rev?: number;
}

function isOk(body: unknown): body is OkBody {
  return typeof body === 'object' && body !== null && (body as { ok?: unknown }).ok === true;
}

function errorText(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const err = (body as { error?: unknown }).error;
  if (typeof err === 'string') return err;
  if (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { message?: unknown }).message === 'string'
  ) {
    return (err as { message: string }).message;
  }
  return null;
}

export async function call<T = unknown>(
  name: string,
  args: object = {},
): Promise<{ result: T; rev: number }> {
  if (held) throw new ApiError('The KrasiBeats core is not reachable.', 0);
  let res: Response;
  try {
    res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ name, args }),
    });
  } catch (err) {
    console.error(`command ${name}: core not reachable`, err);
    throw new ApiError('The KrasiBeats core is not reachable.', 0);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401)
    throw new ApiError('The core did not accept this window (bad token).', 401);
  if (res.status === 403) throw new ApiError('The core refused this window (host check).', 403);
  if (!res.ok || !isOk(body)) {
    const message = errorText(body) ?? `${name} failed (HTTP ${res.status}).`;
    console.error(`command ${name} failed`, res.status, body);
    throw new ApiError(message, res.status);
  }
  return { result: body.result as T, rev: typeof body.rev === 'number' ? body.rev : -1 };
}
