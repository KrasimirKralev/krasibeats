// The core's side of the engine socket: newline-delimited JSON, hello on every connection,
// reconnect with backoff, the latest song mirrored (coalesced) and resent after a reconnect.
import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { log } from '../log.ts';
import type { Song } from '../model/types.ts';
import { EngineRefused, requestTimeout } from './engine.ts';
import type { Engine, EngineEvents, EngineRequestBody } from './engine.ts';
import type { EngineEvent, HelloReply } from './protocol.ts';

export interface EngineClientOptions {
  socketPath: string;
  backoffMinMs?: number;
  backoffMaxMs?: number;
}

interface Pending {
  type: string;
  resolve: (fields: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class EngineClient extends EventEmitter<EngineEvents> implements Engine {
  private readonly socketPath: string;
  private readonly backoffMinMs: number;
  private readonly backoffMaxMs: number;
  private backoff: number;
  private socket: Socket | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private isConnected = false;
  private hello: HelloReply | null = null;
  private started = false;
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  // Logged once per outage, so a missing engine does not flood the log every backoff step.
  private failureLogged = false;
  private latest: { song: Song; songDir: string } | null = null;
  private songInFlight = false;
  private songPending = false;
  private songRefused = false;
  private syncWaiters: ((taken: boolean) => void)[] = [];

  constructor(opts: EngineClientOptions) {
    super();
    this.socketPath = opts.socketPath;
    this.backoffMinMs = opts.backoffMinMs ?? 100;
    this.backoffMaxMs = opts.backoffMaxMs ?? 2000;
    this.backoff = this.backoffMinMs;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get info(): HelloReply | null {
    return this.hello;
  }

  start(): void {
    if (this.started || this.closed) return;
    this.started = true;
    this.connect();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    if (socket && !socket.destroyed) {
      await new Promise<void>((resolve) => {
        socket.once('close', () => resolve());
        socket.destroy();
      });
    }
    this.resolveSyncWaiters();
  }

  setSong(song: Song, songDir: string): void {
    this.latest = { song, songDir };
    this.songPending = true;
    this.pumpSong();
  }

  songSynced(): Promise<boolean> {
    if (this.songIdle()) return Promise.resolve(!this.songRefused);
    return new Promise((resolve) => this.syncWaiters.push(resolve));
  }

  request<T = Record<string, unknown>>(req: EngineRequestBody, timeoutMs?: number): Promise<T> {
    if (!this.isConnected || !this.socket) {
      return Promise.reject(new EngineRefused('Sound engine is not connected'));
    }
    return this.send(this.socket, req, timeoutMs ?? requestTimeout(req.type)) as Promise<T>;
  }

  private connect(): void {
    if (this.closed) return;
    const socket = createConnection(this.socketPath);
    this.socket = socket;
    this.buffer = '';
    // Decodes across chunk boundaries, so a character split between two reads stays whole.
    socket.setEncoding('utf8');
    let reason = 'connection closed';
    socket.on('connect', () => {
      void this.handshake(socket);
    });
    socket.on('data', (chunk: string) => this.onData(socket, chunk));
    socket.on('error', (error) => {
      reason = error.message;
    });
    socket.on('close', () => this.onClose(socket, reason));
  }

  private async handshake(socket: Socket): Promise<void> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.send(socket, { type: 'hello' }, requestTimeout('hello'));
    } catch (error) {
      if (socket === this.socket && !this.closed) {
        log.warn(`Engine hello failed: ${messageOf(error)}`);
        this.failureLogged = true;
        socket.destroy();
      }
      return;
    }
    if (socket !== this.socket || this.closed) return;
    this.hello = reply as unknown as HelloReply;
    this.isConnected = true;
    this.backoff = this.backoffMinMs;
    this.failureLogged = false;
    log.info(`Sound engine connected (${this.hello.driver ?? 'unknown'} driver)`);
    // The song goes out before anyone reacts to 'connected', so their requests follow it.
    if (this.latest) this.songPending = true;
    this.pumpSong();
    try {
      this.emit('connected', this.hello);
    } catch (error) {
      log.error('Engine connected listener failed', error);
    }
  }

  private onData(socket: Socket, chunk: string): void {
    if (socket !== this.socket) return;
    this.buffer += chunk;
    for (let nl = this.buffer.indexOf('\n'); nl >= 0; nl = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      log.warn(`Engine sent a line that is not JSON (${line.length} chars), skipped`);
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as Record<string, unknown>;
    if (typeof m.event === 'string') {
      try {
        this.emit('event', m as unknown as EngineEvent);
      } catch (error) {
        log.error(`Engine event listener failed for ${m.event}`, error);
      }
      return;
    }
    if (typeof m.id !== 'number') return;
    const pending = this.pending.get(m.id);
    // A late reply to a request that already timed out has nobody waiting.
    if (!pending) return;
    this.pending.delete(m.id);
    clearTimeout(pending.timer);
    if (m.ok === true) {
      const { id: _id, ok: _ok, ...fields } = m;
      pending.resolve(fields);
    } else {
      const error = typeof m.error === 'string' ? m.error : `Engine refused ${pending.type}`;
      pending.reject(new EngineRefused(error));
    }
  }

  private send(
    socket: Socket,
    body: EngineRequestBody,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (socket !== this.socket || socket.destroyed || !socket.writable) {
        reject(new EngineRefused('Sound engine is not connected'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Engine did not answer ${body.type} in time`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { type: body.type, resolve, reject, timer });
      socket.write(`${JSON.stringify({ id, ...body })}\n`);
    });
  }

  private onClose(socket: Socket, reason: string): void {
    if (socket !== this.socket) return;
    this.socket = null;
    this.buffer = '';
    const wasConnected = this.isConnected;
    this.isConnected = false;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Sound engine disconnected'));
    }
    // Whatever was in flight may never have reached the engine: resend the latest next time.
    if (this.latest) this.songPending = true;
    this.resolveSyncWaiters();
    if (wasConnected) {
      log.warn(`Sound engine disconnected: ${reason}`);
      try {
        this.emit('disconnected', reason);
      } catch (error) {
        log.error('Engine disconnected listener failed', error);
      }
    } else if (!this.failureLogged && !this.closed) {
      log.warn(`Sound engine not reachable (${reason}); retrying`);
      this.failureLogged = true;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoffMaxMs, this.backoff * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private pumpSong(): void {
    const ready = this.isConnected && this.socket && !this.songInFlight && this.songPending;
    if (!ready || !this.socket || !this.latest) {
      this.resolveSyncWaiters();
      return;
    }
    const { song, songDir } = this.latest;
    this.songPending = false;
    this.songInFlight = true;
    this.send(this.socket, { type: 'song.set', song, songDir }, requestTimeout('song.set'))
      .then(
        () => {
          this.songRefused = false;
        },
        (error: unknown) => {
          // Without an answer the engine may have taken it: only a no counts.
          this.songRefused = error instanceof EngineRefused;
          log.warn(`Engine did not take the song: ${messageOf(error)}`);
        },
      )
      .finally(() => {
        this.songInFlight = false;
        this.pumpSong();
      });
  }

  private songIdle(): boolean {
    return !this.isConnected || (!this.songInFlight && !this.songPending);
  }

  private resolveSyncWaiters(): void {
    if (!this.songIdle() && !this.closed) return;
    const waiters = this.syncWaiters;
    this.syncWaiters = [];
    for (const resolve of waiters) resolve(!this.songRefused);
  }
}
