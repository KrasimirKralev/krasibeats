// app.info: what the window says about the program (its version, where the songs are) and what it
// can count on right now (ffmpeg, the agent). Programs are looked up at each call, so one that is
// installed while the core runs is found without a restart. agent.setModel: the model it shows.
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addAudioClip, holdRequest, startHarness } from '../test/core-harness.ts';
import type { Harness } from '../test/core-harness.ts';
import { makeTestEnv } from '../test/helpers.ts';
import type { TestEnv } from '../test/helpers.ts';
import { AgentRunner } from './agent/runner.ts';
import type { CoreOptions } from './core.ts';
import type { AppInfo } from './core-types.ts';
import { readSettings } from './store/settings.ts';

let env: TestEnv;
let h: Harness | null = null;
const envs: TestEnv[] = [];

async function newEnv(): Promise<TestEnv> {
  const made = await makeTestEnv('app-info');
  envs.push(made);
  return made;
}

/** A core with the real agent runner, which sees only the throwaway home and PATH. */
async function start(opts: Partial<CoreOptions> = {}): Promise<Harness> {
  env = await newEnv();
  h = await startHarness(
    {
      agent: (core) =>
        new AgentRunner({
          core,
          kbScript: '',
          workDir: join(env.configDir, 'agent'),
          env: { HOME: env.home, PATH: join(env.root, 'empty') },
        }),
      ...opts,
    },
    true,
    env,
  );
  return h;
}
const info = () => h!.run<AppInfo>('app.info');

async function program(path: string): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '#!/bin/sh\n');
  await chmod(path, 0o755);
  return path;
}

afterEach(async () => {
  await h?.close();
  h = null;
  for (const made of envs.splice(0)) await made.cleanup();
});

describe('app.info', () => {
  it('names the version of package.json and the songs folder', async () => {
    await start();
    const pkg = JSON.parse(
      await readFile(join(import.meta.dirname, '../../package.json'), 'utf8'),
    ) as { version: string };
    expect(await info()).toMatchObject({ version: pkg.version, songsDir: env.songsDir });
    await expect(h!.run('app.info', { x: 1 })).rejects.toThrow(/Unknown argument 'x'/);
  });

  it('says what the sound engine is busy with, from the press of a button to the end', async () => {
    await start();
    const { core, engine, run } = h!;
    const guitar = core.song.tracks[0]!.id;
    await addAudioClip(h!, guitar, 0, 2, await h!.wav('guitar.wav', 1));
    await run('track.arm', { trackId: guitar, on: true });
    const busy = async () => (await info()).busy;
    expect(await busy()).toBeNull();
    for (const [name, request, word] of [
      ['transport.record', 'record.start', 'recording'],
      ['transport.play', 'transport.play', 'playing'],
      ['export.stems', 'render', 'exporting'],
    ] as const) {
      const { reached, release } = holdRequest(engine, request);
      const running = run(name);
      await reached;
      const atTheStart = await busy();
      release();
      await running;
      expect([name, atTheStart]).toEqual([name, word]);
      if (name !== 'export.stems') {
        expect(await busy()).toBe(word);
        await run('transport.stop');
      }
      expect(await busy()).toBeNull();
    }
  });

  it('says whether ffmpeg is there now, not whether it was at the start', async () => {
    const path = join((await newEnv()).root, 'ffmpeg');
    await start({ ffmpegPath: path });
    expect((await info()).ffmpeg).toBe(false);
    await program(path);
    expect((await info()).ffmpeg).toBe(true);
  });

  it('says in one sentence what the agent lacks, and finds it once it is installed', async () => {
    await start();
    expect((await info()).agent).toEqual({
      available: false,
      model: 'sonnet',
      why: 'The agent runs on Claude Code, which is not on this computer: install it and sign in.',
    });
    await program(join(env.home, '.local', 'bin', 'claude'));
    expect((await info()).agent).toEqual({ available: true, model: 'sonnet' });
  });

  it('a claudePath that is no program: names the setting to change', async () => {
    const folder = (await newEnv()).root;
    await start({ settings: { agent: { claudePath: folder } } });
    const { available, why } = (await info()).agent;
    expect(available).toBe(false);
    expect(why).toBe(
      `The agent cannot start: agent.claudePath in settings.json names ${folder}, which is not a ` +
        'program this computer can run.',
    );
  });

  it('shows the model of the settings as one of the two the window offers', async () => {
    for (const [saved, shown] of [
      [undefined, 'sonnet'],
      ['sonnet', 'sonnet'],
      ['opus', 'opus'],
      // Written by hand into settings.json: it stays in use, shown as the one it belongs to.
      ['claude-opus-5-6', 'opus'],
      ['haiku', 'sonnet'],
    ] as const) {
      await start({ settings: { agent: saved ? { model: saved } : {} } });
      expect((await info()).agent.model).toBe(shown);
      await h!.close();
    }
    h = null;
  });

  it('a core without an agent says so', async () => {
    await start({ agent: undefined });
    expect((await info()).agent).toMatchObject({ available: false, why: expect.any(String) });
  });
});

describe('agent.setModel', () => {
  it('is kept in settings.json beside what else is there, and app.info shows it', async () => {
    await start({ settings: { style: 'night', agent: { claudeConfigDir: '/a/profile' } } });
    const rev = h!.core.rev;
    expect(await h!.run('agent.setModel', { model: 'opus' })).toEqual({});
    expect((await info()).agent.model).toBe('opus');
    expect(await readSettings(env.configDir)).toEqual({
      style: 'night',
      lastSong: h!.core.songDir,
      agent: { claudeConfigDir: '/a/profile', model: 'opus' },
    });
    // Not a change of the song: no revision, nothing to undo.
    expect(h!.core.rev).toBe(rev);
    expect(h!.core.undo.canUndo).toBe(false);
    await expect(h!.run('agent.setModel', { model: 'haiku' })).rejects.toThrow(
      /one of sonnet, opus/,
    );
  });

  it('a choice that cannot be saved is refused in plain words, and the model stays', async () => {
    await start();
    await chmod(env.configDir, 0o500);
    try {
      await expect(h!.run('agent.setModel', { model: 'opus' })).rejects.toThrow(
        'Could not save the choice, so the agent keeps its model (details are in the core log)',
      );
      expect((await info()).agent.model).toBe('sonnet');
    } finally {
      await chmod(env.configDir, 0o700);
    }
  });
});
