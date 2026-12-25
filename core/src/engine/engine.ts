// What the core needs from a sound engine: the socket client and the FakeEngine both provide it.
import type { EventEmitter } from 'node:events';
import type { Song } from '../model/types.ts';
import type { EngineEvent, EngineRequest, HelloReply } from './protocol.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A request without its id (the client numbers them). */
export type EngineRequestBody = DistributiveOmit<EngineRequest, 'id'>;

export interface EngineEvents {
  /** Every `{event: …}` message from the engine. */
  event: [EngineEvent];
  /** After `hello` succeeded on a (re)connection; the song has been queued for resend. */
  connected: [HelloReply];
  /** The connection dropped (or a connect attempt failed after being connected). */
  disconnected: [string];
}

export interface Engine extends EventEmitter<EngineEvents> {
  /** True between a successful `hello` and the next disconnect. */
  readonly connected: boolean;
  /** The last `hello` reply (null before the first connection). */
  readonly info: HelloReply | null;
  /** Connects, and keeps reconnecting with backoff until `close`. */
  start(): void;
  close(): Promise<void>;
  /**
   * Mirrors the whole song. Coalesced: while one `song.set` is in flight only the latest song is
   * kept and sent when it returns; the latest song is resent after every reconnect.
   */
  setSong(song: Song, songDir: string): void;
  /**
   * Resolves once the latest song is answered, or at once when disconnected. Never rejects. False
   * when the engine refused that song: it still has the one before.
   */
  songSynced(): Promise<boolean>;
  /**
   * One request → reply. Resolves with the reply fields (without `id`/`ok`); rejects with an Error
   * on `ok: false`, on timeout, or when the connection drops. Default timeouts: `requestTimeout`.
   */
  request<T = Record<string, unknown>>(req: EngineRequestBody, timeoutMs?: number): Promise<T>;
}

/**
 * The engine certainly did not carry the request out: it answered `ok: false`, or the request was
 * never sent. Any other failure (no answer in time, the connection dropped while waiting) leaves
 * open whether the engine acted on it.
 */
export class EngineRefused extends Error {}

/** 5 s for everything, except long renders and finalising big takes. */
export function requestTimeout(type: EngineRequestBody['type']): number {
  if (type === 'render') return 10 * 60_000;
  if (type === 'record.stop' || type === 'song.set') return 30_000;
  return 5_000;
}

/** Where the engine listens: `$XDG_RUNTIME_DIR/krasibeats/engine.sock`. */
export function engineSocketPath(runtimeDir: string): string {
  return `${runtimeDir}/krasibeats/engine.sock`;
}
