// Runs repo scripts (kb, main) as child processes in a throwaway env.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

export const REPO_DIR = join(import.meta.dirname, '..', '..');
export const KB = join(REPO_DIR, 'bin', 'kb.ts');
export const MAIN = join(REPO_DIR, 'core', 'src', 'main.ts');

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `node <script> ...args` to the end (killed after `timeoutMs`). */
export function runNode(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  { timeoutMs = 15_000, input }: { timeoutMs?: number; input?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(input ?? '');
  });
}
