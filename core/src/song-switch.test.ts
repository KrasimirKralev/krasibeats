// song.get, history and export.mp3 run beside the command queue, so whatever they read while a
// song opens must be one song: never the new song's folder with the old song in it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { answerOf, startHarness } from '../test/core-harness.ts';
import type { Harness } from '../test/core-harness.ts';
import type { Song } from './model/types.ts';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

/** Reads song.get beside `switching` until it settles: every [folder, song name] seen. */
async function readsDuring(switching: Promise<{ songDir: string }>) {
  let done = false;
  void switching.finally(() => (done = true)).catch(() => {});
  const seen: [string, string][] = [];
  while (!done) {
    const { song, songDir } = await h.run<{ song: Song; songDir: string }>('song.get');
    seen.push([songDir, song.name]);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { seen, songDir: (await switching).songDir };
}

it("song.get never shows one song in another song's folder while a song opens", async () => {
  const first = await h.run<{ songDir: string }>('song.new', { name: 'First' });
  const second = await h.run<{ songDir: string }>('song.new', { name: 'Second' });
  const homes = new Map([
    [first.songDir, 'First'],
    [second.songDir, 'Second'],
  ]);
  const mixed = (seen: [string, string][]) =>
    seen.filter(([dir, name]) => homes.get(dir) !== name).map(([dir, name]) => `${name} in ${dir}`);

  const opening = await readsDuring(h.run('song.open', { path: first.songDir }));
  expect(opening.seen.length).toBeGreaterThan(1);
  expect(mixed(opening.seen)).toEqual([]);

  const creating = await readsDuring(h.run('song.new', { name: 'Third' }));
  homes.set(creating.songDir, 'Third');
  expect(mixed(creating.seen)).toEqual([]);
});

it('an agent turn about the song before is over: its calls are refused, waiting ones too', async () => {
  const { songDir: asked } = await h.run<{ songDir: string }>('song.new', { name: 'Asked' });
  const { songDir: other } = await h.run<{ songDir: string }>('song.new', { name: 'Other' });
  await h.run('song.open', { path: asked });
  h.core.beginGroup('turn-1', 'Agent: mark the song');
  await h.run('marker.add', { beat: 8, name: 'VERSE' }, 'turn-1');
  const opening = h.run('song.open', { path: other });
  const waited = answerOf(h.run('marker.add', { beat: 16, name: 'CHORUS' }, 'turn-1'));
  await opening;
  const late = answerOf(h.run('marker.add', { beat: 24, name: 'BRIDGE' }, 'turn-1'));
  const over = 'This agent turn is over, so nothing was changed';
  expect([await waited, await late]).toEqual([over, over]);
  expect(h.core.endGroup('turn-1')).toEqual({ changed: false });
  // An agent that the studio did not start has no turn: each of its calls stands for itself.
  await h.run('marker.add', { beat: 0, name: 'INTRO' }, 'outside-agent');
  expect(h.core.song.markers.map((m) => m.name)).toEqual(['INTRO']);
});
