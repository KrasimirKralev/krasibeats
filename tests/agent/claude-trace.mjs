#!/usr/bin/env node
// Stand-in for `claude` in the agent battery (settings agent.claudePath): runs the real claude
// with the same arguments and passes its stdout through unchanged, keeping a copy of each run's
// stream in $KB_BATTERY_TRACE_DIR, so a turn's raw stream can be read without changing the core.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const real = process.env.KB_BATTERY_REAL_CLAUDE || 'claude';
const dir = process.env.KB_BATTERY_TRACE_DIR;
const args = process.argv.slice(2);
// The core sends SIGKILL 3 s after SIGTERM; ours must reach claude before that, or it lives on.
const CHILD_KILL_MS = 2000;

let trace = null;
if (dir) {
  mkdirSync(dir, { recursive: true });
  const stamp = `${Date.now()}-${process.pid}`;
  writeFileSync(
    join(dir, `${stamp}.argv.json`),
    `${JSON.stringify({ argv: args, cwd: process.cwd(), startedAt: Date.now() })}\n`,
  );
  trace = createWriteStream(join(dir, `${stamp}.jsonl`));
}

const child = spawn(real, args, { stdio: ['ignore', 'pipe', 'inherit'] });
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  trace?.write(chunk);
});
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    child.kill(signal);
    setTimeout(() => child.kill('SIGKILL'), CHILD_KILL_MS).unref();
  });
}
child.on('error', (error) => {
  process.stderr.write(`claude-trace: ${error.message}\n`);
  process.exit(127);
});
child.on('close', (code, signal) => {
  const exitCode = code ?? (signal === 'SIGTERM' ? 143 : 1);
  if (trace) trace.end(() => process.exit(exitCode));
  else process.exit(exitCode);
});
