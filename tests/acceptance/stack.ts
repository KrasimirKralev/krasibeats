// One throwaway KrasiBeats under ~/.cache/kb-test.acc-*: the real engine binary on the virtual
// driver, the real core on its socket, and (on demand) the real Electron window under xvfb.
// The tests play systemd's part: they start (with the programs its units name), kill and restart
// each process by its own pid.
import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Song } from '../../core/src/model/types.ts';
import { floatWav, readWav, type Wav } from './wav.ts';

export const REPO = fileURLToPath(new URL('../..', import.meta.url));
export const ENGINE_BIN =
  process.env.KB_ENGINE_BIN ??
  join(homedir(), '.cache', 'krasibeats-build', 'engine', 'krasibeats-engine');
export const ELECTRON = join(REPO, 'node_modules', 'electron', 'dist', 'electron');
export const FAKE_CLAUDE = join(REPO, 'core', 'test', 'fixtures', 'fake-claude.ts');
const CACHE = join(homedir(), '.cache');
export const ROOT_PREFIX = join(CACHE, 'kb-test.acc-');

export interface SseEvent {
  type: string;
  data: any;
  at: number;
}

export interface CmdReply<T = any> {
  ok: boolean;
  result?: T;
  error?: string;
  rev?: number;
  /** The HTTP status (a refusal is 400). */
  status: number;
}

export interface KbRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls until `check` is truthy; the error names what never came. */
export async function until<T>(
  check: () => T | Promise<T>,
  what: string,
  timeoutMs = 10_000,
  everyMs = 50,
): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await check();
      if (v) return v as NonNullable<T>;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${what}${last ? `: ${last}` : ''}`,
      );
    }
    await sleep(everyMs);
  }
}

function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopChild(child: ChildProcess | null, graceMs: number): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  const done = await Promise.race([gone.then(() => true), sleep(graceMs).then(() => false)]);
  if (!done) {
    child.kill('SIGKILL');
    await gone;
  }
}

/** The display must be xvfb-run's: a window never opens on the user's desktop. */
export function assertXvfb(): void {
  if (process.env.WAYLAND_DISPLAY) throw new Error('refusing: WAYLAND_DISPLAY is set');
  if (!process.env.DISPLAY || !/xvfb-run\./.test(process.env.XAUTHORITY ?? '')) {
    throw new Error('refusing to open a window outside xvfb-run (npm run test:acceptance)');
  }
}

export class Stack {
  readonly root: string;
  readonly home: string;
  readonly xdgConfig: string;
  readonly configDir: string;
  readonly runtimeDir: string;
  readonly socketPath: string;
  readonly engineConfigDir: string;
  readonly songsDir: string;
  readonly logDir: string;
  readonly binDir: string;
  engine: ChildProcess | null = null;
  core: ChildProcess | null = null;
  app: ElectronApplication | null = null;
  url = '';
  token = '';
  /** Every SSE message since the core started (meters and transport included). */
  readonly events: SseEvent[] = [];
  private sse: AbortController | null = null;
  private engineRuns = 0;
  private coreRuns = 0;
  private windowRuns = 0;
  readonly consoleLines: string[] = [];
  /** Extra engine flags for every start of this stack's engine (e.g. --virtual-loopback). */
  readonly engineArgs: string[];

  private constructor(root: string, engineArgs: string[]) {
    this.root = root;
    this.engineArgs = engineArgs;
    this.home = join(root, 'home');
    this.xdgConfig = join(root, 'config');
    this.configDir = join(root, 'config', 'krasibeats');
    this.runtimeDir = join(root, 'run');
    this.socketPath = join(root, 'run', 'krasibeats', 'engine.sock');
    this.engineConfigDir = join(root, 'engine');
    this.songsDir = join(root, 'songs');
    this.logDir = join(root, 'logs');
    this.binDir = join(root, 'bin');
  }

  static async create({ engineArgs = [] as string[] } = {}): Promise<Stack> {
    await mkdir(CACHE, { recursive: true });
    const root = await mkdtemp(ROOT_PREFIX);
    const s = new Stack(root, engineArgs);
    for (const dir of [
      s.home,
      s.configDir,
      join(s.runtimeDir, 'krasibeats'),
      s.engineConfigDir,
      s.songsDir,
      s.logDir,
      s.binDir,
    ]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    }
    await chmod(join(s.runtimeDir, 'krasibeats'), 0o700);
    // The core finds ffmpeg on PATH; ~/.local/bin may also hold the real claude, so only the
    // two ffmpeg tools are linked in, and the agent is the fake one from the settings.
    for (const tool of ['ffmpeg', 'ffprobe']) {
      const real = spawnSync('sh', ['-c', `command -v ${tool}`], {
        encoding: 'utf8',
      }).stdout.trim();
      if (real) await symlink(real, join(s.binDir, tool));
    }
    const settings = { agent: { claudePath: FAKE_CLAUDE } };
    await writeFile(join(s.configDir, 'settings.json'), `${JSON.stringify(settings)}\n`, {
      mode: 0o600,
    });
    return s;
  }

  private baseEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) {
      if (/^(CLAUDE|ANTHROPIC)_|^KB_AGENT_GROUP$|^WAYLAND_DISPLAY$/.test(name)) delete env[name];
    }
    env.HOME = this.home;
    env.XDG_CONFIG_HOME = this.xdgConfig;
    env.XDG_RUNTIME_DIR = this.runtimeDir;
    env.XDG_CACHE_HOME = join(this.root, 'cache');
    env.KB_SONGS_DIR = this.songsDir;
    env.KB_NO_UNITS = '1';
    env.KB_ACC_REPO = REPO;
    env.PATH = `${this.binDir}:/usr/local/bin:/usr/bin:/bin`;
    // No session bus: nothing here may reach the user's desktop (and no dbus autolaunch).
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${join(this.root, 'no-bus')}`;
    return env;
  }

  private log(name: string): number {
    return openSync(join(this.logDir, name), 'a');
  }

  private trackPid(pid: number | undefined): void {
    if (pid) writeFileSync(join(this.root, 'pids'), `${pid}\n`, { flag: 'a' });
  }

  // ---- engine ------------------------------------------------------------------------------

  async startEngine(): Promise<void> {
    // JUCE opens an X connection at start and, without DISPLAY, knocks on :0 (the real desktop; it
    // was refused for want of auth). xvfb-run's display is the harmless one to give it.
    assertXvfb();
    const env = this.baseEnv();
    const n = ++this.engineRuns;
    const out = this.log(`engine-${n}.log`);
    env.KB_ENGINE_BIN = ENGINE_BIN;
    const args = [
      '--socket',
      this.socketPath,
      '--driver',
      'virtual',
      '--config-dir',
      this.engineConfigDir,
    ];
    if (existsSync(join(REPO, 'engine', 'assets', 'kit', 'kit.json'))) {
      args.push('--kit-dir', join(REPO, 'engine', 'assets', 'kit'));
    }
    args.push(...this.engineArgs);
    const start = join(REPO, 'bin', 'krasibeats-engine-start');
    this.engine = spawn(start, args, { cwd: this.root, env, stdio: ['ignore', out, out] });
    this.trackPid(this.engine.pid);
    const child = this.engine;
    // Not the socket file: after a SIGKILL the old one is still there. This run's own log says
    // when it listens.
    const logFile = join(this.logDir, `engine-${n}.log`);
    await until(
      () => {
        if (child.exitCode !== null) throw new Error(`engine exited ${child.exitCode}`);
        return readFileSync(logFile, 'utf8').includes('started driver=virtual');
      },
      'the engine to start',
      20_000,
    );
  }

  /** systemd's view of a crash: SIGKILL, no cleanup. */
  async killEngine(): Promise<void> {
    const child = this.engine;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await gone;
  }

  // ---- core --------------------------------------------------------------------------------

  /**
   * `port` 0 lets the core pick; a number restarts it where the window already looks. `extraEnv`:
   * what the core's unit would set besides.
   */
  async startCore({ port = 0, extraEnv = {} as NodeJS.ProcessEnv } = {}): Promise<void> {
    const n = ++this.coreRuns;
    const out = this.log(`core-${n}.log`);
    const env = this.baseEnv();
    delete env.DISPLAY;
    delete env.XAUTHORITY;
    env.KB_FAKE_CLAUDE_LOG = join(this.logDir, 'fake-claude.jsonl');
    Object.assign(env, extraEnv);
    const coreJson = join(this.configDir, 'core.json');
    await rm(coreJson, { force: true });
    const start = join(REPO, 'bin', 'krasibeats-core-start');
    this.core = spawn(start, ['--engine', 'socket', '--port', String(port)], {
      cwd: this.root,
      env,
      stdio: ['ignore', out, out],
    });
    this.trackPid(this.core.pid);
    const child = this.core;
    await until(
      () => {
        if (child.exitCode !== null) throw new Error(`core exited ${child.exitCode}`);
        return existsSync(coreJson) && existsSync(join(this.configDir, 'token'));
      },
      'core.json and the token',
      20_000,
    );
    const info = JSON.parse(await readFile(coreJson, 'utf8')) as { port: number; pid: number };
    this.url = `http://127.0.0.1:${info.port}`;
    this.token = (await readFile(join(this.configDir, 'token'), 'utf8')).trim();
    this.listen();
  }

  async stopCore(): Promise<void> {
    this.sse?.abort();
    this.sse = null;
    await stopChild(this.core, 12_000);
  }

  /** The port the running (or last) core listens on. */
  get port(): number {
    return Number(new URL(this.url).port);
  }

  /** systemd's view of a core crash: SIGKILL, so core.json and the token stay behind. */
  async killCore(): Promise<void> {
    this.sse?.abort();
    this.sse = null;
    const child = this.core;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await gone;
  }

  /** Reads the core's SSE stream into `events`, reconnecting while the core runs. */
  private listen(): void {
    const ctrl = new AbortController();
    this.sse = ctrl;
    const url = this.url;
    void (async () => {
      while (!ctrl.signal.aborted) {
        try {
          const res = await fetch(`${url}/api/events`, {
            headers: { Authorization: `Bearer ${this.token}` },
            signal: ctrl.signal,
          });
          if (!res.body) throw new Error('no body');
          const decoder = new TextDecoder();
          let buffer = '';
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            buffer += decoder.decode(chunk, { stream: true });
            let cut: number;
            while ((cut = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, cut);
              buffer = buffer.slice(cut + 2);
              const type = /^event: (.+)$/m.exec(block)?.[1];
              const data = /^data: (.+)$/m.exec(block)?.[1];
              if (type && data) this.events.push({ type, data: JSON.parse(data), at: Date.now() });
            }
          }
        } catch {
          // The core went away or restarted: try again shortly.
        }
        if (!ctrl.signal.aborted) await sleep(200);
      }
    })();
  }

  /** The index to wait from: events after it are "new". */
  mark(): number {
    return this.events.length;
  }

  async waitEvent(
    type: string,
    pred: (data: any) => boolean = () => true,
    { since = 0, timeoutMs = 10_000 } = {},
  ): Promise<any> {
    const hit = await until(
      () => this.events.slice(since).find((e) => e.type === type && pred(e.data)),
      `an SSE '${type}' event`,
      timeoutMs,
      20,
    );
    return hit.data;
  }

  /** True once the core says the engine is connected (hello, or a later engine event). */
  engineState(): { connected: boolean; deviceOk: boolean } | null {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i]!;
      if (e.type === 'engine') return { connected: e.data.connected, deviceOk: e.data.deviceOk };
      if (e.type === 'hello') return e.data.engine;
    }
    return null;
  }

  async waitEngine(deviceOk = true, timeoutMs = 20_000): Promise<void> {
    await until(
      () => {
        const s = this.engineState();
        return s?.connected && s.deviceOk === deviceOk;
      },
      `the engine connected with deviceOk=${deviceOk}`,
      timeoutMs,
    );
  }

  async cmdRaw<T = any>(name: string, args: Record<string, unknown> = {}): Promise<CmdReply<T>> {
    const res = await fetch(`${this.url}/api/cmd`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ name, args }),
    });
    return { ...((await res.json()) as Omit<CmdReply<T>, 'status'>), status: res.status };
  }

  async cmd<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const body = await this.cmdRaw<T>(name, args);
    if (!body.ok) throw new Error(`${name}: ${body.error}`);
    return body.result as T;
  }

  /** The test hook: one virtual.* request to the engine through the core. */
  async virtual(type: string, fields: Record<string, unknown> = {}): Promise<any> {
    const res = await fetch(`${this.url}/api/test/virtual`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ type, ...fields }),
    });
    const body = (await res.json()) as CmdReply;
    if (!body.ok) throw new Error(`${type}: ${body.error}`);
    return body.result;
  }

  /**
   * Test setup, not a gesture: writes a mono float WAV into the song's audio/ (a sine, or a short
   * burst then silence) and pastes it as one clip. Returns the clip id.
   */
  async placeTone(
    trackId: string,
    at: number,
    beats: number,
    { hz = 440, amp = 0.5, burstMs = 0, name = 'tone' } = {},
  ): Promise<string> {
    const { song, songDir } = await this.song();
    const sr = song.sampleRate;
    const frames = Math.round(((beats * 60) / song.tempo) * sr);
    const sound = burstMs > 0 ? Math.round((burstMs / 1000) * sr) : frames;
    const x = new Float32Array(frames);
    for (let i = 0; i < Math.min(sound, frames); i++)
      x[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr);
    const file = `${name}-${Date.now()}.wav`;
    await mkdir(join(songDir, 'audio'), { recursive: true });
    await writeFile(join(songDir, 'audio', file), floatWav(x, sr));
    const clip = {
      kind: 'audio',
      name: name.toUpperCase(),
      start: 0,
      length: beats,
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
      takes: [{ id: 'x', file: `audio/${file}`, offset: 0 }],
      activeTake: 0,
    };
    const { created } = await this.cmd<{ created: string[] }>('clip.paste', {
      clips: [clip],
      trackId,
      at,
    });
    // No settle: since ACC-A song.set maps every clip file before it replies, and the
    // core's play waits for that reply, so a clip played at once sounds from its first sample.
    return created[0]!;
  }

  /** What the engine sends to its outputs while `during` runs, as a stereo float WAV. */
  async capture(name: string, during: () => Promise<void>): Promise<Wav> {
    const file = join(this.root, `capture-${name}.wav`);
    await this.virtual('virtual.capture', { on: true, file });
    try {
      await during();
    } finally {
      await this.virtual('virtual.capture', { on: false });
    }
    return readWav(file);
  }

  /** Plays [from, from + seconds) through the API and waits for it to stop. */
  async playFor(from: number, seconds: number): Promise<void> {
    const since = this.mark();
    await this.cmd('transport.play', { from });
    await this.waitEvent('transport', (t) => t.playing, { since });
    await sleep(seconds * 1000);
    const stop = this.mark();
    await this.cmd('transport.stop');
    await this.waitEvent('transport', (t) => !t.playing, { since: stop });
  }

  async song(): Promise<{ song: Song; songDir: string }> {
    return this.cmd('song.get');
  }

  /** song.json as it is on disk (what autosave wrote), not the core's memory. */
  async songOnDisk(songDir?: string): Promise<Song> {
    const dir = songDir ?? (await this.song()).songDir;
    return JSON.parse(await readFile(join(dir, 'song.json'), 'utf8')) as Song;
  }

  /** Waits until song.json on disk satisfies `check` (autosave runs ≤ 2 s after a change). */
  async diskSong(check: (s: Song) => boolean, what: string, timeoutMs = 6000): Promise<Song> {
    const { songDir } = await this.song();
    return until(
      async () => {
        const s = await this.songOnDisk(songDir);
        return check(s) ? s : null;
      },
      `song.json on disk: ${what}`,
      timeoutMs,
      100,
    );
  }

  files(dir: string): string[] {
    try {
      return readdirSync(dir).sort();
    } catch {
      return [];
    }
  }

  /** `kb <args>` with this stack's config dir, exit code and output as they are. */
  kb(...args: string[]): KbRun {
    const r = spawnSync(process.execPath, [join(REPO, 'bin', 'kb.ts'), ...args], {
      cwd: REPO,
      env: this.baseEnv(),
      encoding: 'utf8',
      timeout: 15_000,
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  /** `kb status --json`, the CLI everyone else uses. */
  kbStatus(): any {
    const r = this.kb('status', '--json');
    if (r.status !== 0) throw new Error(`kb status failed (${r.status}): ${r.stderr}`);
    return JSON.parse(r.stdout);
  }

  // ---- window ------------------------------------------------------------------------------

  /** The real window: app/main.cjs in Electron, unsandboxed like Ubuntu needs, on xvfb's X11. */
  async launchWindow(): Promise<Page> {
    assertXvfb();
    const env = this.baseEnv();
    const n = ++this.windowRuns;
    const app = await _electron.launch({
      executablePath: ELECTRON,
      args: ['--no-sandbox', '--ozone-platform=x11', join(REPO, 'app', 'main.cjs')],
      cwd: REPO,
      env: env as Record<string, string>,
      timeout: 30_000,
    });
    this.app = app;
    this.trackPid(app.process().pid);
    app.process().stdout?.on('data', (d: Buffer) => this.appendLog(`window-${n}.log`, d));
    app.process().stderr?.on('data', (d: Buffer) => this.appendLog(`window-${n}.log`, d));
    const page = await app.firstWindow();
    this.watchConsole(page);
    await page.waitForSelector('.arr', { timeout: 30_000 });
    return page;
  }

  watchConsole(page: Page): void {
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') {
        this.consoleLines.push(`${m.type()}: ${m.text()}`);
      }
    });
    page.on('pageerror', (e) => this.consoleLines.push(`pageerror: ${e.message}`));
  }

  private appendLog(name: string, d: Buffer): void {
    writeFileSync(join(this.logDir, name), d, { flag: 'a' });
  }

  /** The window dies the hard way (no close handlers), like a crashed or killed screen. */
  async killWindow(): Promise<void> {
    const app = this.app;
    this.app = null;
    if (!app) return;
    const proc = app.process();
    if (proc.exitCode === null && proc.signalCode === null) {
      const gone = new Promise((r) => proc.once('exit', r));
      // The whole process group, like systemd killing the screen's cgroup: no helpers linger.
      killGroup(proc.pid);
      await gone;
    }
    await app.close().catch(() => {});
  }

  async closeWindow(): Promise<void> {
    const app = this.app;
    this.app = null;
    if (!app) return;
    const proc = app.process();
    await Promise.race([app.close().catch(() => {}), sleep(10_000)]);
    if (proc.exitCode === null && proc.signalCode === null) killGroup(proc.pid);
  }

  // ---- all ---------------------------------------------------------------------------------

  /** Engine, then core (connected to it). */
  async start(): Promise<void> {
    await this.startEngine();
    await this.startCore();
    await this.waitEngine(true);
  }

  async close({ keep = false } = {}): Promise<void> {
    await this.closeWindow().catch(() => {});
    await this.stopCore().catch(() => {});
    await stopChild(this.engine, 8000).catch(() => {});
    killTracked(this.root);
    if (!keep) await rm(this.root, { recursive: true, force: true });
  }
}

/** SIGKILL to the group `pid` leads (Playwright starts Electron detached), else to `pid`. */
function killGroup(pid: number | undefined): void {
  if (!pid) return;
  let pgid = 0;
  try {
    pgid = Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[2]);
  } catch {
    return;
  }
  try {
    process.kill(pgid === pid ? -pid : pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/** Kills whatever pid in `<root>/pids` still runs one of our programs from that root. */
export function killTracked(root: string): string[] {
  const killed: string[] = [];
  let pids: number[] = [];
  try {
    pids = readFileSync(join(root, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number);
  } catch {
    return killed;
  }
  for (const pid of pids) {
    if (!alive(pid)) continue;
    let cmdline = '';
    let environ = '';
    try {
      cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
      environ = readFileSync(`/proc/${pid}/environ`, 'utf8');
    } catch {
      continue;
    }
    // Only a process of this run: its command or environment names the throwaway root.
    if (!cmdline.includes(root) && !environ.includes(resolve(root))) continue;
    try {
      process.kill(pid, 'SIGKILL');
      killed.push(`${pid} ${cmdline.slice(0, 120)}`);
    } catch {
      // Already gone.
    }
  }
  return killed;
}
