// song.versions and song.restoreVersion: the list the window shows, going back as one undo step,
// and that the state before going back is kept as a version first.
import { chmod, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { undoableJson } from '../model/song-factory.ts';
import type { Song, Track } from '../model/types.ts';
import { VERSIONS_KEPT } from '../store/versions.ts';

interface Version {
  id: string;
  at: string;
  tracks: number;
  clips: number;
  seconds: number;
}

let h: Harness;
const T0 = new Date(2026, 2, 14, 10, 0, 0).getTime();
let clock = T0;
let file: string;
const song = () => h.core.song;
const track = (name: string) => song().tracks.find((t) => t.name === name) as Track;
const versions = async () => (await h.run<{ versions: Version[] }>('song.versions')).versions;
const files = async () => (await readdir(join(h.core.songDir, 'versions'))).sort();
const content = (s: Song) => undoableJson(s);
const steps = () => h.core.undo.history().undo;

/** Saves now, `seconds` after the last save. */
async function saveAfter(seconds: number) {
  clock += seconds * 1000;
  await h.core.flush();
}

beforeAll(async () => {
  // Only `flush` saves here, so every version is one the test asked for.
  h = await startHarness({
    now: () => clock,
    autosave: { debounceMs: 3_600_000, maxDelayMs: 3_600_000 },
  });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  clock = T0;
  await h.run('song.new', { name: 'Versions' });
  file = await h.wav('take.wav', 8);
});

describe('song.versions', () => {
  it('lists what each saved version held, newest first, and changes nothing', async () => {
    expect(await versions()).toEqual([]);
    // 4 beats at 120 bpm: 2 s.
    await addAudioClip(h, track('GUITAR').id, 0, 4, file);
    await saveAfter(0);
    await h.run('track.remove', { trackId: track('VOCALS').id });
    await addAudioClip(h, track('GUITAR').id, 8, 8, file);
    await saveAfter(61);
    const { rev } = h.core;
    expect(await versions()).toEqual([
      {
        id: '20260314-100101',
        at: new Date(T0 + 61_000).toISOString(),
        tracks: 2,
        clips: 2,
        seconds: 8,
      },
      { id: '20260314-100000', at: new Date(T0).toISOString(), tracks: 3, clips: 1, seconds: 2 },
    ]);
    expect(h.core.rev).toBe(rev);
    await expect(h.run('song.versions', { all: true })).rejects.toThrow(/Unknown argument/);
  });

  it('leaves out a version that does not open: it could not be gone back to', async () => {
    await addAudioClip(h, track('GUITAR').id, 0, 4, file);
    await saveAfter(0);
    const dir = join(h.core.songDir, 'versions');
    await writeFile(join(dir, 'song-20260314-095900.json'), '{"format":"krasi');
    await writeFile(join(dir, 'notes.txt'), 'mine');
    expect((await versions()).map((v) => v.id)).toEqual(['20260314-100000']);
  });
});

describe('song.restoreVersion', () => {
  /** Version 1: one clip, 120 bpm. Now: another clip, 90 bpm, a marker, never saved as a version. */
  async function twoStates() {
    await addAudioClip(h, track('GUITAR').id, 0, 4, file);
    await saveAfter(0);
    const first = content(song());
    await addAudioClip(h, track('VOCALS').id, 8, 4, file);
    await h.run('song.setTempo', { bpm: 90 });
    await h.run('marker.add', { beat: 8, name: 'VERSE' });
    await saveAfter(5);
    return { first, now: content(song()) };
  }

  it('goes back in one undo step; undo and redo go there and back', async () => {
    const { first, now } = await twoStates();
    const depth = steps().length;
    expect(await h.run('song.restoreVersion', { id: '20260314-100000' })).toEqual({});
    expect(content(song())).toBe(first);
    expect(steps()).toHaveLength(depth + 1);
    expect(steps().at(-1)).toEqual({ label: 'Go back to an earlier version' });
    await h.run('undo');
    expect(content(song())).toBe(now);
    await h.run('redo');
    expect(content(song())).toBe(first);
    // It is saved like any other change.
    await saveAfter(1);
    const saved = JSON.parse(await readFile(join(h.core.songDir, 'song.json'), 'utf8')) as Song;
    expect(content(saved)).toBe(first);
  });

  it('keeps the state before as a version first, also within the minute after the last one', async () => {
    const { now } = await twoStates();
    // Five seconds after the first version none was due, so the newer state is only in song.json.
    expect(await files()).toEqual(['song-20260314-100000.json']);
    await h.run('song.restoreVersion', { id: '20260314-100000' });
    expect((await versions()).map((v) => v.id)).toEqual(['20260314-100005', '20260314-100000']);
    // And back again from the list, not only with undo.
    await h.run('song.restoreVersion', { id: '20260314-100005' });
    expect(content(song())).toBe(now);
  });

  it('within the same second as the newest version the kept state gets the next free second', async () => {
    const { now } = await twoStates();
    clock = T0;
    await h.run('song.restoreVersion', { id: '20260314-100000' });
    expect((await versions()).map((v) => v.id)).toEqual(['20260314-100001', '20260314-100000']);
    await h.run('song.restoreVersion', { id: '20260314-100001' });
    expect(content(song())).toBe(now);
  });

  it('a state that is the newest version already is not kept twice', async () => {
    await twoStates();
    await h.run('marker.add', { beat: 16, name: 'CHORUS' });
    await saveAfter(61);
    expect(await files()).toHaveLength(2);
    await h.run('song.restoreVersion', { id: '20260314-100000' });
    expect(await files()).toHaveLength(2);
  });

  it('the oldest of a full list can be gone back to, although keeping the present drops it', async () => {
    const { first } = await twoStates();
    for (let i = 0; (await files()).length < VERSIONS_KEPT; i += 1) {
      await h.run('marker.add', { beat: 20 + i, name: `M${i}` });
      await saveAfter(61);
    }
    await h.run('marker.add', { beat: 60, name: 'LAST' });
    const oldest = (await versions()).at(-1)!;
    expect(oldest.id).toBe('20260314-100000');
    await h.run('song.restoreVersion', { id: oldest.id });
    expect(content(song())).toBe(first);
    expect(await files()).toHaveLength(VERSIONS_KEPT);
  });

  it('trying one after the other, the whole list back, loses none of them', async () => {
    for (let n = 0; n < VERSIONS_KEPT; n += 1) {
      await addAudioClip(h, track('GUITAR').id, n * 8, 4, file);
      await saveAfter(61);
    }
    const list = await versions();
    expect(list.map((v) => v.clips)).toEqual(list.map((_, n) => VERSIONS_KEPT - n));
    // The versions carry the old name, the song keeps its new one: that makes no other state.
    await h.run('song.rename', { name: 'Another name' });
    for (const [n, { id, clips }] of list.entries()) {
      await h.run('song.restoreVersion', { id });
      expect(track('GUITAR').clips).toHaveLength(clips);
      // Every other one is played for more than a minute, so the next save could keep a copy.
      await saveAfter(n % 2 ? 61 : 5);
    }
    expect(await versions()).toEqual(list);
  });

  it('a save that changed only what is not undone (mute, loop) keeps no version', async () => {
    await addAudioClip(h, track('GUITAR').id, 0, 4, file);
    await saveAfter(0);
    await h.run('track.mute', { trackId: track('GUITAR').id, on: true });
    await saveAfter(61);
    expect(await files()).toEqual(['song-20260314-100000.json']);
  });

  it('the song keeps its name, its loop and what is armed; a track that returns comes back quiet', async () => {
    await addAudioClip(h, track('GUITAR').id, 0, 4, file);
    const vocals = track('VOCALS').id;
    for (const name of ['track.arm', 'track.solo', 'track.mute', 'track.monitor']) {
      await h.run(name, { trackId: vocals, on: true });
    }
    await saveAfter(0);
    await h.run('track.remove', { trackId: vocals });
    await h.run('song.rename', { name: 'A better name' });
    await h.run('track.arm', { trackId: track('GUITAR').id, on: true });
    await h.run('loop.set', { on: true, start: 4, end: 12 });
    await h.run('song.restoreVersion', { id: '20260314-100000' });
    expect(song().name).toBe('A better name');
    expect(song().session.loop).toEqual({ on: true, start: 4, end: 12 });
    expect(song().session.tracks[track('GUITAR').id]!.armed).toBe(true);
    // Its input and its mute belong to how it was; armed or solo it would surprise the next REC.
    expect(song().session.tracks[vocals]).toEqual({
      input: 'in2',
      armed: false,
      monitor: false,
      mute: true,
      solo: false,
    });
  });

  it('the present state again: no undo step and no new version', async () => {
    await addAudioClip(h, track('GUITAR').id, 0, 4, file);
    await saveAfter(0);
    const depth = steps().length;
    await h.run('song.restoreVersion', { id: '20260314-100000' });
    expect(steps()).toHaveLength(depth);
    expect(await files()).toHaveLength(1);
  });

  it('plain refusals, each of which changes nothing', async () => {
    const { now } = await twoStates();
    const before = await files();
    for (const id of ['20260314-095900', '../song', '..', 'x']) {
      await expect(h.run('song.restoreVersion', { id })).rejects.toThrow(
        'That version is not in this song any more: open the list again',
      );
    }
    await expect(h.run('song.restoreVersion', {})).rejects.toThrow(/id is required/);
    await writeFile(join(h.core.songDir, 'versions', 'song-20260314-095900.json'), '{"tracks":');
    await expect(h.run('song.restoreVersion', { id: '20260314-095900' })).rejects.toThrow(
      'That version is damaged and cannot be opened',
    );
    await rm(join(h.core.songDir, 'versions', 'song-20260314-095900.json'));
    vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    try {
      await expect(h.run('song.restoreVersion', { id: '20260314-100000' })).rejects.toThrow(
        /^Stop recording first$/,
      );
    } finally {
      vi.restoreAllMocks();
    }
    expect(content(song())).toBe(now);
    expect(await files()).toEqual(before);
  });

  it('when the present state cannot be kept, nothing changes', async () => {
    const { now } = await twoStates();
    const dir = join(h.core.songDir, 'versions');
    await chmod(dir, 0o500);
    try {
      await expect(h.run('song.restoreVersion', { id: '20260314-100000' })).rejects.toThrow(
        'Could not keep the song as it is now, so nothing was changed. Free disk space and try again',
      );
    } finally {
      await chmod(dir, 0o700);
    }
    expect(content(song())).toBe(now);
  });
});
