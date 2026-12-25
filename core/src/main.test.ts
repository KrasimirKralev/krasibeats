// The core as a real process (fake engine, throwaway HOME/XDG dirs): starts, answers kb, saves on
// SIGTERM and exits 0, and never prints its token.
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectCore, readFirstEvents } from './client/core-client.ts';
import { becomeTheCore } from './only-core.ts';
import { readCoreInfo, readToken } from './store/settings.ts';
import { makeTestEnv, waitFor } from '../test/helpers.ts';
import { KB, MAIN, runNode } from '../test/spawn.ts';

function startCore(env: NodeJS.ProcessEnv, engine: 'fake' | 'socket' = 'fake') {
  const child = spawn(process.execPath, [MAIN, '--engine', engine, '--port', '0'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  const run = { child, output: '', exited };
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (run.output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (run.output += chunk));
  return run;
}

describe('core process', () => {
  it('starts, answers kb status and kb call, then saves and exits 0 on SIGTERM', async () => {
    const env = await makeTestEnv('main');
    const first = startCore(env.env);
    const { child, exited } = first;
    let second: ReturnType<typeof startCore> | null = null;
    try {
      const info = await waitFor(() => readCoreInfo(env.configDir), {
        timeout: 15_000,
        what: 'core.json',
      });
      expect(info.pid).toBe(child.pid);
      expect((await stat(join(env.configDir, 'token'))).mode & 0o777).toBe(0o600);

      const status = await runNode(KB, ['status'], env.env);
      expect(status.code).toBe(0);
      expect(status.stdout).toContain(`running (pid ${child.pid}, http://127.0.0.1:${info.port})`);
      expect(status.stdout).toContain('Sound engine: connected (virtual)');
      expect(status.stdout).toContain('Song: New Song');
      const songDir = join(env.songsDir, 'New Song');
      expect(status.stdout).toContain(`Folder: ${songDir}`);

      const args = ['call', 'marker.add', '{"beat": 4, "name": "INTRO"}'];
      const call = await runNode(KB, args, env.env);
      expect(call.code).toBe(0);

      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      const song = JSON.parse(await readFile(join(songDir, 'song.json'), 'utf8')) as {
        markers: { name: string }[];
      };
      expect(song.markers.map((m) => m.name)).toEqual(['INTRO']);
      expect(await readCoreInfo(env.configDir)).toBeNull();
      const settings = JSON.parse(await readFile(join(env.configDir, 'settings.json'), 'utf8'));
      expect(settings).toMatchObject({ lastSong: songDir });
      expect(first.output).toMatch(/Core listening on http:\/\/127\.0\.0\.1:\d+/);
      expect(first.output).toMatch(/SIGTERM: saving and stopping/);
      const firstToken = await readToken(env.configDir);
      expect(first.output).not.toContain(firstToken);

      // The next start opens the same song (settings.lastSong) and stops cleanly on SIGINT.
      second = startCore(env.env);
      await waitFor(() => second!.output.includes('Core ready'), {
        timeout: 15_000,
        what: 'second start',
      });
      expect(second.output).toContain(`song ${songDir}`);
      // Every start has a new token: one that leaked earlier opens nothing any more.
      const secondToken = await readToken(env.configDir);
      expect(secondToken).toMatch(/^[0-9a-f]{64}$/);
      expect(secondToken).not.toBe(firstToken);
      expect((await stat(join(env.configDir, 'token'))).mode & 0o777).toBe(0o600);
      second.child.kill('SIGINT');
      expect(await second.exited).toBe(0);
    } finally {
      child.kill('SIGKILL');
      second?.child.kill('SIGKILL');
      await env.cleanup();
    }
  });

  it('with the socket engine down it still serves, says so, and stops at once', async () => {
    const env = await makeTestEnv('main-socket');
    const core = startCore(env.env, 'socket');
    try {
      await waitFor(() => readCoreInfo(env.configDir), { timeout: 15_000, what: 'core.json' });
      const status = await runNode(KB, ['status'], env.env);
      expect(status.code).toBe(0);
      expect(status.stdout).toContain('Sound engine: not connected');
      const play = await runNode(KB, ['call', 'transport.play'], env.env);
      expect(play.code).toBe(1);
      expect(play.stderr).toContain('Error: The sound engine is not running');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      // Reconnect attempts keep going quietly: one warning, not one per attempt.
      expect(core.output.match(/not reachable/g)).toHaveLength(1);
      const stopAt = Date.now();
      core.child.kill('SIGTERM');
      expect(await core.exited).toBe(0);
      expect(Date.now() - stopAt).toBeLessThan(3000);
    } finally {
      core.child.kill('SIGKILL');
      await env.cleanup();
    }
  });

  it('leaves a running core alone: a second one says so and stops', async () => {
    const env = await makeTestEnv('main-second');
    const first = startCore(env.env);
    let third: ReturnType<typeof startCore> | null = null;
    try {
      const info = await waitFor(() => readCoreInfo(env.configDir), {
        timeout: 15_000,
        what: 'core.json',
      });
      const token = await readToken(env.configDir);
      const second = await runNode(MAIN, ['--engine', 'fake', '--port', '0'], env.env);
      expect(second.code).toBe(0);
      const said = second.stdout + second.stderr;
      expect(said).toContain(`KrasiBeats runs already (pid ${first.child.pid})`);
      expect(said).toContain(`end that one first: kill ${first.child.pid}`);
      // The window and kb still reach the first one, whose token and song nobody touched.
      expect(await readCoreInfo(env.configDir)).toEqual(info);
      expect(await readToken(env.configDir)).toBe(token);
      expect(await readdir(env.songsDir)).toEqual(['New Song']);

      // One that is gone without a goodbye is no reason not to start.
      first.child.kill('SIGKILL');
      await first.exited;
      third = startCore(env.env);
      await waitFor(() => third!.output.includes('Core ready'), {
        timeout: 15_000,
        what: 'a start after a crash',
      });
      third.child.kill('SIGTERM');
      expect(await third.exited).toBe(0);
    } finally {
      first.child.kill('SIGKILL');
      third?.child.kill('SIGKILL');
      await env.cleanup();
    }
  });

  it('stops also while another one is still on its way to its song', async () => {
    const env = await makeTestEnv('main-starting');
    try {
      await mkdir(env.configDir, { recursive: true });
      expect(await becomeTheCore(env.configDir)).toBe(true);
      const core = await runNode(MAIN, ['--engine', 'fake', '--port', '0'], env.env, {
        timeoutMs: 5000,
      });
      expect(core.stdout + core.stderr).toContain(
        'KrasiBeats starts already, so this second core stops',
      );
      expect(core.code).toBe(0);
      expect(await readdir(env.songsDir)).toEqual([]);
      // Another folder has its own core.
      const other = await makeTestEnv('main-other');
      await mkdir(other.configDir, { recursive: true });
      expect(await becomeTheCore(other.configDir)).toBe(true);
      await other.cleanup();
    } finally {
      await env.cleanup();
    }
  });

  it('of several that start in the same moment one stays, and the others say so', async () => {
    const env = await makeTestEnv('main-together');
    const cores = [1, 2, 3, 4].map(() => startCore(env.env));
    try {
      const ended = () => cores.filter(({ child }) => child.exitCode !== null);
      await waitFor(() => ended().length === 3, { timeout: 15_000, what: 'three that end' });
      const stays = cores.find(({ child }) => child.exitCode === null)!;
      await waitFor(() => stays.output.includes('Core ready'), {
        timeout: 15_000,
        what: 'the one that stays',
      });
      expect((await readCoreInfo(env.configDir))!.pid).toBe(stays.child.pid);
      for (const { child, output } of ended()) {
        expect(child.exitCode).toBe(0);
        expect(output).toMatch(/KrasiBeats (runs|starts) already/);
      }
      expect(await readdir(env.songsDir)).toEqual(['New Song']);
      stays.child.kill('SIGTERM');
      expect(await stays.exited).toBe(0);
    } finally {
      for (const { child } of cores) child.kill('SIGKILL');
      await env.cleanup();
    }
  });

  it('keeps a settings file it cannot read, and tells the player', async () => {
    const env = await makeTestEnv('main-settings');
    await mkdir(env.configDir, { recursive: true });
    const text = '{ "agent": { "claudePath": "/opt/claude" }, }';
    await writeFile(join(env.configDir, 'settings.json'), text);
    const core = startCore(env.env);
    try {
      await waitFor(() => readCoreInfo(env.configDir), { timeout: 15_000, what: 'core.json' });
      const names = await readdir(env.configDir);
      const kept = names.find((name) => name.startsWith('settings.damaged-'));
      expect(await readFile(join(env.configDir, kept!), 'utf8')).toBe(text);
      const { hello } = await readFirstEvents(await connectCore(env.configDir), ['hello']);
      expect((hello as { notice?: string }).notice).toContain(`kept as ${kept}`);
      expect(core.output).toContain('Could not read settings.json');
    } finally {
      core.child.kill('SIGKILL');
      await env.cleanup();
    }
  });

  it('rejects bad options with usage and exit code 2', async () => {
    const env = await makeTestEnv('main-usage');
    try {
      const r = await runNode(MAIN, ['--engine', 'jack'], env.env);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/--engine must be socket or fake/);
      expect((await runNode(MAIN, ['--port', '99999'], env.env)).code).toBe(2);
    } finally {
      await env.cleanup();
    }
  });
});
