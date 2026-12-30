import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeTempDir, waitFor } from '../../test/helpers.ts';
import { setLogSink } from '../log.ts';
import type { Song } from '../model/types.ts';
import { EngineClient } from './client.ts';
import { EngineRefused } from './engine.ts';
import type { EngineEvent, HelloReply } from './protocol.ts';

interface Msg {
  id: number;
  type: string;
  [key: string]: unknown;
}

interface Conn {
  socket: Socket;
  send(obj: unknown): void;
  reply(msg: Msg, fields?: Record<string, unknown>): void;
  fail(msg: Msg, error: string): void;
}

type Handler = (msg: Msg, conn: Conn) => void;

interface TestServer {
  received: Msg[];
  conns: Conn[];
  close(): Promise<void>;
}

const HELLO: HelloReply = {
  engine: 'test-engine',
  version: '0.0.1',
  driver: 'virtual',
  sampleRate: 48000,
  blockSize: 256,
  inputs: [{ id: 'in1', name: 'In 1', connected: true }],
  midiInputs: [],
  deviceOk: true,
};

const autoReply: Handler = (msg, conn) => {
  if (msg.type === 'hello') conn.reply(msg, { ...HELLO });
  else if (msg.type === 'song.set') conn.reply(msg);
};

async function startServer(path: string, handler: Handler = autoReply): Promise<TestServer> {
  const received: Msg[] = [];
  const conns: Conn[] = [];
  const server: Server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    const conn: Conn = {
      socket,
      send: (obj) => socket.write(`${JSON.stringify(obj)}\n`),
      reply: (msg, fields = {}) => conn.send({ id: msg.id, ok: true, ...fields }),
      fail: (msg, error) => conn.send({ id: msg.id, ok: false, error }),
    };
    conns.push(conn);
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
        const msg = JSON.parse(buffer.slice(0, nl)) as Msg;
        buffer = buffer.slice(nl + 1);
        received.push(msg);
        handler(msg, conn);
      }
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    received,
    conns,
    close: async () => {
      for (const conn of conns) conn.socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function song(name: string): Song {
  return {
    format: 'krasibeats-song',
    version: 1,
    id: 'song-1',
    name,
    tempo: 120,
    timeSig: [4, 4],
    sampleRate: 48000,
    tracks: [],
    groups: [],
    reverb: { volume: 0, effects: [] },
    master: { volume: 0, effects: [] },
    markers: [],
    session: {
      loop: { on: false, start: 0, end: 16 },
      click: true,
      countInBars: 1,
      tracks: {},
      groups: {},
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('EngineClient', () => {
  let dir: string;
  let socketPath: string;
  let count = 0;
  let servers: TestServer[] = [];
  let clients: EngineClient[] = [];

  beforeAll(async () => {
    dir = await makeTempDir('ec');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    setLogSink(() => {});
    socketPath = join(dir, `e${++count}.sock`);
  });
  afterEach(async () => {
    for (const client of clients) await client.close();
    for (const server of servers) await server.close();
    clients = [];
    servers = [];
    setLogSink(null);
  });

  function client(): EngineClient {
    const c = new EngineClient({ socketPath, backoffMinMs: 10, backoffMaxMs: 40 });
    clients.push(c);
    return c;
  }

  async function server(handler?: Handler): Promise<TestServer> {
    const s = await startServer(socketPath, handler);
    servers.push(s);
    return s;
  }

  const songNames = (srv: TestServer) =>
    srv.received.filter((m) => m.type === 'song.set').map((m) => (m.song as Song).name);

  it('says hello first, then sends the latest song', async () => {
    const srv = await server();
    const c = client();
    c.setSong(song('One'), '/songs/one');
    c.start();
    const [info] = await once(c, 'connected');
    expect(info).toEqual(HELLO);
    expect(c.connected).toBe(true);
    expect(c.info).toEqual(HELLO);
    await waitFor(() => srv.received.length >= 2);
    expect(srv.received.map((m) => m.type)).toEqual(['hello', 'song.set']);
    expect(srv.received[1]).toMatchObject({ songDir: '/songs/one', song: { name: 'One' } });
    await c.songSynced();
  });

  it('rejects requests at once while not connected and resolves songSynced', async () => {
    const c = client();
    await expect(c.request({ type: 'status' })).rejects.toThrow('Sound engine is not connected');
    // Never sent: certainly not carried out (the recorder drops a journal only on that).
    await expect(c.request({ type: 'status' })).rejects.toBeInstanceOf(EngineRefused);
    c.setSong(song('Offline'), '/x');
    await c.songSynced();
  });

  it('resolves with the reply fields and rejects with the engine error', async () => {
    await server((msg, conn) => {
      if (msg.type === 'hello') conn.reply(msg, { ...HELLO });
      else if (msg.type === 'status') conn.reply(msg, { playing: false, beat: 2 });
      else conn.fail(msg, 'No such track');
    });
    const c = client();
    c.start();
    await once(c, 'connected');
    expect(await c.request({ type: 'status' })).toEqual({ playing: false, beat: 2 });
    await expect(c.request({ type: 'transport.play', from: 0 })).rejects.toThrow('No such track');
    await expect(c.request({ type: 'transport.play', from: 0 })).rejects.toBeInstanceOf(
      EngineRefused,
    );
  });

  it('rejects a request the engine never answers', async () => {
    await server();
    const c = client();
    c.start();
    await once(c, 'connected');
    const late = c.request({ type: 'status' }, 50);
    await expect(late).rejects.toThrow('Engine did not answer status in time');
    // No answer is not a refusal: the engine may have acted on it.
    await expect(late).rejects.not.toBeInstanceOf(EngineRefused);
  });

  it('coalesces songs while one is in flight; songSynced waits for the last ack', async () => {
    const held: (() => void)[] = [];
    const srv = await server((msg, conn) => {
      if (msg.type === 'hello') conn.reply(msg, { ...HELLO });
      if (msg.type === 'song.set') held.push(() => conn.reply(msg));
    });
    const c = client();
    c.start();
    await once(c, 'connected');
    c.setSong(song('s1'), '/d');
    c.setSong(song('s2'), '/d');
    c.setSong(song('s3'), '/d');
    let synced = false;
    void c.songSynced().then(() => {
      synced = true;
    });
    await waitFor(() => held.length === 1);
    expect(songNames(srv)).toEqual(['s1']);
    held.shift()!();
    await waitFor(() => held.length === 1);
    expect(songNames(srv)).toEqual(['s1', 's3']);
    expect(synced).toBe(false);
    held.shift()!();
    await waitFor(() => synced);
    await sleep(30);
    expect(songNames(srv)).toEqual(['s1', 's3']);
  });

  it('songSynced is false when the engine refused the latest song, not when it was cut off', async () => {
    const answers: ((msg: Msg, conn: Conn) => void)[] = [
      (_msg, conn) => conn.socket.destroy(),
      (msg, conn) => conn.fail(msg, 'no such clip'),
      (msg, conn) => conn.reply(msg),
    ];
    const srv = await server((msg, conn) => {
      if (msg.type === 'hello') conn.reply(msg, { ...HELLO });
      if (msg.type === 'song.set') answers.shift()!(msg, conn);
    });
    const c = client();
    c.setSong(song('s1'), '/d');
    c.start();
    await once(c, 'connected');
    const again = once(c, 'connected');
    expect(await c.songSynced()).toBe(true);
    await again;
    expect(await c.songSynced()).toBe(false);
    // Asked once more, with nothing on its way.
    expect(await c.songSynced()).toBe(false);
    c.setSong(song('s2'), '/d');
    expect(await c.songSynced()).toBe(true);
    expect(songNames(srv)).toEqual(['s1', 's1', 's2']);
  });

  it('emits engine events and skips lines that are not JSON', async () => {
    const srv = await server();
    const c = client();
    c.start();
    await once(c, 'connected');
    const got: EngineEvent[] = [];
    c.on('event', (e) => got.push(e));
    const state: EngineEvent = {
      event: 'state',
      playing: true,
      recording: false,
      countIn: false,
      beat: 1.5,
      looping: false,
    };
    srv.conns[0]!.socket.write('this is not json\n');
    srv.conns[0]!.send(state);
    await waitFor(() => got.length === 1);
    expect(got[0]).toEqual(state);
  });

  it('decodes multi-byte characters split across chunks', async () => {
    const srv = await server();
    const c = client();
    c.start();
    await once(c, 'connected');
    const got: EngineEvent[] = [];
    c.on('event', (e) => got.push(e));
    const message = 'Песен 🎸 Ünïcödé';
    const bytes = Buffer.from(`${JSON.stringify({ event: 'log', level: 'info', message })}\n`);
    const cut = bytes.indexOf(Buffer.from('🎸')) + 2;
    srv.conns[0]!.socket.write(bytes.subarray(0, cut));
    await sleep(30);
    srv.conns[0]!.socket.write(bytes.subarray(cut));
    await waitFor(() => got.length === 1);
    expect(got[0]).toEqual({ event: 'log', level: 'info', message });
  });

  it('on a drop rejects pending, reconnects, says hello and resends the song', async () => {
    const srv = await server();
    const c = client();
    c.setSong(song('Keep'), '/keep');
    c.start();
    await once(c, 'connected');
    await c.songSynced();
    const reconnected = new Promise((resolve) => c.once('connected', resolve));
    const disconnected = once(c, 'disconnected');
    const pending = c.request({ type: 'status' }, 5000);
    await waitFor(() => srv.received.some((m) => m.type === 'status'));
    srv.conns[0]!.socket.destroy();
    await expect(pending).rejects.toThrow('Sound engine disconnected');
    await expect(pending).rejects.not.toBeInstanceOf(EngineRefused);
    await disconnected;
    expect(c.connected).toBe(false);
    await reconnected;
    await waitFor(() => songNames(srv).length === 2);
    expect(srv.received.map((m) => m.type)).toEqual([
      'hello',
      'song.set',
      'status',
      'hello',
      'song.set',
    ]);
    expect(srv.received[4]).toMatchObject({ song: { name: 'Keep' }, songDir: '/keep' });
    expect(c.connected).toBe(true);
  });

  it('retries after a failed hello', async () => {
    let hellos = 0;
    const srv = await server((msg, conn) => {
      if (msg.type !== 'hello') return;
      hellos += 1;
      if (hellos === 1) conn.fail(msg, 'not ready');
      else conn.reply(msg, { ...HELLO });
    });
    const c = client();
    c.start();
    await once(c, 'connected');
    expect(hellos).toBe(2);
    expect(srv.conns.length).toBe(2);
  });

  it('stops reconnecting after close', async () => {
    const c = client();
    c.start();
    await sleep(40);
    await c.close();
    const srv = await server();
    await sleep(150);
    expect(srv.conns.length).toBe(0);
    expect(c.connected).toBe(false);
  });
});
