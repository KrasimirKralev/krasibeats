import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeTestEnv } from '../../test/helpers.ts';
import type { TestEnv } from '../../test/helpers.ts';
import {
  ensureToken,
  newToken,
  openSettings,
  readCoreInfo,
  readToken,
  readSettings,
  removeCoreInfo,
  writeCoreInfo,
  writeSettings,
} from './settings.ts';

let env: TestEnv;
beforeAll(async () => {
  env = await makeTestEnv('settings');
});
afterAll(async () => {
  await env.cleanup();
});

describe('settings, token and core.json', () => {
  it('creates a 64-hex token with mode 0600 and keeps it', async () => {
    const token = await ensureToken(env.configDir);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(join(env.configDir, 'token'))).mode & 0o777).toBe(0o600);
    expect((await stat(env.configDir)).mode & 0o777).toBe(0o700);
    expect(await ensureToken(env.configDir)).toBe(token);
  });

  it('makes a new 0600 token on every core start, whatever the old file was', async () => {
    const old = await ensureToken(env.configDir);
    await chmod(join(env.configDir, 'token'), 0o644);
    const fresh = await newToken(env.configDir);
    expect(fresh).toMatch(/^[0-9a-f]{64}$/);
    expect(fresh).not.toBe(old);
    expect(await readToken(env.configDir)).toBe(fresh);
    expect((await stat(join(env.configDir, 'token'))).mode & 0o777).toBe(0o600);
    expect(await newToken(env.configDir)).not.toBe(fresh);
  });

  it('reads defaults, writes and reads settings', async () => {
    expect(await readSettings(join(env.root, 'missing'))).toEqual({});
    await writeSettings(env.configDir, { lastSong: '/x', agent: { model: 'sonnet' } });
    expect(await readSettings(env.configDir)).toEqual({
      lastSong: '/x',
      agent: { model: 'sonnet' },
    });
  });

  it('writes core.json and removes it only for its own pid', async () => {
    await writeCoreInfo(env.configDir, { port: 47800, pid: 42 });
    expect(await readCoreInfo(env.configDir)).toEqual({ port: 47800, pid: 42 });
    await removeCoreInfo(env.configDir, 7);
    expect(await readCoreInfo(env.configDir)).not.toBeNull();
    await removeCoreInfo(env.configDir, 42);
    expect(await readCoreInfo(env.configDir)).toBeNull();
  });
});

describe('a settings file that was changed by hand', () => {
  const NOW = Date.parse('2026-01-02T03:04:05');
  let dir: string;
  let n = 0;

  beforeEach(async () => {
    dir = join(env.root, `edited-${++n}`);
    await writeSettings(dir, { songsDir: '/songs' });
  });

  const write = (text: string) => writeFile(join(dir, 'settings.json'), text);

  it('and still reads opens as it is', async () => {
    await write('{ "songsDir": "/other" }');
    expect(await openSettings(dir, NOW)).toEqual({ settings: { songsDir: '/other' } });
    expect(await readdir(dir)).toEqual(['settings.json']);
  });

  it('and no longer reads is kept under another name, and the player hears why', async () => {
    const text = '{\n  "songsDir": "/songs",\n}\n';
    await write(text);
    const { settings, notice } = await openSettings(dir, NOW);
    expect(settings).toEqual({});
    expect(await readdir(dir)).toEqual(['settings.damaged-20260102-030405.json']);
    expect(await readFile(join(dir, 'settings.damaged-20260102-030405.json'), 'utf8')).toBe(text);
    expect(notice).toMatch(/^Could not read settings\.json: .*line 3 column 1/);
    expect(notice).toContain('kept as settings.damaged-20260102-030405.json');
  });

  it('twice in one second leaves two files', async () => {
    await write('{');
    await openSettings(dir, NOW);
    await write('{{');
    await openSettings(dir, NOW);
    const kept = (await readdir(dir)).sort();
    expect(kept).toEqual([
      'settings.damaged-20260102-030405-2.json',
      'settings.damaged-20260102-030405.json',
    ]);
    expect(await readFile(join(dir, kept[0]!), 'utf8')).toBe('{{');
  });

  it('and holds something else than settings is kept too', async () => {
    await write('["/songs"]');
    const { settings, notice } = await openSettings(dir, NOW);
    expect(settings).toEqual({});
    expect(notice).toContain('it is not a list of settings between { and }');
  });

  it.each([
    ['{ "songsDir": 5 }', '"songsDir" is not a text in quotes'],
    ['{ "lastSong": null }', '"lastSong" is not a text in quotes'],
    ['{ "audio": "Scarlett" }', '"audio" is not a list of settings between { and }'],
    ['{ "audio": { "output": { "id": 7 } } }', '"audio.output.id" is not a text in quotes'],
    ['{ "audio": { "bufferSize": "256" } }', '"audio.bufferSize" is not a number'],
    ['{ "agent": { "claudePath": true } }', '"agent.claudePath" is not a text in quotes'],
  ])('and holds %s is kept too: no start may fail on it later', async (text, problem) => {
    await write(text);
    const { settings, notice } = await openSettings(dir, NOW);
    expect(settings).toEqual({});
    expect(notice).toContain(`Could not read settings.json: ${problem}. `);
  });

  it('and holds settings this version does not know opens as it is', async () => {
    const settings = { songsDir: '/songs', colours: { dark: true }, agent: { mood: 5 } };
    await write(JSON.stringify(settings));
    expect(await openSettings(dir, NOW)).toEqual({ settings });
  });

  it('and is empty has nothing to keep', async () => {
    await write('\n');
    expect(await openSettings(dir, NOW)).toEqual({ settings: {} });
  });
});
