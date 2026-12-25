#!/usr/bin/env node
// The KrasiBeats core process: node core/src/main.ts [--engine socket|fake] [--port N]
// Opens the last song (or makes "New Song"), serves the API on 127.0.0.1, and saves on SIGTERM.
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { AgentRunner } from './agent/runner.ts';
import { systemAudioHost } from './audio/device-service.ts';
import { runningCore } from './client/core-client.ts';
import { Core } from './core.ts';
import { EngineClient } from './engine/client.ts';
import type { Engine } from './engine/engine.ts';
import { engineSocketPath } from './engine/engine.ts';
import { FakeEngine } from './engine/fake-engine.ts';
import { corePaths, findExecutable, songsDirFor } from './locations.ts';
import { log } from './log.ts';
import { becomeTheCore } from './only-core.ts';
import { startServer } from './server/http.ts';
import type { CoreServer } from './server/http.ts';
import { ensureConfigDir, newToken, openSettings } from './store/settings.ts';

const REPO_DIR = join(import.meta.dirname, '..', '..');
const DEFAULT_PORT = 47800;
const SHUTDOWN_LIMIT_MS = 10_000;

const USAGE = 'Usage: node core/src/main.ts [--engine socket|fake] [--port N]';

interface CliOptions {
  engine: 'socket' | 'fake';
  port: number;
}

function parseCli(argv: string[]): CliOptions {
  const { values } = parseArgs({
    args: argv,
    options: { engine: { type: 'string' }, port: { type: 'string' } },
    strict: true,
  });
  const engine = values.engine ?? 'socket';
  if (engine !== 'socket' && engine !== 'fake') throw new Error(`--engine must be socket or fake`);
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('--port must be a whole number from 0 to 65535');
  }
  return { engine, port };
}

// A stray error must not take the song down with it: log it and keep serving.
process.on('uncaughtException', (error) => {
  log.error('Uncaught exception (the core keeps running)', error);
});
process.on('unhandledRejection', (reason) => {
  log.error('Unhandled promise rejection (the core keeps running)', reason);
});

async function main(): Promise<void> {
  let cli: CliOptions;
  try {
    cli = parseCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${USAGE}\n`);
    process.exit(2);
  }
  const paths = corePaths();
  // Two cores would save the same song over each other, and the new token would shut the window out
  // of the first one. Not a failure: systemd would only start this one again.
  const other = await runningCore(paths.configDir);
  if (other) {
    log.warn(
      `KrasiBeats runs already (pid ${other.pid}), so this second core stops. ` +
        `To start this one instead, end that one first: kill ${other.pid}`,
    );
    process.exit(0);
  }
  await ensureConfigDir(paths.configDir);
  if (!(await becomeTheCore(paths.configDir))) {
    log.warn('KrasiBeats starts already, so this second core stops');
    process.exit(0);
  }
  const { settings, notice } = await openSettings(paths.configDir);
  const token = await newToken(paths.configDir);
  const engine: Engine =
    cli.engine === 'fake'
      ? new FakeEngine()
      : new EngineClient({ socketPath: engineSocketPath(paths.runtimeDir) });
  if (!(await findExecutable('ffmpeg'))) {
    log.warn('ffmpeg was not found; import and export will fail until it is installed');
  }
  const claudeConfigDir = settings.agent?.claudeConfigDir;

  const core = await Core.start({
    configDir: paths.configDir,
    songsDir: songsDirFor(settings),
    engine,
    settings,
    ...(notice ? { notice } : {}),
    // Nothing to start again behind the fake engine, whatever the environment says.
    audio: systemAudioHost(
      cli.engine === 'fake' ? { ...process.env, KB_ENGINE_UNIT: '' } : process.env,
    ),
    agent: (c) =>
      new AgentRunner({
        core: c,
        kbScript: join(REPO_DIR, 'bin', 'kb.ts'),
        workDir: join(paths.configDir, 'agent'),
        ...(claudeConfigDir ? { claudeConfigDir } : {}),
      }),
  });
  let server: CoreServer;
  try {
    server = await startServer({
      core,
      token,
      port: cli.port,
      distDir: join(REPO_DIR, 'screen', 'dist'),
      configDir: paths.configDir,
    });
  } catch (error) {
    await core.close();
    throw error;
  }
  log.info(`Core ready: engine ${cli.engine}, song ${core.songDir}`);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info(`${signal}: saving and stopping`);
    const limit = setTimeout(() => {
      log.error('Stopping took too long; exiting without a clean save');
      process.exit(1);
    }, SHUTDOWN_LIMIT_MS);
    limit.unref();
    void (async () => {
      try {
        await server.close();
        await core.close();
        await engine.close();
        log.info('Saved and stopped');
        process.exit(0);
      } catch (error) {
        log.error('Could not stop cleanly', error);
        process.exit(1);
      }
    })();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  log.error('The core could not start', error);
  process.exit(1);
});
