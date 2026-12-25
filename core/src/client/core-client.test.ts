// How `krasibeats call` and the tool server wait for an answer, against a server of the test's own.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callCore } from './core-client.ts';
import type { CoreConnection } from './core-client.ts';

let server: Server;

afterEach(() => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  server.close();
});

async function answers(
  handle: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<CoreConnection> {
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, token: 'secret', port, pid: 4242 };
}

describe('a command to the core', () => {
  it('waits for its answer as long as the command takes, also over five minutes', async () => {
    // What `fetch` says when no answer has begun after 300 s; a stem export can take longer.
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const heard: unknown[] = [];
    const conn = await answers((req, res) => {
      void text(req).then((body) => {
        const { authorization, 'x-kb-group': group } = req.headers;
        heard.push(`${req.method} ${req.url}`, authorization, group, JSON.parse(body));
        res.end('{"ok":true,"rev":7,"result":{"folder":"exports/Übung"}}');
      });
    });
    expect(await callCore(conn, 'export.stems', { start: 4 }, 'turn-1')).toEqual({
      ok: true,
      rev: 7,
      result: { folder: 'exports/Übung' },
    });
    expect(heard).toEqual([
      'POST /api/cmd',
      'Bearer secret',
      'turn-1',
      { name: 'export.stems', args: { start: 4 } },
    ]);
  });

  it('that the core refuses comes back with its sentence', async () => {
    const conn = await answers((_req, res) => {
      res.writeHead(400).end('{"ok":false,"error":"Stop recording first"}');
    });
    expect(await callCore(conn, 'clip.delete', {})).toEqual({
      ok: false,
      status: 400,
      error: 'Stop recording first',
    });
  });

  it.each([
    ['before it answers', (_req: IncomingMessage, res: ServerResponse) => res.destroy()],
    [
      'in the middle of its answer',
      (_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(200, { 'Content-Length': 100 });
        res.write('{"ok":true', () => res.destroy());
      },
    ],
  ])('says that the core is not answering when it goes away %s', async (_when, handle) => {
    const conn = await answers(handle);
    await expect(callCore(conn, 'song.get', {})).rejects.toThrow(
      `The KrasiBeats core is not answering on port ${conn.port} (pid 4242): ` +
        '"krasibeats doctor" says what to do',
    );
  });
});
