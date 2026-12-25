// Timestamped logs on stderr. Never pass the token or a URL with `?t=` to these.

type Level = 'info' | 'warn' | 'error';
type Sink = (level: Level, line: string) => void;

let sink: Sink = (_level, line) => {
  process.stderr.write(`${line}\n`);
};

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function write(level: Level, message: string, details: unknown[]): void {
  const extra = details.length ? ` ${details.map(describe).join(' ')}` : '';
  sink(level, `${new Date().toISOString()} [${level}] ${message}${extra}`);
}

export const log = {
  info: (message: string, ...details: unknown[]) => write('info', message, details),
  warn: (message: string, ...details: unknown[]) => write('warn', message, details),
  error: (message: string, ...details: unknown[]) => write('error', message, details),
};

/** Tests swap the sink to keep their output quiet or to assert on lines. */
export function setLogSink(next: Sink | null): void {
  sink = next ?? ((_level, line) => process.stderr.write(`${line}\n`));
}
