// A throwaway home to run the shell programs of bin/ and scripts/ in, with nothing on the PATH but a
// few small tools and made-up versions of what they talk to (systemctl, pw-dump, Electron…). The
// real ones are out of reach, so nothing here can touch this PC's sound or its services.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { makeTestEnv } from './helpers.ts';
import type { TestEnv } from './helpers.ts';
import { REPO_DIR } from './spawn.ts';
import type { RunResult } from './spawn.ts';

function where(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  throw new Error(`${name} is not on the PATH`);
}

export class ProgramBench {
  readonly t: TestEnv;
  /** The only folder on the PATH. */
  readonly path: string;
  readonly env: NodeJS.ProcessEnv;

  private constructor(t: TestEnv) {
    this.t = t;
    this.path = join(t.root, 'path');
    this.env = {
      HOME: t.home,
      PATH: this.path,
      XDG_CONFIG_HOME: t.xdgConfigHome,
      XDG_RUNTIME_DIR: t.runtimeDir,
      KB_SONGS_DIR: t.songsDir,
      KB_SYSROOT: join(t.root, 'sysroot'),
    };
  }

  static async create(label: string, tools: string[]): Promise<ProgramBench> {
    const bench = new ProgramBench(await makeTestEnv(label));
    await mkdir(bench.path);
    for (const tool of ['bash', ...tools]) await bench.tool(tool);
    await symlink(process.execPath, join(bench.path, 'node'));
    return bench;
  }

  cleanup = (): Promise<void> => this.t.cleanup();

  /** Puts one of this PC's small tools on the PATH. */
  tool = (name: string): Promise<void> => symlink(where(name), join(this.path, name));

  async program(file: string, lines: string): Promise<void> {
    await writeFile(file, `#!/usr/bin/env bash\n${lines}\n`);
    await chmod(file, 0o755);
  }

  /** A made-up program on the PATH, in place of one that was there. */
  async fake(name: string, lines: string): Promise<void> {
    await rm(join(this.path, name), { force: true });
    await this.program(join(this.path, name), lines);
  }

  /** A file in the bench's own folder, for what the made-up programs write down. */
  file = (name: string): string => join(this.t.root, name);
  /** A line for a made-up program: how it was called, one argument per line. */
  notes = (name: string): string => `printf '%s\\n' "$@" > '${this.file(name)}'`;
  noted = (name: string): string[] =>
    readFileSync(this.file(name), 'utf8').split('\n').slice(0, -1);
  called = (name: string): boolean => existsSync(this.file(name));

  run(file: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const env = { ...this.env, ...extra };
      const child = spawn(file, args, { cwd: this.t.home, env, timeout: 25_000 });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += String(chunk)));
      child.stderr.on('data', (chunk) => (stderr += String(chunk)));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
  }

  /**
   * A copy in the shape scripts/package.sh makes, with the real programs, a made-up engine and an
   * Electron that is only the Node of this test. There is no other Node on the PATH from then on.
   */
  async packagedCopy(dir = join(this.t.root, 'opt', 'krasibeats')): Promise<string> {
    await rm(dir, { recursive: true, force: true });
    for (const sub of ['electron', 'engine', 'scripts', 'screen/dist']) {
      await mkdir(join(dir, sub), { recursive: true });
    }
    for (const part of ['bin', 'share', 'app', 'core/src']) {
      await cp(join(REPO_DIR, part), join(dir, part), {
        recursive: true,
        filter: (file) => !file.endsWith('.test.ts'),
      });
    }
    for (const script of ['install.sh', 'uninstall.sh', 'install-sandbox-profile.sh']) {
      await cp(join(REPO_DIR, 'scripts', script), join(dir, 'scripts', script));
    }
    await cp(join(REPO_DIR, 'package.json'), join(dir, 'package.json'));
    await mkdir(join(dir, 'node_modules'));
    for (const name of ['zod', '@modelcontextprotocol']) {
      await symlink(join(REPO_DIR, 'node_modules', name), join(dir, 'node_modules', name));
    }
    await writeFile(join(dir, 'screen', 'dist', 'index.html'), '<title>made up</title>\n');
    await this.program(join(dir, 'engine', 'krasibeats-engine'), this.notes('engine-args'));
    await this.program(
      join(dir, 'electron', 'electron'),
      `echo "as node: \${ELECTRON_RUN_AS_NODE:-no}" >> '${this.file('electron-env')}'
if [ "\${ELECTRON_RUN_AS_NODE:-}" = 1 ]; then exec '${process.execPath}' "$@"; fi
${this.notes('electron')}`,
    );
    await rm(join(this.path, 'node'), { force: true });
    return dir;
  }
}
