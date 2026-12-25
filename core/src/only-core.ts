// One core for each config folder, from the first moment of its start: two would save the same song
// over each other, and core.json names a core only once its song is open.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { userInfo } from 'node:os';
import { log } from './log.ts';

/**
 * True when this process is the core of that folder from now on. It holds a name that the kernel
 * gives away once and takes back when the process ends, however it ends: unlike a file, nothing
 * stays behind after a crash.
 */
export async function becomeTheCore(configDir: string): Promise<boolean> {
  const folder = await realpath(configDir);
  const id = createHash('sha256').update(folder).digest('hex').slice(0, 32);
  const holder = createServer((socket) => socket.destroy());
  return new Promise((resolve) => {
    holder.once('error', (error: NodeJS.ErrnoException) => {
      const taken = error.code === 'EADDRINUSE';
      // A computer that has no such names has to do without: core.json still shows a running core.
      if (!taken) log.warn(`Cannot tell whether another core starts: ${error.message}`);
      resolve(!taken);
    });
    // The zero byte makes it a name of the kernel's, not a file.
    holder.listen(`\0krasibeats-core-${userInfo().uid}-${id}`, () => {
      holder.unref();
      resolve(true);
    });
  });
}
