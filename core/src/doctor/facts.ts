// Looks at this computer for `krasibeats doctor`. It changes nothing, needs nothing to run, and no
// question it asks may take it down: what cannot be found out counts as not there.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, realpath, stat, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pwDump } from '../audio/devices.ts';
import { callCore, connectCore, readFirstEvents } from '../client/core-client.ts';
import type { AppInfo } from '../core-types.ts';
import {
  corePaths,
  findExecutable,
  findYtdlp,
  isProgram,
  programVersion,
  songsDirFor,
} from '../locations.ts';
import { readSettingsFile } from '../store/settings.ts';
import type { Settings } from '../store/settings.ts';
import type { Facts, ServiceState } from './checks.ts';
import { readSystem } from './packages.ts';

interface Answer {
  /** Null when it could not be started or did not end in time. */
  code: number | null;
  /** What it printed, errors too. */
  text: string;
}

function ask(program: string, args: string[], env: NodeJS.ProcessEnv): Promise<Answer> {
  return new Promise((resolve) => {
    execFile(program, args, { env, timeout: 5000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      resolve({ code, text: `${stdout}${stderr}` });
    });
  });
}

/** What the shell programs in bin/ go by, so that there is one answer to each of these. */
async function fromShell(root: string, env: NodeJS.ProcessEnv) {
  const script =
    'ROOT="$1"; . "$ROOT/bin/lib.sh"; ' +
    'printf "%s\\n" "$PACKAGED" "$(window_sandbox)" "$(engine_file)" "$ELECTRON"';
  const { text } = await ask('bash', ['-c', script, 'doctor', root], env);
  const [packaged, sandbox, engineFile = '', electron = ''] = text.split('\n');
  const inTheWay = (['apparmor', 'namespaces'] as const).find((name) => name === sandbox);
  return {
    packaged: packaged === '1',
    engineFile,
    window: {
      electron: await isProgram(electron),
      built: await access(join(root, 'screen', 'dist', 'index.html')).then(
        () => true,
        () => false,
      ),
      sandbox: inTheWay ?? ('on' as const),
    },
  };
}

async function engineFacts(
  file: string,
  pwJack: boolean,
  env: NodeJS.ProcessEnv,
): Promise<Facts['engine']> {
  const exists = await isProgram(file);
  if (!exists || !(await findExecutable('ldd', env))) return { exists, libraries: null };
  // With pw-jack the engine gets PipeWire's JACK library from a folder of its own.
  const [program, ...args] = pwJack ? ['pw-jack', 'ldd', file] : ['ldd', file];
  const { text } = await ask(program!, args, { ...env, LC_ALL: 'C' });
  return {
    exists,
    libraries: {
      missing: [...text.matchAll(/^\s*(\S+) => not found/gm)].map((m) => m[1]!),
      tooNew: /version `(\S+)' not found/.exec(text)?.[1] ?? null,
      // Only PipeWire's own JACK library pulls in the one of PipeWire.
      jack: /^\s*libpipewire-\S+ => \//m.test(text)
        ? 'pipewire'
        : /^\s*libjack\.\S+ => \//m.test(text)
          ? 'other'
          : null,
    },
  };
}

function stateOf(unit: Map<string, string>): ServiceState {
  if (unit.get('LoadState') === 'not-found') return 'absent';
  const state = unit.get('ActiveState');
  if (state === 'failed' || unit.get('SubState') === 'auto-restart') return 'failed';
  return state === 'active' || state === 'activating' || state === 'reloading'
    ? 'active'
    : 'stopped';
}

const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/** An installed copy by the name that an update leaves as it is: `current`, while that is this one. */
async function lastingName(root: string): Promise<string> {
  const current = join(root, '..', '..', 'current');
  return (await real(current)) === (await real(root)) ? current : root;
}

async function serviceFacts(root: string, env: NodeJS.ProcessEnv): Promise<Facts['services']> {
  const names = ['krasibeats-engine.service', 'krasibeats-core.service'];
  const wanted = ['Id', 'LoadState', 'ActiveState', 'SubState', 'ExecStart'];
  const args = ['--user', 'show', ...wanted.flatMap((name) => ['-p', name]), ...names];
  const { code, text } = await ask('systemctl', args, env);
  if (code !== 0) return null;
  const units = text.split(/\n\n+/).map(
    (block) =>
      new Map(
        block.split('\n').map((line): [string, string] => {
          const at = line.indexOf('=');
          return [line.slice(0, at), line.slice(at + 1)];
        }),
      ),
  );
  const [engine, core] = names.map((name) => units.find((unit) => unit.get('Id') === name));
  if (!engine || !core) return null;
  const program = /path=(.*?)\/bin\/krasibeats-engine-start ;/.exec(engine.get('ExecStart') ?? '');
  const from = program && (await real(program[1]!));
  return {
    engine: stateOf(engine),
    core: stateOf(core),
    ...(from && from !== (await real(root)) ? { elsewhere: from } : {}),
  };
}

async function coreFacts(configDir: string): Promise<Facts['core']> {
  try {
    const conn = await connectCore(configDir);
    const { hello } = await readFirstEvents(conn, ['hello'], 3000);
    const outcome = await callCore(conn, 'app.info', {});
    const info = outcome.ok ? (outcome.result as AppInfo) : null;
    return {
      ...(info ? { version: info.version } : {}),
      engineConnected: (hello as { engine: { connected: boolean } }).engine.connected,
      // One from before app.info says nothing about it.
      agentAvailable: info?.agent.available ?? true,
    };
  } catch {
    return null;
  }
}

async function songsFacts(dir: string): Promise<Facts['songs']> {
  // The folder is made when it is needed: until then, the one above it counts.
  let at = dir;
  while (!(await stat(at).catch(() => null)) && dirname(at) !== at) at = dirname(at);
  try {
    if (!(await stat(at)).isDirectory()) return { dir, problem: 'not writable' };
    await access(at, constants.W_OK | constants.X_OK);
  } catch {
    return { dir, problem: 'not writable' };
  }
  const disk = await statfs(at).catch(() => null);
  return disk ? { dir, freeMb: Math.floor((disk.bavail * disk.bsize) / 1024 / 1024) } : { dir };
}

async function agentFacts(settings: Settings, env: NodeJS.ProcessEnv): Promise<Facts['agent']> {
  const chosen = settings.agent?.claudePath;
  const program = chosen ?? (await findExecutable('claude', env));
  if (!program) return {};
  if (!(await isProgram(program))) return chosen ? { program, broken: true } : {};
  // Its version and nothing else: whether it is signed in is between the player and that program.
  const { code, text } = await ask(program, ['--version'], env);
  const version = code === 0 ? /\d+\.\d+\S*/.exec(text)?.[0] : undefined;
  return { program, ...(version ? { version } : {}) };
}

/** `running: false` leaves out the core, which can take a moment to answer. */
export async function collectFacts(
  root: string,
  environment: NodeJS.ProcessEnv = process.env,
  { running = true } = {},
): Promise<Facts> {
  // Electron as Node would hand this on to every program that is an Electron itself.
  const { ELECTRON_RUN_AS_NODE: _, ...env } = environment;
  const system = (file: string) =>
    readFile(`${env.KB_SYSROOT ?? ''}${file}`, 'utf8').catch(() => '');
  const { configDir } = corePaths(env);
  const { settings, problem: settingsProblem } = await readSettingsFile(configDir);
  const pwJack = (await findExecutable('pw-jack', env)) !== undefined;
  const { packaged, engineFile, window } = await fromShell(root, env);
  const pipewire = async () => {
    if (!(await findExecutable('pw-dump', env))) return { toolMissing: true as const };
    const dump = await pwDump(env).catch(() => undefined);
    return dump === undefined ? {} : { dump };
  };
  const [version, osRelease, cards, found, engine, services, core, ffmpeg, ytdlp, songs, agent] =
    await Promise.all([
      programVersion(),
      system('/etc/os-release'),
      system('/proc/asound/cards'),
      pipewire(),
      engineFacts(engineFile, pwJack, env),
      serviceFacts(root, env),
      running ? coreFacts(configDir) : null,
      findExecutable('ffmpeg', env),
      findYtdlp(env),
      songsFacts(songsDirFor(settings, env)),
      agentFacts(settings, env),
    ]);
  return {
    version,
    root: await lastingName(root),
    packaged,
    home: env.HOME || homedir(),
    system: readSystem(osRelease),
    pipewire: found,
    soundCards: /^\s*\d+ \[/m.test(cards),
    pwJack,
    engine,
    services,
    core,
    audio: settings.audio,
    ffmpeg: ffmpeg !== undefined,
    ytdlp: ytdlp !== undefined,
    songs,
    settingsFile: join(configDir, 'settings.json'),
    ...(settingsProblem ? { settingsProblem } : {}),
    agent,
    window,
  };
}
