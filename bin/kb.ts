#!/usr/bin/env node
// The command line, started by bin/kb and bin/krasibeats: talks to the running core. Finds it
// through $XDG_CONFIG_HOME/krasibeats (core.json and the 0600 token file); the token never appears
// on a command line or in output.
import { join } from 'node:path';
import {
  callCore,
  connectCore,
  CoreUnavailable,
  readFirstEvents,
} from '../core/src/client/core-client.ts';
import type { CoreConnection } from '../core/src/client/core-client.ts';
import type { AppInfo, TransportState } from '../core/src/core-types.ts';
import { checksFor, lineFor, report } from '../core/src/doctor/checks.ts';
import { collectFacts } from '../core/src/doctor/facts.ts';
import { corePaths, programVersion } from '../core/src/locations.ts';
import { runMcpServer } from '../core/src/mcp/server.ts';
import type { Song } from '../core/src/model/types.ts';

const USAGE = `Usage:
  krasibeats                          Open the window.
  krasibeats doctor [--json]          What this computer lacks for KrasiBeats, and what to do about
                                      it. Exit 1 when something it needs is missing.
  krasibeats status [--json]          Is the core running? Its sound engine, song and folder.
  krasibeats call <command> [json]    Run one command (docs/api.md) and print its result.
                                      json defaults to {}; "-" reads it from stdin.
  krasibeats mcp                      Tool server (MCP on stdio) for an AI agent of your own: it can
                                      read and edit the open song (docs/agents.md).
  krasibeats busy                     For scripts: exit 0 while the song plays, records or is
                                      exported, or the audio device changes; else 1.
  krasibeats version                  Print the version.`;

interface Hello {
  rev: number;
  engine: {
    connected: boolean;
    driver: string | null;
    deviceOk: boolean;
    device?: string;
    output?: string;
    outputOk?: boolean;
    sampleRate: number;
  };
}

interface SongEvent {
  rev: number;
  song: Song;
  songDir: string;
  undoLabel?: string;
}

const out = (line: string) => process.stdout.write(`${line}\n`);
const err = (line: string) => process.stderr.write(`${line}\n`);

/** "Acme Box", "Acme TV (not connected)" or "none". */
function deviceWords(name: string | undefined, ok: boolean): string {
  if (!name) return 'none';
  return ok ? name : `${name} (not connected)`;
}

async function status(conn: CoreConnection, json: boolean): Promise<number> {
  const events = await readFirstEvents(conn, ['hello', 'song']);
  const hello = events.hello as Hello;
  const song = events.song as SongEvent;
  if (json) {
    out(
      JSON.stringify({
        core: { pid: conn.pid, port: conn.port },
        engine: hello.engine,
        rev: song.rev,
        song: { name: song.song.name, tracks: song.song.tracks.length },
        songDir: song.songDir,
      }),
    );
    return 0;
  }
  const e = hello.engine;
  out(`KrasiBeats core: running (pid ${conn.pid}, http://127.0.0.1:${conn.port})`);
  out(
    e.connected
      ? `Sound engine: connected (${e.driver ?? 'unknown driver'}), ` +
          `${e.deviceOk ? 'device ok' : 'no audio device'}, ${e.sampleRate} Hz`
      : 'Sound engine: not connected',
  );
  if (e.connected) {
    out(`Input: ${deviceWords(e.device, e.deviceOk)}`);
    // An older engine does not say whether its output is there.
    out(`Output: ${deviceWords(e.output, e.outputOk !== false)}`);
  }
  out(`Song: ${song.song.name} (rev ${song.rev}, ${song.song.tracks.length} tracks)`);
  out(`Folder: ${song.songDir}`);
  if (song.undoLabel) out(`Last change: ${song.undoLabel}`);
  return 0;
}

/** For scripts that must not cut anything off: says what goes on and returns 0, or 1 when quiet. */
async function busy(configDir: string): Promise<number> {
  try {
    const conn = await connectCore(configDir);
    const info = await callCore(conn, 'app.info', {});
    const going = info.ok ? (info.result as Partial<AppInfo>).busy : undefined;
    if (going !== undefined) {
      if (going) out(going);
      return going ? 0 : 1;
    }
    // An older core does not say it. Its transport reports while it rolls, 30 times a second.
    const { transport } = await readFirstEvents(conn, ['transport'], 1000);
    const { playing, recording, countIn } = transport as TransportState;
    if (!playing && !recording && !countIn) return 1;
    out(recording || countIn ? 'recording' : 'playing');
    return 0;
  } catch (error) {
    if (error instanceof CoreUnavailable) return 1;
    throw error;
  }
}

/** `--lacking` is for install.sh: only what has to be installed or plugged in, or not a word. */
async function doctor(options: string[]): Promise<number> {
  if (options.some((option) => option !== '--json' && option !== '--lacking')) {
    err(USAGE);
    return 2;
  }
  const lacking = options.includes('--lacking');
  const root = join(import.meta.dirname, '..');
  const facts = await collectFacts(root, process.env, { running: !lacking });
  const nothingToInstall = ['services', 'core', 'settings'];
  const checks = checksFor(facts).filter(
    ({ id, state }) => !lacking || (state === 'fix' && !nothingToInstall.includes(id)),
  );
  const ok = checks.every(({ state }) => state !== 'fix');
  if (options.includes('--json')) {
    out(JSON.stringify({ version: facts.version, system: facts.system.name, ok, checks }, null, 2));
  } else if (lacking) checks.forEach((check) => out(lineFor(check)));
  else out(report(facts, checks));
  return ok ? 0 : 1;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function call(conn: CoreConnection, args: string[]): Promise<number> {
  const [name, rawJson] = args;
  if (!name || args.length > 2) {
    err(USAGE);
    return 2;
  }
  let parsed: unknown = {};
  if (rawJson !== undefined) {
    try {
      parsed = JSON.parse(rawJson === '-' ? await readStdin() : rawJson);
    } catch {
      err(`The arguments must be JSON, for example: krasibeats call song.setTempo '{"bpm": 100}'`);
      return 2;
    }
  }
  // An agent shelling out to kb joins its turn's undo step, like `kb mcp` does.
  const outcome = await callCore(conn, name, parsed, process.env.KB_AGENT_GROUP || undefined);
  if (!outcome.ok) {
    err(`Error: ${outcome.error}`);
    return 1;
  }
  out(JSON.stringify(outcome.result, null, 2));
  return 0;
}

async function main(argv: string[]): Promise<number | null> {
  const [command, ...rest] = argv;
  const { configDir } = corePaths();
  switch (command) {
    case 'mcp':
      await runMcpServer({
        configDir,
        version: await programVersion(),
        group: process.env.KB_AGENT_GROUP || undefined,
      });
      return null;
    case 'status':
      return status(await connectCore(configDir), rest.includes('--json'));
    case 'call':
      return call(await connectCore(configDir), rest);
    case 'doctor':
      return doctor(rest);
    case 'busy':
      return busy(configDir);
    case 'version':
    case '--version':
      out(await programVersion());
      return 0;
    case 'help':
    case '--help':
    case '-h':
      out(USAGE);
      return 0;
    default:
      err(command ? `Unknown command '${command}'\n${USAGE}` : USAGE);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (error: unknown) => {
    err(error instanceof CoreUnavailable ? error.message : `krasibeats failed: ${String(error)}`);
    process.exitCode = 1;
  },
);
