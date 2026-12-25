// Reliability: proofs of song-file defects.
// A proof still marked `it.fails` fails today for the reason in its title; a proof without the
// marker has its fix in (the `.fails` went with the fix).
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTestEnv } from '../test/helpers.ts';
import type { TestEnv } from '../test/helpers.ts';
import { Core } from './core.ts';
import { FakeEngine } from './engine/fake-engine.ts';
import { setLogSink } from './log.ts';
import { createSong } from './model/song-factory.ts';
import { fileStamp } from './model/time.ts';
import { writeSettings } from './store/settings.ts';
import { createSongFolder, readSong, writeSong } from './store/song-store.ts';

/** "My Song" with a CHORUS marker, a version copy from a minute ago, and lastSong set to it. */
async function savedSong(env: TestEnv): Promise<{ songDir: string; text: string }> {
  const songDir = await createSongFolder(env.songsDir, 'My Song');
  const song = createSong('My Song');
  song.markers.push({ id: 'm1', beat: 16, name: 'CHORUS' });
  await writeSong(songDir, song);
  // The autosave's version copy from a minute ago (store/versions.ts).
  await mkdir(join(songDir, 'versions'), { recursive: true });
  const stamp = fileStamp(new Date(Date.now() - 60_000));
  await copyFile(join(songDir, 'song.json'), join(songDir, 'versions', `song-${stamp}.json`));
  await writeSettings(env.configDir, { lastSong: songDir });
  return { songDir, text: `${JSON.stringify(song, null, 2)}\n` };
}

/** Starts a core on the env, runs `check`, closes it. */
async function withCore(env: TestEnv, check: (core: Core) => Promise<void>): Promise<void> {
  const engine = new FakeEngine();
  const core = await Core.start({ configDir: env.configDir, songsDir: env.songsDir, engine });
  try {
    await check(core);
  } finally {
    await core.close();
    await engine.close();
  }
}

async function inEnv(label: string, body: (env: TestEnv) => Promise<void>): Promise<void> {
  setLogSink(() => {});
  const env = await makeTestEnv(label);
  try {
    await body(env);
  } finally {
    await env.cleanup();
    setLogSink(null);
  }
}

const damagedCopies = async (songDir: string) =>
  (await readdir(songDir)).filter((f) => /^song\.damaged-.*\.json$/.test(f));

describe('a song.json that cannot be read at start', () => {
  it('opens its newest good version, keeps the damaged file beside it and says so', async () => {
    await inEnv('rel-damaged', async (env) => {
      const { songDir, text } = await savedSong(env);
      // song.json damaged outside the core's own atomic write (disk error, power loss on a
      // mount without ordered writes, a sync tool, a hand edit): cut short.
      const damaged = text.slice(0, text.length / 2);
      await writeFile(join(songDir, 'song.json'), damaged);

      await withCore(env, async (core) => {
        expect({
          songDir: core.songDir,
          name: core.song.name,
          markers: core.song.markers.map((m) => m.name),
          lastSong: core.settings.lastSong,
        }).toEqual({
          songDir,
          name: 'My Song',
          markers: ['CHORUS'],
          lastSong: songDir,
        });
        // The damaged file is kept, byte for byte, under a name that says so.
        const copies = await damagedCopies(songDir);
        expect(copies).toHaveLength(1);
        expect(await readFile(join(songDir, copies[0]!), 'utf8')).toBe(damaged);
        // song.json holds the good version again, so the next start opens it plainly.
        expect((await readSong(songDir)).markers.map((m) => m.name)).toEqual(['CHORUS']);
        // The player is told: the window reads this in `hello`.
        expect(core.startNotice).toContain('song.json is damaged');
        expect(core.startNotice).toContain(copies[0]);
        expect(core.startNotice).toContain('versions/song-');
      });

      // The next start finds a good song.json: no new copy, nothing to tell.
      await withCore(env, async (core) => {
        expect(core.song.markers.map((m) => m.name)).toEqual(['CHORUS']);
        expect(core.startNotice).toBeNull();
        expect(await damagedCopies(songDir)).toHaveLength(1);
      });
    });
  });

  it('a song.json that parses but fails the format check is treated the same', async () => {
    await inEnv('rel-format', async (env) => {
      const { songDir } = await savedSong(env);
      await writeFile(join(songDir, 'song.json'), '{"format":"krasibeats-song","version":7}\n');
      await withCore(env, async (core) => {
        expect([core.songDir, core.song.markers.map((m) => m.name)]).toEqual([songDir, ['CHORUS']]);
        expect(await damagedCopies(songDir)).toHaveLength(1);
        expect(core.startNotice).toContain('Unsupported song version 7');
      });
    });
  });

  it('with no good version: a new song, the damaged file untouched, and the player is told', async () => {
    await inEnv('rel-noversion', async (env) => {
      const { songDir, text } = await savedSong(env);
      const damaged = text.slice(0, 40);
      await writeFile(join(songDir, 'song.json'), damaged);
      for (const f of await readdir(join(songDir, 'versions'))) {
        await writeFile(join(songDir, 'versions', f), '{ not json');
      }
      await withCore(env, async (core) => {
        expect(core.song.name).toBe('New Song');
        expect(await readFile(join(songDir, 'song.json'), 'utf8')).toBe(damaged);
        expect(core.startNotice).toContain('My Song');
        expect(core.startNotice).toContain('new song');
      });
    });
  });
});
