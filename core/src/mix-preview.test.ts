// mix.preview: the engine plays a control's value while the hand still holds it. The song (rev,
// history, autosave, the `song` event) changes only when the control is released.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startHarness } from '../test/core-harness.ts';
import type { Harness } from '../test/core-harness.ts';

let h: Harness;
afterEach(async () => {
  await h.close();
});

const engineTrack = (i = 0) => h.engine.song!.tracks[i]!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('mix.preview', () => {
  it('plays the previewed fader; the song, its rev, history and file stay as they were', async () => {
    h = await startHarness();
    await h.core.flush();
    const guitar = h.core.song.tracks[0]!.id;
    const file = join(h.core.songDir, 'song.json');
    const before = { rev: h.core.rev, json: await readFile(file, 'utf8'), sets: h.engine.songSets };
    let songEvents = 0;
    let saves = 0;
    h.core.on('song', () => (songEvents += 1));
    h.core.on('saved', () => (saves += 1));

    const reply = await h.core.execute('mix.preview', { target: guitar, volume: -18 });

    expect(reply).toEqual({ result: {}, rev: before.rev });
    expect(engineTrack().volume).toBe(-18);
    expect(h.engine.songSets).toBe(before.sets + 1);
    expect(h.core.song.tracks[0]!.volume).toBe(0);
    expect(h.core.rev).toBe(before.rev);
    expect(h.core.undo.canUndo).toBe(false);
    expect(songEvents).toBe(0);
    await h.core.flush();
    expect(saves).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(before.json);
  });

  it('previews pan and reverb send of a track and the volume of both buses', async () => {
    h = await startHarness();
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('mix.preview', { target: guitar, pan: -0.5 });
    await h.run('mix.preview', { target: guitar, send: -9 });
    await h.run('mix.preview', { target: 'reverb', volume: -20 });
    await h.run('mix.preview', { target: 'master', volume: -3 });
    // A later preview of the same control keeps the values the earlier ones set.
    expect(engineTrack()).toMatchObject({ pan: -0.5, reverbSend: -9, volume: 0 });
    expect(h.engine.song!.reverb.volume).toBe(-20);
    expect(h.engine.song!.master.volume).toBe(-3);
    expect(h.core.song.tracks[0]).toMatchObject({ pan: 0, volume: 0 });
    expect(h.core.song.master.volume).not.toBe(-3);
  });

  it('clear gives the engine the song’s own value back', async () => {
    h = await startHarness();
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('track.setVolume', { trackId: guitar, db: -6 });
    await h.run('mix.preview', { target: guitar, volume: -30 });
    expect(engineTrack().volume).toBe(-30);
    await h.run('mix.preview', { target: guitar, clear: true });
    expect(engineTrack().volume).toBe(-6);
    // Clearing what is not previewed is not an error and sends nothing.
    const sets = h.engine.songSets;
    await h.run('mix.preview', { target: guitar, clear: true });
    expect(h.engine.songSets).toBe(sets);
  });

  it('the command of the release replaces the preview of that control', async () => {
    h = await startHarness();
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('mix.preview', { target: guitar, volume: -20 });
    await h.run('track.setVolume', { trackId: guitar, db: -12 });
    expect(engineTrack().volume).toBe(-12);
    expect(h.core.song.tracks[0]!.volume).toBe(-12);
    expect(h.core.undo.undoLabel).toBe('Change volume');
    // Undo of that value is heard at once too: no stale preview sits on top of it.
    await h.run('mix.preview', { target: guitar, volume: -40 });
    await h.run('undo');
    expect(engineTrack().volume).toBe(0);
  });

  it('an edit somewhere else leaves a running preview alone', async () => {
    h = await startHarness();
    const [guitar, vocals] = h.core.song.tracks.map((t) => t.id);
    await h.run('mix.preview', { target: guitar, volume: -20 });
    await h.run('track.rename', { trackId: vocals, name: 'LEAD VOX' });
    await h.run('track.setPan', { trackId: vocals, pan: 0.3 });
    expect(engineTrack(0).volume).toBe(-20);
    expect(engineTrack(1)).toMatchObject({ name: 'LEAD VOX', pan: 0.3 });
  });

  it('a preview nobody refreshes ends by itself; a refreshed one stays', async () => {
    h = await startHarness({ mixPreviewTtlMs: 60 });
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('mix.preview', { target: guitar, volume: -20 });
    for (let i = 0; i < 4; i++) {
      await sleep(30);
      await h.run('mix.preview', { target: guitar, volume: -20 });
    }
    expect(engineTrack().volume).toBe(-20);
    await sleep(150);
    expect(engineTrack().volume).toBe(0);
    expect(h.core.rev).toBe(1);
  });

  it('refuses what cannot be previewed', async () => {
    h = await startHarness();
    const guitar = h.core.song.tracks[0]!.id;
    const bad = (args: unknown, message: RegExp) =>
      expect(h.run('mix.preview', args)).rejects.toThrow(message);
    await bad({ target: 'nope', volume: -3 }, /No track nope/);
    await bad({ target: guitar, volume: 7 }, /between -60 and 6/);
    await bad({ target: guitar, pan: 2 }, /between -1 and 1/);
    await bad({ target: 'master', pan: 0.5 }, /only a track has/i);
    await bad({ target: 'reverb', send: -6 }, /only a track has/i);
    await bad({ target: guitar }, /nothing to preview/i);
    await bad({ target: guitar, volume: -3, loud: true }, /Unknown argument/);
    expect(engineTrack().volume).toBe(0);
  });

  it('another song starts with no preview', async () => {
    h = await startHarness();
    await h.run('mix.preview', { target: 'master', volume: -30 });
    await h.run('song.new', { name: 'Next' });
    expect(h.engine.song!.name).toBe('Next');
    expect(h.engine.song!.master.volume).toBe(h.core.song.master.volume);
    expect(h.engine.song!.master.volume).not.toBe(-30);
  });

  it('is not offered to the agent: it is a hand on a control, not an edit', async () => {
    h = await startHarness();
    const { COMMANDS } = await import('./commands/registry.ts');
    expect(COMMANDS.get('mix.preview')).toMatchObject({ undo: 'none', tool: false });
  });
});
