// The core's HTTP API (docs/api.md) on 127.0.0.1: POST /api/cmd, GET /api/events (SSE),
// /api/peaks, /api/file, and the screen's static files.
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { FRAMES_PER_PEAK, getPeaks } from '../audio/peaks.ts';
import type { Core } from '../core.ts';
import type { EngineRequestBody } from '../engine/engine.ts';
import { isUserError } from '../errors.ts';
import { log } from '../log.ts';
import { isSafeTakeFile } from '../model/paths.ts';
import { removeCoreInfo, writeCoreInfo } from '../store/settings.ts';
import { hostAllowed, requestToken, tokenMatches } from './auth.ts';
import { SseHub } from './sse.ts';
import { contentType, fileInside, serveStatic } from './static.ts';

export const BODY_LIMIT = 5 * 1024 * 1024;

export interface ServerOptions {
  core: Core;
  token: string;
  /** 0 = any free port; a busy port falls back to any free port. */
  port: number;
  distDir: string;
  /** Where core.json goes; omitted in tests that do not need discovery. */
  configDir?: string;
}

export interface CoreServer {
  port: number;
  server: Server;
  hub: SseHub;
  close(): Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

/** One line: a reason may quote whatever was sent, so it is cut and never shows the token. */
function logRefused(name: string, reason: string, token: string): void {
  const line = `Refused ${name}: ${reason}`
    .replaceAll(token, '…')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ');
  log.warn(line.length > 300 ? `${line.slice(0, 300)}…` : line);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > BODY_LIMIT) throw new HttpError(413, 'Request body is larger than 5 MB');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new HttpError(413, 'Request body is larger than 5 MB');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON');
  }
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

export async function startServer(opts: ServerOptions): Promise<CoreServer> {
  const { core, token, distDir } = opts;
  const hub = new SseHub();
  let port = 0;

  const onSong = (data: unknown) => hub.broadcast('song', data);
  const onSaved = (data: unknown) => hub.broadcast('saved', data);
  const onEngine = (data: unknown) => hub.broadcast('engine', data);
  const onAgent = (data: unknown) => hub.broadcast('agent', data);
  const onRecording = (data: unknown) => hub.broadcast('recording', data);
  const onRecorded = (data: unknown) => hub.broadcast('recorded', data);
  const onReading = (data: unknown) => hub.broadcast('reading', data);
  const onTransport = (data: unknown) => hub.broadcast('transport', data, true);
  const onMeters = (data: unknown) => hub.broadcast('meters', data, true);
  core.on('song', onSong);
  core.on('saved', onSaved);
  core.on('engine', onEngine);
  core.on('agent', onAgent);
  core.on('recording', onRecording);
  core.on('recorded', onRecorded);
  core.on('reading', onReading);
  core.on('transport', onTransport);
  core.on('meters', onMeters);

  const helloEvent = () => ({
    rev: core.rev,
    engine: {
      connected: core.engine.connected,
      driver: core.engine.info?.driver ?? null,
      deviceOk: core.deviceOk,
      ...(core.audio.device ? { device: core.audio.device } : {}),
      sampleRate: core.engine.info?.sampleRate ?? core.song.sampleRate,
    },
    ...(core.startNotice ? { notice: core.startNotice } : {}),
  });

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (!tokenMatches(requestToken(req, url), token)) {
      sendJson(res, 401, { ok: false, error: 'Missing or wrong token' });
      return;
    }
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case 'POST /api/cmd': {
        const body = (await readJsonBody(req)) as { name?: unknown; args?: unknown };
        if (typeof body !== 'object' || body === null || typeof body.name !== 'string') {
          throw new HttpError(400, 'The body needs {"name": string, "args": object}');
        }
        const groupHeader = req.headers['x-kb-group'];
        const group = typeof groupHeader === 'string' && groupHeader ? groupHeader : undefined;
        try {
          const { result, rev } = await core.execute(
            body.name,
            body.args ?? {},
            group ? { group } : {},
          );
          sendJson(res, 200, { ok: true, result, rev });
        } catch (error) {
          if (isUserError(error)) {
            logRefused(body.name, error.message, token);
            sendJson(res, 400, { ok: false, error: error.message });
            return;
          }
          throw error;
        }
        return;
      }
      case 'POST /api/test/virtual': {
        // Test hook: the engine takes one socket client (the core), so tests reach its virtual
        // driver through here. Not a command (no undo, no MCP); a real device refuses virtual.*.
        const body = (await readJsonBody(req)) as Record<string, unknown> | null;
        const isObject = typeof body === 'object' && body !== null && !Array.isArray(body);
        if (!isObject || typeof body.type !== 'string' || !body.type.startsWith('virtual.')) {
          throw new HttpError(400, 'The body needs {"type": "virtual.…", …}');
        }
        // The client numbers requests itself; a caller's id would collide with its own.
        const { id: _id, ...request } = body;
        try {
          const result = await core.engineCall(request as unknown as EngineRequestBody);
          sendJson(res, 200, { ok: true, result });
        } catch (error) {
          if (isUserError(error)) {
            sendJson(res, 400, { ok: false, error: error.message });
            return;
          }
          throw error;
        }
        return;
      }
      case 'GET /api/events': {
        // A screen reopened mid-take must learn the running take, not only that the engine rolls.
        const take = core.recorder.current;
        hub.add(res, [
          ['hello', helloEvent()],
          ['song', core.songEvent()],
          ...(take ? ([['recording', take]] as [string, unknown][]) : []),
          ['reading', core.records.state],
        ]);
        return;
      }
      case 'GET /api/peaks': {
        const file = url.searchParams.get('file') ?? '';
        if (!isSafeTakeFile(file)) throw new HttpError(400, 'file must be audio/<name>');
        const path = await fileInside(join(core.songDir, 'audio'), file.slice('audio/'.length));
        if (!path) throw new HttpError(404, 'No such audio file');
        const peaks = await getPeaks(path);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Frames-Per-Peak': String(FRAMES_PER_PEAK),
          'X-Sample-Rate': String(peaks.sampleRate),
          'X-Frames': String(peaks.frames),
        });
        res.end(Buffer.from(peaks.data.buffer, peaks.data.byteOffset, peaks.data.byteLength));
        return;
      }
      case 'GET /api/file': {
        const rel = url.searchParams.get('path') ?? '';
        const m = /^exports\/([^/\\\u0000]+)$/.exec(rel);
        if (!m || m[1] === '..' || m[1] === '.')
          throw new HttpError(400, 'path must be exports/<name>');
        const path = await fileInside(join(core.songDir, 'exports'), m[1]!);
        if (!path) throw new HttpError(404, 'No such export');
        res.writeHead(200, { 'Content-Type': contentType(path), 'Cache-Control': 'no-store' });
        createReadStream(path).pipe(res);
        return;
      }
      default:
        throw new HttpError(404, 'Not found');
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      // null for an address that is none, such as "//[".
      const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
      try {
        if (!hostAllowed(req.headers.host, port)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden host' });
          return;
        }
        if (!url) throw new HttpError(400, 'Not an address');
        if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
        else await serveStatic(req, res, url, distDir);
      } catch (error) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error instanceof HttpError) {
          sendJson(res, error.status, { ok: false, error: error.message });
          return;
        }
        // Never log the URL: SSE requests carry the token in it.
        log.error(`${req.method} ${url?.pathname} failed`, error);
        sendJson(res, 500, { ok: false, error: 'Internal error in the core (see its log)' });
      }
    })();
  });
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;

  try {
    port = await listen(server, opts.port);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || opts.port === 0) throw error;
    log.warn(`Port ${opts.port} is busy, using a free port`);
    port = await listen(server, 0);
  }
  if (opts.configDir) await writeCoreInfo(opts.configDir, { port, pid: process.pid });
  log.info(`Core listening on http://127.0.0.1:${port}`);

  return {
    port,
    server,
    hub,
    close: async () => {
      core.off('song', onSong);
      core.off('saved', onSaved);
      core.off('engine', onEngine);
      core.off('agent', onAgent);
      core.off('recording', onRecording);
      core.off('recorded', onRecorded);
      core.off('reading', onReading);
      core.off('transport', onTransport);
      core.off('meters', onMeters);
      hub.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (opts.configDir) await removeCoreInfo(opts.configDir, process.pid);
    },
  };
}
