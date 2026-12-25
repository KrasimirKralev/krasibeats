// A small JSON-RPC client over a child's stdio (the MCP stdio transport: one JSON message per
// line), for tests and the fake claude. Any stdout line that is not JSON-RPC is kept in badLines.
import type { ChildProcessByStdio } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export class JsonRpcClient {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable | null>;
  readonly badLines: string[] = [];
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(child: ChildProcessByStdio<Writable, Readable, Readable | null>) {
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => this.onLine(line));
    child.on('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('The server exited'));
      this.pending.clear();
    });
  }

  private onLine(line: string): void {
    let msg: { jsonrpc?: string; id?: number; result?: unknown; error?: { message: string } };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      this.badLines.push(line);
      return;
    }
    if (msg.jsonrpc !== '2.0') {
      this.badLines.push(line);
      return;
    }
    const pending = msg.id === undefined ? undefined : this.pending.get(msg.id);
    if (!pending || msg.id === undefined) return;
    this.pending.delete(msg.id);
    if (msg.error) pending.reject(new Error(msg.error.message));
    else pending.resolve(msg.result);
  }

  request<T = Record<string, unknown>>(method: string, params: unknown = {}, timeoutMs = 15_000) {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`No answer to ${method} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method: string, params: unknown = {}): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  /** initialize + notifications/initialized, as an MCP client does first. */
  async handshake(clientName: string): Promise<Record<string, unknown>> {
    const result = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: clientName, version: '0.0.0' },
    });
    this.notify('notifications/initialized');
    return result;
  }
}

export interface ToolCallResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}
