import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { corePaths, findExecutable, findYtdlp, songsDirFor } from './locations.ts';
import { makeTestEnv } from '../test/helpers.ts';
import type { TestEnv } from '../test/helpers.ts';

let env: TestEnv | null = null;

afterEach(async () => {
  await env?.cleanup();
  env = null;
});

describe('locations', () => {
  it('follows XDG and ignores relative XDG values', () => {
    expect(corePaths({ HOME: '/h', XDG_CONFIG_HOME: '/c', XDG_RUNTIME_DIR: '/r' })).toEqual({
      xdgConfigHome: '/c',
      configDir: '/c/krasibeats',
      runtimeDir: '/r',
    });
    const fallback = corePaths({ HOME: '/h', XDG_CONFIG_HOME: 'rel', XDG_RUNTIME_DIR: 'rel' });
    expect(fallback.configDir).toBe('/h/.config/krasibeats');
    expect(fallback.runtimeDir).toMatch(/^\/run\/user\/\d+$/);
  });

  it('picks the songs dir from KB_SONGS_DIR, then settings, then ~/Music/KrasiBeats', () => {
    expect(songsDirFor({ songsDir: '/s' }, { HOME: '/h', KB_SONGS_DIR: '/e' })).toBe('/e');
    expect(songsDirFor({ songsDir: '~/Songs' }, { HOME: '/h' })).toBe('/h/Songs');
    expect(songsDirFor({ songsDir: 'relative' }, { HOME: '/h' })).toBe('/h/Music/KrasiBeats');
    expect(songsDirFor({}, { HOME: '/h' })).toBe('/h/Music/KrasiBeats');
  });

  it('finds programs on PATH, then in ~/.local/bin', async () => {
    env = await makeTestEnv('locations');
    const local = join(env.home, '.local', 'bin');
    const onPath = join(env.root, 'path-bin');
    await mkdir(local, { recursive: true });
    await mkdir(onPath, { recursive: true });
    for (const file of [join(local, 'tool'), join(local, 'only-local'), join(onPath, 'tool')]) {
      await writeFile(file, '#!/bin/sh\n');
      await chmod(file, 0o755);
    }
    await writeFile(join(onPath, 'not-executable'), '');
    const lookupEnv = { HOME: env.home, PATH: `relative:${onPath}` };
    expect(await findExecutable('tool', lookupEnv)).toBe(join(onPath, 'tool'));
    expect(await findExecutable('only-local', lookupEnv)).toBe(join(local, 'only-local'));
    expect(await findExecutable('not-executable', lookupEnv)).toBeUndefined();
    expect(await findExecutable('missing', lookupEnv)).toBeUndefined();
  });

  it("takes the yt-dlp of pipx before the system's, which is often too old for YouTube", async () => {
    env = await makeTestEnv('locations');
    const local = join(env.home, '.local', 'bin');
    const system = join(env.root, 'usr-bin');
    const program = async (dir: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'yt-dlp'), '#!/bin/sh\n');
      await chmod(join(dir, 'yt-dlp'), 0o755);
    };
    const lookupEnv = { HOME: env.home, PATH: system };
    expect(await findYtdlp(lookupEnv)).toBeUndefined();
    await program(system);
    expect(await findYtdlp(lookupEnv)).toBe(join(system, 'yt-dlp'));
    await program(local);
    expect(await findYtdlp(lookupEnv)).toBe(join(local, 'yt-dlp'));
    expect(await findYtdlp({ HOME: env.home })).toBe(join(local, 'yt-dlp'));
  });
});
