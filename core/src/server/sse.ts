// Server-Sent Events: `event: <type>` + `data: <json>`. Meters and transport are dropped for a
// client that cannot keep up; song and the rest are never dropped.
import type { ServerResponse } from 'node:http';

const SLOW_CLIENT_BYTES = 1 << 20;

export class SseHub {
  private readonly clients = new Set<ServerResponse>();
  private readonly ping: ReturnType<typeof setInterval>;

  constructor(pingMs = 15_000) {
    this.ping = setInterval(() => {
      for (const res of this.clients) res.write(': ping\n\n');
    }, pingMs);
    this.ping.unref();
  }

  get size(): number {
    return this.clients.size;
  }

  add(res: ServerResponse, initial: [string, unknown][]): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1000\n\n');
    for (const [event, data] of initial) res.write(format(event, data));
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
  }

  broadcast(event: string, data: unknown, droppable = false): void {
    if (this.clients.size === 0) return;
    const message = format(event, data);
    for (const res of this.clients) {
      if (droppable && res.writableLength > SLOW_CLIENT_BYTES) continue;
      res.write(message);
    }
  }

  close(): void {
    clearInterval(this.ping);
    for (const res of this.clients) res.end();
    this.clients.clear();
  }
}

function format(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
