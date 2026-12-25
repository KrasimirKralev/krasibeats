#!/usr/bin/env node
// For krasibeats-engine-start: prints the engine's options, each ended by a NUL.
import { pwDump } from '../core/src/audio/devices.ts';
import { engineStartArguments } from '../core/src/audio/engine-start.ts';
import { findExecutable } from '../core/src/locations.ts';

try {
  const dump = (await findExecutable('pw-dump')) ? () => pwDump() : null;
  const options = await engineStartArguments(process.argv.slice(2), process.env, dump);
  process.stdout.write(options.map((option) => `${option}\0`).join(''));
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
}
