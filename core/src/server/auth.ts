// Every /api call needs the token and a local Host (DNS-rebinding guard).
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export function tokenMatches(given: string | undefined | null, token: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Bearer header; GET requests may also carry `?t=` (EventSource and links cannot set headers). */
export function requestToken(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length).trim();
  if (req.method === 'GET') return url.searchParams.get('t') ?? undefined;
  return undefined;
}
