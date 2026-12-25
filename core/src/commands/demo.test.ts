// song.demo: the song a new player opens first. It is written and played by code, so the tests can
// ask the hearing whether the guitar plays the chords of the score. Nobody judges its sound here.
import { chmod, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { waitFor } from '../../test/helpers.ts';
import { cents, midiHz, yinPitch } from '../../test/pitch.ts';
import type { ListenResult } from '../audio/listen-types.ts';
import type { BassNote } from '../audio/parts-types.ts';
import { fileExists, readWavFrames, readWavInfo } from '../audio/wav.ts';
import { writeDemoSong } from '../demo/demo-song.ts';
import { takePath } from '../model/paths.ts';
import type { AudioClip, DrumClip } from '../model/types.ts';
import { readSong } from '../store/song-store.ts';
import { readSettings } from '../store/settings.ts';

const SECONDS = (64 * 60) / 110;

let h: Harness;

const demo = () => h.run<{ songDir: string }>('song.demo');
const track = (name: string) => h.core.song.tracks.find((t) => t.name === name)!;
const clipsOf = <T = AudioClip>(name: string) => track(name).clips as T[];
const folders = async () => (await readdir(h.env.songsDir)).sort();
const samplesOf = async (name: string) => {
  const path = takePath(h.core.songDir, clipsOf(name)[0]!.takes[0]!.file);
  const info = await readWavInfo(path);
  return (await readWavFrames(path, info, 0, info.frames))[0]!;
};

// Making it takes a second or two: the tests that only read it share one.
describe('the demo song', () => {
  let songDir: string;
  beforeAll(async () => {
    h = await startHarness();
    ({ songDir } = await demo());
  });
  afterAll(() => h.close());

  it('opens as a new song of three recordings and drums, in two marked parts', async () => {
    expect(songDir).toBe(join(h.env.songsDir, 'Demo Song'));
    expect(h.core.songDir).toBe(songDir);
    const { song } = h.core;
    expect(song).toMatchObject({ name: 'Demo Song', tempo: 110, timeSig: [4, 4] });
    expect(song.tracks.map((t) => [t.name, t.kind])).toEqual([
      ['GUITAR', 'audio'],
      ['LEAD', 'audio'],
      ['BASS', 'audio'],
      ['DRUMS', 'drums'],
    ]);
    expect(song.markers.map((m) => [m.name, m.beat])).toEqual([
      ['VERSE', 0],
      ['CHORUS', 32],
    ]);
    for (const { clips } of song.tracks) {
      expect(clips.map((c) => [c.start, c.length])).toEqual([
        [0, 32],
        [32, 32],
      ]);
    }
    // Pressing play is all it needs: no click over it, nothing armed, muted or solo.
    expect(song.session).toMatchObject({ click: false, loop: { on: false, start: 32, end: 64 } });
    for (const s of Object.values(song.session.tracks)) {
      expect(s).toMatchObject({ armed: false, monitor: false, mute: false, solo: false });
    }
    expect(h.core.undo.canUndo).toBe(false);
    expect(await readSong(songDir)).toEqual(song);
    expect((await readSettings(h.env.configDir)).lastSong).toBe(songDir);
  });

  it('has a recording as long as the song behind every clip', async () => {
    for (const name of ['GUITAR', 'LEAD', 'BASS']) {
      for (const clip of clipsOf(name)) {
        const info = await readWavInfo(takePath(h.core.songDir, clip.takes[0]!.file));
        expect(info.sampleRate).toBe(h.core.song.sampleRate);
        const end = clip.takes[0]!.offset + (clip.length * 60) / 110;
        expect(info.frames / info.sampleRate).toBeGreaterThanOrEqual(end - 0.001);
      }
      const x = await samplesOf(name);
      expect(x.length / 48000).toBeCloseTo(SECONDS, 3);
      let peak = 0;
      let jump = 0;
      for (let i = 1; i < x.length; i++) {
        peak = Math.max(peak, Math.abs(x[i]!));
        jump = Math.max(jump, Math.abs(x[i]! - x[i - 1]!));
      }
      // Below full scale, not silent, and no click where a note ends.
      expect(peak, name).toBeGreaterThan(0.2);
      expect(peak, name).toBeLessThan(0.8);
      expect(jump, name).toBeLessThan(0.35);
    }
  });

  it('has a guitar that plays the chords of its score, in time and in tune', async () => {
    const { data } = await h.run<ListenResult>('analysis.listen', {
      trackId: track('GUITAR').id,
    });
    const roots = data.bars.map((bar) => bar.root! % 12);
    const [C, D, E, G] = [0, 2, 4, 7];
    expect(roots.slice(0, 8)).toEqual([E, E, C, D, E, E, C, D]);
    expect(roots.slice(8, 16)).toEqual([C, G, D, E, C, G, D, E]);
    expect(data.grid.verdict).toBe('on-grid');
    expect(Math.abs(data.tuningCents)).toBeLessThan(10);
    // Only the last chord dies away.
    expect(data.pauses.filter((pause) => pause.start < 60)).toEqual([]);
  });

  it('has a lead that ends on the note the song is in', async () => {
    // The last bar holds E5.
    const hz = yinPitch(await samplesOf('LEAD'), 48000, Math.round((61 * 60 * 48000) / 110), 9600)!;
    expect(Math.abs(cents(hz, midiHz(76)))).toBeLessThan(8);
  });

  it('has a bass whose notes the program can read and write anew', async () => {
    const [verse, chorus] = clipsOf('BASS');
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: verse!.id });
    expect(notes[0]).toMatchObject({ beat: 0, midi: 28 });
    const after = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: chorus!.id });
    expect(after.notes[0]).toMatchObject({ beat: 0, midi: 36 });
    expect(Math.max(...[...notes, ...after.notes].map((n) => n.midi))).toBeLessThan(48);
  });

  it('has drums with a fill before the chorus and nothing after the last hit', () => {
    const [verse, chorus] = clipsOf<DrumClip>('DRUMS');
    const drumsFrom = (clip: DrumClip, from: number, to: number) =>
      new Set(clip.notes.filter((n) => n.beat >= from && n.beat < to).map((n) => n.drum));
    expect(drumsFrom(verse!, 0, 4)).toEqual(new Set(['crash', 'hatClosed', 'kick', 'snare']));
    expect([...drumsFrom(verse!, 30, 32)].sort()).toContain('tomFloor');
    expect(drumsFrom(chorus!, 0, 0.5)).toEqual(new Set(['crash', 'kick']));
    expect(chorus!.notes.at(-1)!.beat).toBe(28);
  });

  it('keeps private things out: no path and no name but its own in the files it writes', async () => {
    const texts = await Promise.all(
      (await readdir(join(songDir, 'audio')))
        .filter((f) => f.endsWith('.json'))
        .map((f) => readFile(join(songDir, 'audio', f), 'utf8')),
    );
    texts.push(await readFile(join(songDir, 'song.json'), 'utf8'));
    for (const text of texts) expect(text).not.toContain(h.env.songsDir);
  });
});

describe('song.demo', () => {
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.close();
  });

  it('is the same song each time, in a folder and with a name of its own', async () => {
    await demo();
    const first = await samplesOf('GUITAR');
    const { songDir } = await demo();
    expect(basename(songDir)).toBe('Demo Song 2');
    expect(h.core.song.name).toBe('Demo Song 2');
    expect(await folders()).toEqual(['Demo Song', 'Demo Song 2', 'New Song']);
    expect(Buffer.from((await samplesOf('GUITAR')).buffer)).toEqual(Buffer.from(first.buffer));
  });

  it('refuses during a take and leaves nothing behind', async () => {
    const before = h.core.songDir;
    vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    await expect(demo()).rejects.toThrow(/^Stop recording before opening the demo song$/);
    expect(h.core.songDir).toBe(before);
    expect(await folders()).toEqual(['New Song']);
  });

  it('is made once by a double click', async () => {
    const [first, second] = await Promise.allSettled([demo(), demo()]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({
      reason: { name: 'UserError', message: 'The demo song is being made already' },
    });
    expect(await folders()).toEqual(['Demo Song', 'New Song']);
  });

  it('lets stop through while it is made', async () => {
    await h.run('transport.play', { from: 0 });
    const order: string[] = [];
    const made = demo().then(() => order.push('demo song open'));
    await h.run('transport.stop').then(() => order.push('stopped'));
    await made;
    expect(order).toEqual(['stopped', 'demo song open']);
  });

  it('a take that begins while it is made goes on, and nothing stays of the demo song', async () => {
    const before = h.core.songDir;
    const answer = answerOf(demo());
    vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    expect(await answer).toBe('Stop recording before opening the demo song');
    expect(h.core.songDir).toBe(before);
    expect(await folders()).toEqual(['New Song']);
  });

  it('another song that was opened meanwhile stays open, and nothing stays of the demo', async () => {
    const answer = answerOf(demo());
    const { songDir } = await h.run<{ songDir: string }>('song.new', { name: 'Mine' });
    expect(await answer).toBe('Another song was opened meanwhile, so the demo song was not opened');
    expect(h.core.songDir).toBe(songDir);
    expect(await folders()).toEqual(['Mine', 'New Song']);
  });

  it('stays as it is for somebody who opened it from the list already', async () => {
    const dir = join(h.env.songsDir, 'Demo Song');
    let goOn = () => {};
    const other = h.core.queue.run(() => new Promise<void>((resolve) => (goOn = resolve)));
    const made = demo();
    // All of this has its turn before the opening of the demo song.
    const opened = h.run('song.open', { path: dir });
    const edited = h.run('song.rename', { name: 'Mine' });
    const take = h.core.queue.run(async () => {
      vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    });
    const isThere = () => fileExists(join(dir, 'song.json'));
    await waitFor(isThere, { timeout: 20_000, what: 'the demo song' }).finally(() => goOn());
    await Promise.all([other, opened, edited, take]);
    expect(await made).toEqual({ songDir: dir });
    expect(h.core.song.name).toBe('Mine');
    expect(await folders()).toEqual(['Demo Song', 'New Song']);
  });

  it('closing the program waits for it: no half a song stays', async () => {
    const answer = answerOf(demo());
    await h.core.close();
    expect(await answer).toBe('ok');
    expect((await readSong(join(h.env.songsDir, 'Demo Song'))).tracks).toHaveLength(4);
  });

  it('says so when the songs folder cannot be written to, and the open song stays', async () => {
    const before = h.core.songDir;
    await chmod(h.env.songsDir, 0o500);
    try {
      await expect(demo()).rejects.toThrow(
        /^Could not make the demo song: the songs folder cannot be written to$/,
      );
    } finally {
      await chmod(h.env.songsDir, 0o700);
    }
    expect(h.core.songDir).toBe(before);
  });

  it('leaves no half a song when the disk is full', async () => {
    const full = () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    await expect(writeDemoSong(h.env.songsDir, new Date(), full)).rejects.toThrow(
      /^Could not make the demo song: the disk is full$/,
    );
    expect(await folders()).toEqual(['New Song']);
  });
});
