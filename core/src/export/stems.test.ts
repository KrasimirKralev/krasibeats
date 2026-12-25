// export.stems on the FakeEngine: which song it is given for each file, and that it always gets
// the open one back. That the stems add up to the mix is checked on the real engine
// (tests/acceptance/stems.spec.ts).
import { request } from 'node:http';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { waitFor } from '../../test/helpers.ts';
import type { EngineRequestBody } from '../engine/engine.ts';
import { cloneSong } from '../model/song-factory.ts';
import type { Song } from '../model/types.ts';
import { startServer } from '../server/http.ts';

type Render = Extract<EngineRequestBody, { type: 'render' }>;
type Stems = { folder: string; files: { trackId: string; name: string; file: string }[] };

const FIXED_NOW = new Date(2026, 11, 15, 10, 11, 12).getTime();
let h: Harness;
/** What the engine was asked to render, with the song it held at that moment. */
let renders: { req: Render; song: Song; songDir: string }[];
/** Runs before a render is answered: a test can hold it or make it fail. */
let onRender: (n: number) => Promise<void> | void;

beforeEach(async () => {
  h = await startHarness({ now: () => FIXED_NOW });
  renders = [];
  onRender = () => {};
  const { engine } = h;
  const real = engine.request.bind(engine);
  engine.request = (async (req: EngineRequestBody) => {
    if (req.type === 'render') {
      renders.push({ req, song: cloneSong(engine.song!), songDir: engine.songDir });
      await onRender(renders.length);
    }
    return real(req);
  }) as typeof engine.request;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const track = (name: string) => h.core.song.tracks.find((t) => t.name === name)!;
const stems = (args: object = {}) => h.run<Stems>('export.stems', args);
const exportsOf = () => readdir(join(h.core.songDir, 'exports'));

/** Night Drive: GUITAR and a drum part with a sound of their own; VOCALS stays empty. */
async function nightDrive(): Promise<void> {
  await h.run('song.rename', { name: 'Night Drive' });
  const guitar = track('GUITAR').id;
  await addAudioClip(h, guitar, 0, 8, await h.wav('guitar.wav', 4));
  await h.run('track.setVolume', { trackId: guitar, db: -4 });
  await h.run('track.setPan', { trackId: guitar, pan: -0.5 });
  await h.run('track.setSend', { trackId: guitar, db: -10 });
  await h.run('effect.add', { target: guitar, type: 'eq' });
  await h.run('track.mute', { trackId: guitar, on: true });
  const drums = track('DRUMS').id;
  await h.run('drums.addClip', { trackId: drums, start: 4, length: 8 });
  await h.run('track.solo', { trackId: drums, on: true });
  await h.run('bus.setVolume', { bus: 'master', db: -6 });
}

describe('export.stems', () => {
  it('one file per track with clips, all over the same span, in one folder', async () => {
    await nightDrive();
    const { folder, files } = await stems();
    expect(folder).toBe(join(h.core.songDir, 'exports', 'Night Drive-20261215-101112-stems'));
    expect(files).toEqual([
      { trackId: track('GUITAR').id, name: 'GUITAR', file: join(folder, '01 GUITAR.wav') },
      { trackId: track('DRUMS').id, name: 'DRUMS', file: join(folder, '02 DRUMS.wav') },
    ]);
    expect(await exportsOf()).toEqual([basename(folder)]);
    expect((await readdir(folder)).sort()).toEqual(['01 GUITAR.wav', '02 DRUMS.wav']);
    // From 0 to the end of the last clip and the 2 s tail, for both.
    const spans = renders.map(({ req }) => [req.from, req.to, req.sampleRate]);
    expect(spans).toEqual([
      [0, 16, 48000],
      [0, 16, 48000],
    ]);
    const again = await stems({ start: 4, end: 8 });
    expect(basename(again.folder)).toBe('Night Drive-20261215-101112-stems-2');
    expect(renders.slice(2).map(({ req }) => [req.from, req.to])).toEqual([
      [4, 8],
      [4, 8],
    ]);
  });

  it('each track plays alone with its own sound: no mute, solo, reverb bus or master', async () => {
    await nightDrive();
    await stems();
    const { song } = h.core;
    for (const [i, name] of ['GUITAR', 'DRUMS'].entries()) {
      const { song: given, songDir } = renders[i]!;
      expect(songDir).toBe(h.core.songDir);
      const alone = track(name);
      for (const t of given.tracks) {
        const session = given.session.tracks[t.id]!;
        expect([name, t.name, session.mute, session.solo]).toEqual([
          name,
          t.name,
          t.id !== alone.id,
          false,
        ]);
        expect(t.reverbSend).toBe(-60);
        const own = song.tracks.find((x) => x.id === t.id)!;
        // The rest of the track is the song's: volume, pan, effects, clips.
        expect({ ...t, reverbSend: own.reverbSend }).toEqual(own);
      }
      expect(given.reverb.volume).toBe(-60);
      expect(given.master.volume).toBe(0);
      expect(given.master.effects.filter((e) => e.on)).toEqual([]);
      expect(given.tempo).toBe(song.tempo);
    }
    expect(h.engine.song).toEqual(song);
  });

  it('an edit meanwhile waits: the stems stay the song of the click, then the engine has it', async () => {
    await nightDrive();
    onRender = async (n) => {
      if (n === 1) await h.run('track.setVolume', { trackId: track('DRUMS').id, db: -20 });
    };
    await stems();
    expect(renders[1]!.song.tracks.find((t) => t.name === 'DRUMS')!.volume).toBe(0);
    expect(renders[1]!.song.session.tracks[track('GUITAR').id]!.mute).toBe(true);
    expect(track('DRUMS').volume).toBe(-20);
    expect(h.engine.song).toEqual(h.core.song);
  });

  it('a render that fails leaves no folder, and the engine has the song back', async () => {
    await nightDrive();
    onRender = (n) => {
      if (n === 2) throw new Error('disk full');
    };
    await expect(stems()).rejects.toThrow('The sound engine could not render: disk full');
    expect(await exportsOf()).toEqual([]);
    expect(h.engine.song).toEqual(h.core.song);
    expect(h.core.exporting).toBe(false);
    onRender = () => {};
    expect((await stems()).files).toHaveLength(2);
  });

  it('a song the engine refuses ends it: no stem with the sound of the track before', async () => {
    await nightDrive();
    vi.spyOn(h.engine, 'songSynced').mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(stems()).rejects.toThrow(
      'The sound engine did not take the song, so nothing was exported',
    );
    expect(renders).toHaveLength(1);
    expect(await exportsOf()).toEqual([]);
    expect(h.engine.song).toEqual(h.core.song);
  });

  it('another song opened meanwhile is what the engine has at the end', async () => {
    await nightDrive();
    const { songDir } = h.core;
    onRender = async (n) => {
      if (n === 1) await h.run('song.new', { name: 'Other' });
    };
    const { folder } = await stems();
    expect(dirname(dirname(folder))).toBe(songDir);
    expect(renders.map((r) => r.songDir)).toEqual([songDir, songDir]);
    expect(h.core.song.name).toBe('Other');
    expect(h.engine.song).toEqual(h.core.song);
    expect(h.engine.songDir).toBe(h.core.songDir);
  });

  it('the caller may go away: the engine still gets the song back', async () => {
    await nightDrive();
    const token = 'x'.repeat(32);
    const server = await startServer({ core: h.core, token, port: 0, distDir: h.env.root });
    try {
      const body = JSON.stringify({ name: 'export.stems', args: {} });
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const call = request({
        host: '127.0.0.1',
        port: server.port,
        path: '/api/cmd',
        method: 'POST',
        headers,
      });
      call.on('error', () => {});
      onRender = async (n) => {
        if (n > 1) return;
        call.destroy();
        await new Promise((r) => setTimeout(r, 50));
      };
      call.end(body);
      await waitFor(() => renders.length === 2 && !h.core.exporting, { what: 'both stems' });
      expect(h.engine.song).toEqual(h.core.song);
      expect(await exportsOf()).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('refuses an empty song, a running take, another export and a missing engine', async () => {
    await expect(stems()).rejects.toThrow('Nothing to export yet: the song has no clips');
    await expect(stems({ start: 0, end: 4 })).rejects.toThrow('Nothing to export yet');
    await nightDrive();
    const spy = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    await expect(stems()).rejects.toThrow('Stop recording before exporting');
    spy.mockRestore();
    onRender = async (n) => {
      if (n > 1) return;
      for (const name of ['export.stems', 'export.wav', 'transport.play', 'transport.record']) {
        await expect(h.run(name)).rejects.toThrow('Wait for the export to finish');
      }
    };
    await stems();
    await h.engine.close();
    await expect(stems()).rejects.toThrow('The sound engine is not running');
    expect(await exportsOf()).toHaveLength(1);
  });

  it('names files after their tracks, whatever a track is called', async () => {
    const file = await h.wav('a.wav', 1);
    await addAudioClip(h, track('GUITAR').id, 0, 2, file);
    await addAudioClip(h, track('VOCALS').id, 0, 2, file);
    await h.run('track.rename', { trackId: track('GUITAR').id, name: 'AC/DC: riff?' });
    await h.run('track.rename', { trackId: track('VOCALS').id, name: '..' });
    const { files } = await stems();
    expect(files.map((f) => [f.name, basename(f.file)])).toEqual([
      ['AC/DC: riff?', '01 AC DC riff.wav'],
      ['..', '02 TRACK.wav'],
    ]);
  });

  it('a long name in letters of three bytes leaves room for the time and the number', async () => {
    const name = '曲'.repeat(100);
    const trackId = track('GUITAR').id;
    await h.run('song.rename', { name });
    await h.run('track.rename', { trackId, name });
    await addAudioClip(h, trackId, 0, 2, await h.wav('a.wav', 1));
    await stems();
    const { folder, files } = await stems();
    const cut = '曲'.repeat(66);
    expect(basename(folder)).toBe(`${cut}-20261215-101112-stems-2`);
    expect(files.map((f) => basename(f.file))).toEqual([`01 ${cut}.wav`]);
  });
});
