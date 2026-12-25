// Leftovers of a crashed run: any process of ours whose environment carries this checkout's
// KB_ACC_REPO mark (engine, core, Electron and its helpers all inherit it) is killed. Runs from
// other worktrees carry another mark and are left alone.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { REPO } from './stack.ts';

export function strays(): { pid: number; cmd: string }[] {
  const uid = userInfo().uid;
  const found: { pid: number; cmd: string }[] = [];
  for (const name of readdirSync('/proc')) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    try {
      if (statSync(`/proc/${pid}`).uid !== uid) continue;
      const environ = readFileSync(`/proc/${pid}/environ`, 'utf8');
      if (!environ.split('\0').includes(`KB_ACC_REPO=${REPO}`)) continue;
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
      found.push({ pid, cmd });
    } catch {
      // Gone, or not readable.
    }
  }
  return found;
}

export function sweep(when: string): void {
  for (const { pid, cmd } of strays()) {
    try {
      process.kill(pid, 'SIGKILL');
      console.log(`[acceptance] ${when}: killed stray ${pid} ${cmd.slice(0, 100)}`);
    } catch {
      // Already gone.
    }
  }
}
