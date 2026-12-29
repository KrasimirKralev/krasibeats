import { mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { waitFor } from '../../test/helpers.ts';
import { setLogSink } from '../log.ts';
import { readCoreInfo } from '../store/settings.ts';
import { startServer } from './http.ts';
import type { CoreServer } from './http.ts';

const TOKEN = 'a'.repeat(64);
let h: Harness;
let srv: CoreServer;

interface Reply {
  status: number;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

function call(
  method: string,
  path: string,
  opts: {
    host?: string;
    token?: string | null;
    body?: string | Buffer;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: srv.port,
        method,
        path,
        headers: {
          host: opts.host ?? `127.0.0.1:${srv.port}`,
          ...(opts.token === null ? {} : { authorization: `Bearer ${opts.token ?? TOKEN}` }),
          ...(opts.body ? { 'content-type': 'application/json' } : {}),
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const cmd = (name: string, args: unknown = {}, opts: Parameters<typeof call>[2] = {}) =>
  call('POST', '/api/cmd', { ...opts, body: JSON.stringify({ name, args }) });
const json = (r: Reply) => JSON.parse(r.body.toString('utf8')) as Record<string, unknown>;

beforeAll(async () => {
  h = await startHarness();
  srv = await startServer({
    core: h.core,
    token: TOKEN,
    port: 0,
    distDir: join(h.env.root, 'no-dist'),
    configDir: h.env.configDir,
  });
});
afterAll(async () => {
  await srv.close();
  await h.close();
});

describe('HTTP API', () => {
  it('writes core.json with the port and pid', async () => {
    expect(await readCoreInfo(h.env.configDir)).toEqual({ port: srv.port, pid: process.pid });
  });

  it('401 without or with a wrong token', async () => {
    expect((await cmd('song.get', {}, { token: null })).status).toBe(401);
    expect((await cmd('song.get', {}, { token: 'b'.repeat(64) })).status).toBe(401);
    expect((await call('GET', '/api/events', { token: null })).status).toBe(401);
  });

  it('403 for another Host, even with the token', async () => {
    const r = await cmd('song.get', {}, { host: `evil.example:${srv.port}` });
    expect(r.status).toBe(403);
    expect((await call('GET', '/', { host: 'attacker.test' })).status).toBe(403);
    expect((await cmd('song.get', {}, { host: `localhost:${srv.port}` })).status).toBe(200);
  });

  it('answers an address that is none, and only for its own Host', { timeout: 3000 }, async () => {
    for (const path of ['//', '//[']) {
      const own = await call('GET', path, { token: null });
      expect([own.status, json(own)]).toEqual([400, { ok: false, error: 'Not an address' }]);
      expect((await call('GET', path, { host: 'attacker.test' })).status).toBe(403);
    }
  });

  it('200 with the result and rev; 400 for bad args and unknown commands', async () => {
    const ok = json(await cmd('marker.add', { beat: 4, name: 'A' }));
    expect(ok).toMatchObject({
      ok: true,
      result: { markerId: expect.any(String) },
      rev: h.core.rev,
    });
    const badArgs = await cmd('marker.add', { beat: 'x', name: 'A' });
    expect(badArgs.status).toBe(400);
    expect(json(badArgs)).toEqual({ ok: false, error: 'args.beat must be a finite number' });
    expect((await cmd('nope.nope')).status).toBe(400);
    const broken = await call('POST', '/api/cmd', { body: '{oops' });
    expect(broken.status).toBe(400);
  });

  it('413 for a body over 5 MB', async () => {
    const huge = JSON.stringify({
      name: 'song.rename',
      args: { name: 'x'.repeat(5 * 1024 * 1024) },
    });
    expect((await call('POST', '/api/cmd', { body: huge })).status).toBe(413);
  });

  it('SSE sends hello and song first, then a song event after a command', async () => {
    const events: { event: string; data: Record<string, unknown> }[] = [];
    let buffer = '';
    const req = request({
      host: '127.0.0.1',
      port: srv.port,
      path: `/api/events?t=${TOKEN}`,
      headers: { host: `127.0.0.1:${srv.port}` },
    });
    req.on('response', (res) => {
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let cut: number;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      });
    });
    req.end();
    await waitFor(() => events.length >= 2, { what: 'hello and song' });
    expect(events[0]!.event).toBe('hello');
    expect(events[0]!.data).toMatchObject({
      rev: h.core.rev,
      engine: {
        connected: true,
        driver: 'virtual',
        deviceOk: true,
        device: 'Virtual input',
        output: 'Virtual output',
        outputOk: true,
        sampleRate: 48000,
      },
    });
    expect(events[1]!.event).toBe('song');
    expect(events[1]!.data).toMatchObject({
      rev: h.core.rev,
      songDir: h.core.songDir,
      canUndo: expect.any(Boolean),
    });
    const r = json(await cmd('song.rename', { name: 'Live' }));
    const song = await waitFor(() =>
      events.find((e) => e.event === 'song' && e.data.rev === r.rev),
    );
    expect((song.data.song as { name: string }).name).toBe('Live');
    expect(song.data).toMatchObject({ canUndo: true, undoLabel: 'Rename song' });
    req.destroy();
  });

  it('SSE tells a client that connects mid-take which take is recording', async () => {
    const guitar = h.core.song.tracks.find((t) => t.kind === 'audio')!;
    await h.run('track.arm', { trackId: guitar.id, on: true });
    const { takeNumber } = await h.run<{ takeNumber: number }>('transport.record', { from: 0 });
    const events: { event: string; data: Record<string, unknown> }[] = [];
    const req = request({
      host: '127.0.0.1',
      port: srv.port,
      path: `/api/events?t=${TOKEN}`,
      headers: { host: `127.0.0.1:${srv.port}` },
    });
    req.on('response', (res) => {
      res.setEncoding('utf8');
      let buffer = '';
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let cut: number;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      });
    });
    req.end();
    try {
      await waitFor(() => events.length >= 3, { what: 'hello, song and recording' });
      expect(events.slice(0, 3).map((e) => e.event)).toEqual(['hello', 'song', 'recording']);
      expect(events[2]!.data).toEqual({ takeNumber, tracks: [guitar.id] });
    } finally {
      req.destroy();
      await h.run('transport.stop');
      await h.run('track.arm', { trackId: guitar.id, on: false });
    }
  });

  it('SSE hello carries the start notice while there is one', async () => {
    const hello = async () => {
      const events: { event: string; data: Record<string, unknown> }[] = [];
      const req = request({
        host: '127.0.0.1',
        port: srv.port,
        path: `/api/events?t=${TOKEN}`,
        headers: { host: `127.0.0.1:${srv.port}` },
      });
      req.on('response', (res) => {
        res.setEncoding('utf8');
        let buffer = '';
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const data = /^event: hello\ndata: (.+)$/m.exec(buffer)?.[1];
          if (data && events.length === 0) events.push({ event: 'hello', data: JSON.parse(data) });
        });
      });
      req.end();
      try {
        return (await waitFor(() => events[0], { what: 'hello' })).data;
      } finally {
        req.destroy();
      }
    };
    expect(await hello()).not.toHaveProperty('notice');
    h.core.startNotice = 'Could not open "My Song": song.json is damaged.';
    try {
      expect(await hello()).toMatchObject({ notice: h.core.startNotice });
    } finally {
      h.core.startNotice = null;
    }
  });

  it('serves peaks for a take, 404 when missing, 400 outside audio/', async () => {
    const file = await h.wav('peaks.wav', 0.1, 0.5);
    const r = await call('GET', `/api/peaks?file=${encodeURIComponent(file)}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/octet-stream');
    expect(r.headers['x-frames-per-peak']).toBe('256');
    expect(r.headers['x-sample-rate']).toBe('48000');
    expect(r.headers['x-frames']).toBe('4800');
    expect(r.body.length).toBe(Math.ceil(4800 / 256) * 2);
    expect(new Int8Array(r.body.buffer, r.body.byteOffset, 2)).toEqual(new Int8Array([64, 64]));
    expect((await call('GET', '/api/peaks?file=audio/missing.wav')).status).toBe(404);
    expect((await call('GET', '/api/peaks?file=../song.json')).status).toBe(400);
    expect(
      (await call('GET', `/api/peaks?file=${encodeURIComponent('audio/../song.json')}`)).status,
    ).toBe(400);
  });

  it('serves files from exports/ only', async () => {
    await mkdir(join(h.core.songDir, 'exports'), { recursive: true });
    await writeFile(join(h.core.songDir, 'exports', 'mix.mp3'), 'ID3fake');
    const r = await call('GET', '/api/file?path=exports/mix.mp3');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('audio/mpeg');
    expect(r.body.toString()).toBe('ID3fake');
    expect((await call('GET', '/api/file?path=song.json')).status).toBe(400);
    expect(
      (await call('GET', `/api/file?path=${encodeURIComponent('exports/../song.json')}`)).status,
    ).toBe(400);
    expect((await call('GET', '/api/file?path=exports/none.mp3')).status).toBe(404);
  });

  it('serves the screen without a token (placeholder until it is built)', async () => {
    const r = await call('GET', '/', { token: null });
    expect(r.status).toBe(200);
    expect(r.body.toString()).toMatch(/KrasiBeats core is running/);
  });

  // The window may run without Chromium's OS sandbox (Ubuntu blocks it without a root-installed
  // AppArmor profile), so the page itself must refuse foreign scripts, connections and frames.
  it('sends the screen with a strict content security policy', async () => {
    const r = await call('GET', '/', { token: null });
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('test hook POST /api/test/virtual', () => {
  const hook = (body: unknown, opts: Parameters<typeof call>[2] = {}) =>
    call('POST', '/api/test/virtual', { ...opts, body: JSON.stringify(body) });

  it('forwards virtual.* to the engine and returns its reply', async () => {
    const r = await hook({ type: 'virtual.unplug' });
    expect(r.status).toBe(200);
    expect(json(r)).toEqual({ ok: true, result: {} });
    await waitFor(() => h.core.deviceOk === false, { what: 'device lost' });
    expect(json(await hook({ type: 'virtual.replug' })).ok).toBe(true);
    await waitFor(() => h.core.deviceOk === true, { what: 'device back' });
  });

  it('sends the request without the caller id, and is no song command', async () => {
    const seen: unknown[] = [];
    const original = h.engine.request.bind(h.engine);
    h.engine.request = (async (req: Parameters<typeof original>[0], ms?: number) => {
      seen.push(req);
      return original(req, ms);
    }) as typeof h.engine.request;
    try {
      const rev = h.core.rev;
      const body = { id: 999, type: 'virtual.input', channel: 1, kind: 'sine', hz: 440, amp: 0.5 };
      expect((await hook(body)).status).toBe(200);
      expect(seen).toEqual([
        { type: 'virtual.input', channel: 1, kind: 'sine', hz: 440, amp: 0.5 },
      ]);
      expect(h.core.rev).toBe(rev);
    } finally {
      h.engine.request = original;
    }
    expect((await cmd('test.virtual', { type: 'virtual.unplug' })).status).toBe(400);
  });

  it('400 for anything but virtual.*, and for an engine that refuses', async () => {
    expect((await hook({ type: 'transport.play', from: 0 })).status).toBe(400);
    expect((await hook({ type: 'virtualx' })).status).toBe(400);
    expect((await hook({})).status).toBe(400);
    expect((await hook([1])).status).toBe(400);
    const original = h.engine.request.bind(h.engine);
    h.engine.request = (async () => {
      throw new Error('virtual commands need --driver virtual');
    }) as typeof h.engine.request;
    try {
      const r = await hook({ type: 'virtual.unplug' });
      expect(r.status).toBe(400);
      expect(json(r)).toEqual({
        ok: false,
        error: 'Sound engine: virtual commands need --driver virtual',
      });
    } finally {
      h.engine.request = original;
    }
  });

  it('401 without the token, 403 for another Host', async () => {
    expect((await hook({ type: 'virtual.unplug' }, { token: null })).status).toBe(401);
    expect((await hook({ type: 'virtual.unplug' }, { host: 'evil.test' })).status).toBe(403);
    expect(h.core.deviceOk).toBe(true);
  });
});

describe('a server that closes', () => {
  it('no longer listens to the core', async () => {
    const listeners = () => {
      const names = h.core.eventNames();
      return Object.fromEntries(names.map((name) => [name, h.core.listenerCount(name)]));
    };
    const before = listeners();
    const distDir = join(h.env.root, 'dist');
    const other = await startServer({ core: h.core, token: TOKEN, port: 0, distDir });
    expect(listeners()).not.toEqual(before);
    await other.close();
    expect(listeners()).toEqual(before);
  });
});

describe('static screen files', () => {
  it('serves screen/dist with a fallback to index.html and no escapes', async () => {
    const dist = join(h.env.root, 'dist');
    await mkdir(join(dist, 'assets'), { recursive: true });
    await writeFile(join(dist, 'index.html'), '<!doctype html><title>screen</title>');
    await writeFile(join(dist, 'assets', 'app.js'), 'console.log(1)');
    const other = await startServer({ core: h.core, token: TOKEN, port: 0, distDir: dist });
    try {
      const get = (path: string) =>
        new Promise<Reply>((resolve, reject) => {
          const req = request(
            {
              host: '127.0.0.1',
              port: other.port,
              path,
              headers: { host: `127.0.0.1:${other.port}` },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c: Buffer) => chunks.push(c));
              res.on('end', () =>
                resolve({
                  status: res.statusCode ?? 0,
                  headers: res.headers,
                  body: Buffer.concat(chunks),
                }),
              );
            },
          );
          req.on('error', reject);
          req.end();
        });
      const page = await get('/');
      expect(page.body.toString()).toMatch(/<title>screen/);
      expect(String(page.headers['content-security-policy'])).toContain("script-src 'self'");
      const js = await get('/assets/app.js');
      expect(js.headers['x-content-type-options']).toBe('nosniff');
      expect(js.headers['content-type']).toMatch(/javascript/);
      expect((await get('/some/route')).body.toString()).toMatch(/<title>screen/);
      expect((await get('/%2e%2e/%2e%2e/song.json')).body.toString()).toMatch(/<title>screen/);
    } finally {
      await other.close();
    }
  });
});

describe('the log of refused commands', () => {
  const lines: string[] = [];
  beforeEach(() => {
    lines.length = 0;
    setLogSink((level, line) => lines.push(`${level} ${line.replace(/^\S+ \[\w+\] /, '')}`));
  });
  afterEach(() => setLogSink(() => {}));

  it('has one line for each, with the name and the reason but not the arguments', async () => {
    await cmd('marker.add', { beat: 'x', name: 'A private name' });
    await cmd('track.remove', { trackId: 'trk-gone' });
    await cmd('nope.nope');
    expect(lines).toEqual([
      'warn Refused marker.add: args.beat must be a finite number',
      'warn Refused track.remove: No track trk-gone',
      'warn Refused nope.nope: Unknown command nope.nope',
    ]);
  });

  it('has none for a command that worked or a caller without the token', async () => {
    expect((await cmd('marker.add', { beat: 4, name: 'B' })).status).toBe(200);
    expect((await cmd('nope.nope', {}, { token: null })).status).toBe(401);
    expect(lines).toEqual([]);
  });

  it('is one short line whatever was sent, and never holds the token', async () => {
    await cmd(`a\nb\u001b[31m${'x'.repeat(10_000)}`);
    await cmd('song.open', { path: `http://127.0.0.1/#t=${TOKEN}` });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^warn Refused a b \[31mx+…$/);
    expect(lines[0]!.length).toBeLessThan(320);
    expect(lines[1]).toMatch(/^warn Refused song\.open: .*#t=…/);
    expect(lines.join('')).not.toContain(TOKEN);
  });
});
