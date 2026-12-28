// Uses an installed KrasiBeats the way its owner would, in throwaway folders and without a sound
// server: the real engine (virtual driver), the real core, the command line, the tool server for
// agents and the real window. Run it with the packaged Electron as Node:
//   ELECTRON_RUN_AS_NODE=1 <root>/electron/electron tests/package/smoke.mjs <root> <krasibeats> <pictures>
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const [root, krasibeats, shots] = process.argv.slice(2);
const work = await mkdtemp(
  join(existsSync('/shots') ? tmpdir() : join(homedir(), '.cache'), 'kb-smoke-'),
);
const dirs = {
  config: 'config',
  run: 'run',
  cache: 'cache',
  songs: 'songs',
  engine: 'engine',
  home: 'home',
};
for (const key of Object.keys(dirs)) {
  dirs[key] = join(work, dirs[key]);
  mkdirSync(dirs[key], { recursive: true, mode: 0o700 });
}
mkdirSync(join(dirs.run, 'krasibeats'), { recursive: true, mode: 0o700 });
const socket = join(dirs.run, 'krasibeats', 'engine.sock');

const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(ELECTRON_|WAYLAND_|DBUS_|XDG_|KB_|CLAUDE|ANTHROPIC)/.test(name)) delete env[name];
}
Object.assign(env, {
  HOME: dirs.home,
  XDG_CONFIG_HOME: dirs.config,
  XDG_RUNTIME_DIR: dirs.run,
  XDG_CACHE_HOME: dirs.cache,
  KB_SONGS_DIR: dirs.songs,
  KB_NO_UNITS: '1',
  DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(work, 'no-bus')}`,
});

const children = [];
let failed = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(name, file, args, extra = {}) {
  const log = openSync(join(work, `${name}.log`), 'a');
  const child = spawn(file, args, {
    env: { ...env, ...extra },
    stdio: ['ignore', log, log],
    detached: true,
  });
  children.push(child);
  return child;
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < end) {
    try {
      const found = await check();
      if (found) return found;
    } catch (error) {
      last = String(error);
    }
    await sleep(150);
  }
  throw new Error(`${what}: nothing after ${timeoutMs / 1000} s ${last}`);
}

/** One line per thing a stranger expects; the run goes on after a red one, to show them all. */
async function check(name, run) {
  const t0 = Date.now();
  try {
    const detail = await run();
    console.log(
      `ok    ${name}${detail ? `: ${detail}` : ''} (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
    );
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message}`);
  }
}

function must(condition, message) {
  if (!condition) throw new Error(message);
}

function kb(args, input) {
  const run = spawnSync(krasibeats, args, { env, encoding: 'utf8', timeout: 120_000, input });
  return { code: run.status, out: run.stdout ?? '', err: `${run.stderr ?? ''}${run.error ?? ''}` };
}

function call(command, args = {}) {
  const run = kb(['call', command, JSON.stringify(args)]);
  must(run.code === 0, `${command} said: ${(run.err || run.out).trim().slice(0, 300)}`);
  return JSON.parse(run.out);
}

/** Loudest sample in dBFS and the length in seconds, read by ffmpeg like any player would. */
function hear(file) {
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    {
      encoding: 'utf8',
    },
  );
  const volume = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'],
    {
      encoding: 'utf8',
    },
  );
  return {
    seconds: Number(probe.stdout),
    peakDb: Number(/max_volume: (-?[\d.]+) dB/.exec(volume.stderr)?.[1]),
  };
}

function sounds(file, what) {
  must(existsSync(file), `${what} is missing: ${file}`);
  const { seconds, peakDb } = hear(file);
  must(seconds > 5, `${what} is ${seconds} s long`);
  must(peakDb > -40 && peakDb <= 0.1, `${what} peaks at ${peakDb} dB`);
  return `${seconds.toFixed(1)} s, peak ${peakDb} dB, ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB`;
}

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

await check('the doctor runs before anything does', () => {
  const run = kb(['doctor']);
  must(!/\n\s+at /.test(run.out + run.err), `a stack trace:\n${run.out}${run.err}`);
  must(run.out.split('\n').length >= 6, `few lines (exit ${run.code}):\n${run.out}${run.err}`);
  writeFileSync(join(shots, 'doctor.txt'), run.out);
  return `${run.out.trim().split('\n').length} lines, exit ${run.code}`;
});

await check('the sound engine starts', async () => {
  start('engine', join(root, 'bin/krasibeats-engine-start'), [
    '--driver',
    'virtual',
    '--socket',
    socket,
    '--config-dir',
    dirs.engine,
  ]);
  await until('the engine', () =>
    readFileSync(join(work, 'engine.log'), 'utf8').includes('started driver=virtual'),
  );
});

await check('the core starts and finds the engine', async () => {
  start('core', join(root, 'bin/krasibeats-core-start'), []);
  await until('core.json', () => existsSync(join(dirs.config, 'krasibeats', 'core.json')));
  const status = await until('the engine link', () => {
    const run = kb(['status', '--json']);
    const state = run.code === 0 ? JSON.parse(run.out) : null;
    return state?.engine.connected && state;
  });
  return `engine ${status.engine.driver}, ${status.engine.sampleRate} Hz`;
});

await check('it is the version on the package', () => {
  const info = call('app.info');
  must(info.version === version, `says ${info.version}, the package is ${version}`);
  must(info.ffmpeg === true, 'ffmpeg was not found');
  return `${info.version}, agent: ${info.agent.available ? 'found' : info.agent.why}`;
});

let song = null;
await check('the demo song opens', () => {
  const demo = call('song.demo');
  song = call('song.get').song;
  must(song.tracks.length >= 3, `only ${song.tracks.length} tracks`);
  return `${song.name}, ${song.tracks.length} tracks, ${song.tempo} BPM, ${demo.songDir.replace(work, '…')}`;
});

await check('the MP3 has the music in it', () => sounds(call('export.mp3').file, 'the MP3'));
await check('so does the WAV', () => sounds(call('export.wav').file, 'the WAV'));
await check('and every stem', () => {
  const { files } = call('export.stems');
  must(files.length >= 3, `only ${files.length} stems`);
  return files.map((f) => `${f.name}: ${sounds(f.file, f.name).split(',')[1].trim()}`).join('; ');
});

await check('an edit and its undo', () => {
  const track = song.tracks[0];
  call('track.rename', { trackId: track.id, name: 'HELLO' });
  must(call('song.get').song.tracks[0].name === 'HELLO', 'the name did not change');
  call('undo');
  must(call('song.get').song.tracks[0].name === track.name, 'undo did not bring the name back');
});

await check('a bass from the guitar, with the recorded notes', () => {
  const guitar = song.tracks.find((t) => t.name === 'GUITAR');
  must(guitar, 'the demo song has no guitar');
  // In place of the one the demo song has there.
  const made = call('bass.fromTrack', {
    ...{ sourceTrackId: guitar.id, start: 0, end: 16, replace: true },
  });
  must(made.notes > 10, `only ${made.notes} notes`);
  const { notes, sound } = call('bass.notes', { clipId: made.clipId });
  must(notes.length === made.notes, `${notes.length} notes to read, ${made.notes} written`);
  const { songDir } = call('song.get');
  const heard = sounds(join(songDir, made.file), 'the bass');
  call('undo');
  return `${made.notes} notes, ${sound}, ${heard}`;
});

await check('the tool server answers an agent', async () => {
  const lines = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'smoke', version: '1' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ];
  const child = spawn(krasibeats, ['mcp'], {
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: true,
  });
  children.push(child);
  let text = '';
  child.stdout.on('data', (chunk) => (text += chunk));
  child.stdin.write(lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  const answer = await until('tools/list', () =>
    text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((message) => message.id === 2),
  );
  child.stdin.end();
  must(answer.result.tools.length > 40, `only ${answer.result.tools.length} tools`);
  return `${answer.result.tools.length} tools`;
});

await check('the window opens and shows the song', async () => {
  const port = 9400 + (process.pid % 500);
  // With or without the browser's sandbox, as the launcher itself decides on this system.
  const asked = ['-c', '. "$ROOT/bin/lib.sh"; need_electron; window_sandbox'];
  const sandbox = spawnSync('bash', asked, {
    env: { ...env, ROOT: root },
    encoding: 'utf8',
  }).stdout.trim();
  must(sandbox, 'the launcher does not say whether the window can use its sandbox');
  start(
    'window',
    'xvfb-run',
    [
      '-a',
      '-s',
      '-screen 0 1600x1000x24',
      join(root, 'electron/electron'),
      ...(sandbox === 'on' ? [] : ['--no-sandbox']),
      `--remote-debugging-port=${port}`,
      '--ozone-platform=x11',
      join(root, 'app/main.cjs'),
    ],
    { TMPDIR: work },
  );
  const page = await until(
    'the page',
    async () => {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      return pages.find((p) => p.type === 'page' && p.url.startsWith('http://127.0.0.1'));
    },
    45_000,
  );
  const socketToPage = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socketToPage.onopen = resolve;
    socketToPage.onerror = () => reject(new Error('no debugger socket'));
  });
  let next = 0;
  const ask = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => reject(new Error(`${method} did not answer`)), 15_000);
      const listen = (event) => {
        const message = JSON.parse(event.data);
        if (message.id !== id) return;
        clearTimeout(timer);
        socketToPage.removeEventListener('message', listen);
        resolve(message.result);
      };
      socketToPage.addEventListener('message', listen);
      socketToPage.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) =>
    (await ask('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  const names = await until('the tracks', async () => {
    const found = await evaluate(`[...document.querySelectorAll('.hd')].length`);
    return found >= song.tracks.length && found;
  });
  await sleep(1500);
  const picture = await ask('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, 'window.png'), Buffer.from(picture.data, 'base64'));
  socketToPage.close();
  return `${names} tracks on screen, sandbox: ${sandbox}`;
});

for (const child of children) {
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // it has already ended
  }
}
await sleep(1500);
if (failed) {
  for (const name of ['engine', 'core', 'window']) {
    const file = join(work, `${name}.log`);
    if (existsSync(file))
      console.log(`--- ${name}.log\n${readFileSync(file, 'utf8').slice(-3000)}`);
  }
}
console.log(failed ? `${failed} things are wrong` : 'Everything works.');
process.exit(failed ? 1 : 0);
