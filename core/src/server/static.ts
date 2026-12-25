// The screen's built files (screen/dist), no auth; a small page when it is not built yet.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export function contentType(path: string): string {
  return TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

const PLACEHOLDER = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>KrasiBeats</title></head>
<body style="font-family: sans-serif; background: #FFF6E5; color: #111; padding: 2rem">
<h1>KrasiBeats core is running</h1>
<p>The screen is not built yet (screen/dist is missing).</p>
</body></html>
`;

// The window can run without Chromium's OS sandbox (Ubuntu blocks it unless a root-installed
// AppArmor profile allows it), so the page refuses anything that is not from the core itself.
// Styles stay 'unsafe-inline' because React sets inline styles; scripts never do.
export const SCREEN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': SCREEN_CSP,
  'X-Content-Type-Options': 'nosniff',
};

/** Resolved file inside `root` (symlinks followed), or null. */
export async function fileInside(root: string, rel: string): Promise<string | null> {
  try {
    const base = await realpath(root);
    const full = await realpath(join(base, rel));
    if (full !== base && !full.startsWith(base + sep)) return null;
    return (await stat(full)).isFile() ? full : null;
  } catch {
    return null;
  }
}

export async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  distDir: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (rel.includes('\u0000')) {
    res.writeHead(400).end();
    return;
  }
  const file =
    (rel && (await fileInside(distDir, rel))) || (await fileInside(distDir, 'index.html'));
  if (!file) {
    res.writeHead(200, HTML_HEADERS);
    res.end(req.method === 'HEAD' ? undefined : PLACEHOLDER);
    return;
  }
  const html = file.endsWith('.html');
  res.writeHead(200, {
    ...(html ? HTML_HEADERS : {}),
    'Content-Type': contentType(file),
    'Cache-Control': html ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
}
