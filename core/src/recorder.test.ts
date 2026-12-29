// Recording flow end to end on the FakeEngine: journal, takes landing once as one undo step,
// edits while recording, device loss, engine crash, core restart (recover and adopt).
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addAudioClip, answerOf, holdRequest, startHarness } from '../test/core-harness.ts';
import type { Harness } from '../test/core-harness.ts';
import { makeTestEnv, waitFor } from '../test/helpers.ts';
import { buildWav, sine } from '../test/wav-builder.ts';
import { readWavInfo } from './audio/wav.ts';
import { Core } from './core.ts';
import { prerollBeats } from './recorder.ts';
import { FakeEngine } from './engine/fake-engine.ts';
import type { AudioClip, DrumClip, Song } from './model/types.ts';
import { JOURNAL_FILE, writeJournal } from './store/journal.ts';
import { writeSettings } from './store/settings.ts';
import { createSong } from './model/song-factory.ts';
import { createSongFolder, readSong, writeSong } from './store/song-store.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function armGuitar(countIn: 0 | 1 = 0): Promise<string> {
  const id = h!.core.song.tracks[0]!.id;
  await h!.run('track.arm', { trackId: id, on: true });
  await h!.run('countIn.set', { bars: countIn });
  return id;
}

const guitarClips = (song: Song = h!.core.song) => song.tracks[0]!.clips as AudioClip[];

describe('prerollBeats (where the engine starts a count-in take)', () => {
  it('is the count-in bars plus half a time-signature beat, as Tracktion pre-rolls', () => {
    expect(prerollBeats(1, [4, 4])).toBe(4.5);
    // x/8: a bar of eighths, plus half an eighth (0.25 quarter).
    expect(prerollBeats(1, [6, 8])).toBe(3.25);
    expect(prerollBeats(1, [9, 8])).toBe(4.75);
    expect(prerollBeats(2, [3, 4])).toBe(6.5);
    // 2/2: half of a half note is one quarter.
    expect(prerollBeats(1, [2, 2])).toBe(5);
    expect(prerollBeats(0, [6, 8])).toBe(0);
  });
});

describe('recording flow', () => {
  it('records a take: file, journal meanwhile, one clip, one undo step, journal gone', async () => {
    h = await startHarness();
    await armGuitar();
    const events: string[] = [];
    h!.core.on('recording', () => events.push('recording'));
    h!.core.on('recorded', () => events.push('recorded'));
    const { takeNumber } = await h.run<{ takeNumber: number }>('transport.record', { from: 8 });
    expect(takeNumber).toBe(1);
    const journal = JSON.parse(await readFile(join(h!.core.songDir, JOURNAL_FILE), 'utf8'));
    expect(journal).toMatchObject({ takeNumber: 1, start: 8, fileStart: 8, tempo: 120 });
    expect(journal.files[0]).toMatch(/^audio\/guitar-take-1-\d{8}-\d{6}\.wav$/);
    await sleep(250);
    await h!.run('transport.stop');
    const [clip] = guitarClips();
    expect(clip).toBeDefined();
    expect(clip!.start).toBe(8);
    expect(clip!.takes).toHaveLength(1);
    expect(clip!.takes[0]!.file).toBe(journal.files[0]);
    const info = await readWavInfo(join(h!.core.songDir, clip!.takes[0]!.file));
    expect(info.sampleRate).toBe(48000);
    expect(clip!.length).toBeCloseTo((info.frames / 48000) * 2, 6);
    expect(await exists(join(h!.core.songDir, JOURNAL_FILE))).toBe(false);
    expect(h!.core.undo.history().undo).toEqual([{ label: 'Record take 1' }]);
    // The engine also broadcasts `recorded`: the take must not land twice.
    await sleep(50);
    expect(guitarClips()).toHaveLength(1);
    expect(guitarClips()[0]!.takes).toHaveLength(1);
    expect(h!.core.undo.history().undo).toHaveLength(1);
    expect(events).toEqual(['recording', 'recorded']);
    // Undo removes the clip but never the WAV; redo brings it back.
    await h!.run('undo');
    expect(guitarClips()).toEqual([]);
    expect(await exists(join(h!.core.songDir, clip!.takes[0]!.file))).toBe(true);
    await h!.run('redo');
    expect(guitarClips()[0]!.id).toBe(clip!.id);
    // A second take stacks on the first: TAKE 2/2.
    await h!.run('transport.record', { from: 8 });
    await sleep(250);
    await h!.run('transport.stop');
    expect(guitarClips()).toHaveLength(1);
    expect(guitarClips()[0]!.takes).toHaveLength(2);
    expect(guitarClips()[0]!.activeTake).toBe(1);
    expect(h!.core.undo.undoLabel).toBe('Record take 2');
  });

  it('hides the count-in pre-roll: clip from `from`, offset = pre-roll seconds', async () => {
    h = await startHarness();
    await h!.run('song.setTempo', { bpm: 300 });
    await armGuitar(1);
    await h!.run('transport.record', { from: 8 });
    const journal = JSON.parse(await readFile(join(h!.core.songDir, JOURNAL_FILE), 'utf8'));
    // One bar of 4/4 + 0.5 beat of pre-roll before beat 8.
    expect(journal.fileStart).toBe(3.5);
    await sleep(1250);
    await h!.run('transport.stop');
    const [clip] = guitarClips();
    expect(clip!.start).toBe(8);
    // 4.5 beats at 300 bpm = 0.9 s of the file is pre-roll.
    expect(clip!.takes[0]!.offset).toBeCloseTo(0.9, 6);
    expect(clip!.length).toBeGreaterThan(0.5);
  });

  it('bars waited through before the first note do not cover an older recording', async () => {
    h = await startHarness();
    await h!.run('song.setTempo', { bpm: 300 });
    await armGuitar();
    await h!.run('transport.record', { from: 8 });
    await sleep(1500);
    await h!.run('transport.stop');
    const [old] = structuredClone(guitarClips());
    // Again from there, with a bar of count-in (0.9 s of the file); the first note 0.93 s later,
    // on beat 12.65.
    await h!.run('countIn.set', { bars: 1 });
    h!.engine.waits = 0.9 + 0.93;
    await h!.run('transport.record', { from: 8 });
    await sleep(2200);
    await h!.run('transport.stop');
    const clips = guitarClips();
    expect(clips.slice(0, 2).map((c) => [c.start, c.takes.length, c.activeTake])).toEqual([
      [8, 1, 0],
      [12.5, 2, 1],
    ]);
    expect(clips[0]!.length).toBeCloseTo(4.5, 9);
    // The note is where it was played.
    expect(clips[1]!.takes[1]!.offset).toBeCloseTo(0.9 + 0.9, 6);
    // One step takes it back, and the old one is whole.
    expect(await h!.run('undo')).toEqual({ label: 'Record take 2' });
    expect(guitarClips()).toEqual([old]);
  });

  it('commands during the recording apply, and the take still lands once', async () => {
    h = await startHarness();
    await armGuitar();
    await h!.run('transport.record', { from: 0 });
    await h!.run('marker.add', { beat: 2, name: 'DURING' });
    await h!.run('track.setVolume', { trackId: h!.core.song.tracks[1]!.id, db: -3 });
    await expect(h!.run('transport.record', {})).rejects.toThrow(/Already recording/);
    await expect(h!.run('song.new', { name: 'x' })).rejects.toThrow(/Stop recording/);
    await expect(h!.run('song.setTempo', { bpm: 90 })).rejects.toThrow(/Stop recording/);
    await expect(h!.run('transport.locate', { beat: 3 })).rejects.toThrow(/Stop recording/);
    await expect(h!.run('track.remove', { trackId: h!.core.song.tracks[0]!.id })).rejects.toThrow(
      /recording/,
    );
    await sleep(200);
    await h!.run('transport.stop');
    await sleep(50);
    expect(guitarClips()).toHaveLength(1);
    expect(h!.core.undo.history().undo.map((e) => e.label)).toEqual([
      'Add marker',
      'Change volume',
      'Record take 1',
    ]);
  });

  it('undo and redo answer 400 while recording and change nothing', async () => {
    h = await startHarness();
    await h.run('marker.add', { beat: 1, name: 'A' });
    await h.run('marker.add', { beat: 2, name: 'B' });
    await h.run('undo');
    await armGuitar();
    await h!.run('transport.record', { from: 0 });
    const rev = h!.core.rev;
    await expect(h!.run('undo')).rejects.toThrow(/Stop recording first/);
    await expect(h!.run('redo')).rejects.toThrow(/Stop recording first/);
    expect(h!.core.rev).toBe(rev);
    expect(h!.core.song.markers.map((m) => m.name)).toEqual(['A']);
    await sleep(100);
    await h!.run('transport.stop');
    expect(guitarClips()).toHaveLength(1);
    // Once stopped, undo works again: it takes the recording back first.
    expect(await h!.run('undo')).toEqual({ label: 'Record take 1' });
  });

  it('loop.set answers 400 while recording: the loop take keeps its loop', async () => {
    h = await startHarness();
    await h.run('loop.set', { on: true, start: 0, end: 4 });
    await armGuitar();
    await h!.run('transport.record', {});
    await expect(h!.run('loop.set', { on: false })).rejects.toThrow(/Stop recording/);
    await expect(h!.run('loop.set', { end: 8 })).rejects.toThrow(/Stop recording/);
    expect(h!.core.song.session.loop).toEqual({ on: true, start: 0, end: 4 });
    await sleep(100);
    await h!.run('transport.stop');
    await h!.run('loop.set', { on: false });
    expect(h!.core.song.session.loop.on).toBe(false);
  });

  it('does not record past the end of a song: no file with that take would open', async () => {
    h = await startHarness();
    await armGuitar();
    // The play line gets there by itself when the program plays through the night.
    h.core.transport.beat = 100001;
    await expect(h.run('transport.record', {})).rejects.toThrow(
      /^The play line is past beat 100000, where a song ends\. Move it back, then record$/,
    );
    expect(h.core.recorder.isRecording).toBe(false);
    expect(await exists(join(h.core.songDir, JOURNAL_FILE))).toBe(false);
  });

  it('records from the start of the song after a stop inside its count-in', async () => {
    h = await startHarness();
    await armGuitar(1);
    await h.run('transport.record', { from: 0 });
    await sleep(100);
    await h.run('transport.stop');
    // The play line stands where the count-in was stopped, before the song begins.
    expect(h.core.transport.beat).toBeLessThan(0);
    await h.run('transport.record', {});
    const journal = JSON.parse(await readFile(join(h.core.songDir, JOURNAL_FILE), 'utf8'));
    expect(journal).toMatchObject({ start: 0, fileStart: -4.5 });
  });

  it('a take longer than a clip may be lands all the same, and the song opens again', async () => {
    h = await startHarness();
    // Forgotten over night: 120000 beats at 120 BPM.
    const take = {
      trackId: h.core.song.tracks[0]!.id,
      file: join(h.core.songDir, 'audio/guitar-take-1-20261215-220000.wav'),
      start: 4,
      seconds: 60_000,
      channels: 1,
    };
    await h.core.queue.run(() => h!.core.recorder.land({ takes: [take], midi: [] }, 'stopped'));
    const [clip] = guitarClips();
    expect([clip!.start, clip!.length]).toEqual([4, 100_000]);
    await h.core.saveNow();
    expect(await readSong(h.core.songDir)).toEqual(h.core.song);
  });

  it('with the loop on, transport.record from another beat answers 400 and records nothing', async () => {
    h = await startHarness();
    await h.run('loop.set', { on: true, start: 8, end: 16 });
    await armGuitar();
    // Outside the loop the engine would count in for ever; inside it the passes would be cut wrong.
    await expect(h!.run('transport.record', { from: 30 })).rejects.toThrow(/loop is on/i);
    await expect(h!.run('transport.record', { from: 10 })).rejects.toThrow(/loop is on/i);
    expect(h!.core.recorder.isRecording).toBe(false);
    expect(await exists(join(h!.core.songDir, JOURNAL_FILE))).toBe(false);
    // The loop start itself, and no `from` at all, record from the loop start.
    await h!.run('transport.record', { from: 8 });
    await sleep(100);
    await h!.run('transport.stop');
    await h!.run('transport.record', {});
    await sleep(100);
    await h!.run('transport.stop');
    await h!.run('loop.set', { on: false });
    // With the loop off any beat is fine again.
    await h!.run('transport.record', { from: 30 });
    await sleep(100);
    await h!.run('transport.stop');
  });

  it('song.setTimeSig answers 400 while recording: the bars stay under the take', async () => {
    h = await startHarness();
    await armGuitar();
    await h!.run('transport.record', { from: 0 });
    const before = [...h!.core.song.timeSig];
    await expect(h!.run('song.setTimeSig', { num: 6, den: 8 })).rejects.toThrow(/Stop recording/);
    expect(h!.core.song.timeSig).toEqual(before);
    await sleep(100);
    await h!.run('transport.stop');
    await h!.run('song.setTimeSig', { num: 6, den: 8 });
    expect(h!.core.song.timeSig).toEqual([6, 8]);
  });

  it('a refused undo of a tempo change mid-take: the take lands where it was played', async () => {
    h = await startHarness();
    await h!.run('song.setTempo', { bpm: 60 });
    await h!.run('song.setTempo', { bpm: 120 });
    await armGuitar(1);
    await h!.run('transport.record', { from: 8 });
    await sleep(300);
    await expect(h!.run('undo')).rejects.toThrow(/Stop recording first/);
    expect(h!.core.song.tempo).toBe(120);
    // Long enough to reach past `from` (4.5 beats of pre-roll at 120 bpm = 2.25 s).
    await sleep(2600);
    await h!.run('transport.stop');
    const [clip] = guitarClips();
    expect(clip).toBeDefined();
    expect(clip!.start).toBe(8);
    expect(clip!.takes[0]!.offset).toBeCloseTo(2.25, 6);
    expect(await exists(join(h!.core.songDir, JOURNAL_FILE))).toBe(false);
    expect(h!.core.undo.undoLabel).toBe('Record take 1');
  });

  it('undo cannot remove a track that is recording: its take lands on it', async () => {
    h = await startHarness();
    const { trackId } = await h.run<{ trackId: string }>('track.add', {
      kind: 'audio',
      name: 'BASS',
    });
    await h!.run('track.arm', { trackId, on: true });
    await h!.run('countIn.set', { bars: 0 });
    await h!.run('transport.record', { from: 0 });
    await expect(h!.run('undo')).rejects.toThrow(/Stop recording first/);
    expect(h!.core.song.tracks.find((t) => t.id === trackId)).toBeDefined();
    await sleep(150);
    await h!.run('transport.stop');
    const bass = h!.core.song.tracks.find((t) => t.id === trackId);
    expect(bass!.clips).toHaveLength(1);
    expect(await exists(join(h!.core.songDir, JOURNAL_FILE))).toBe(false);
  });

  it('a refused record.start is a 400 with the reason, no journal, not recording', async () => {
    h = await startHarness();
    await armGuitar();
    const journal = join(h!.core.songDir, JOURNAL_FILE);
    const refused = async (reason: RegExp) => {
      await expect(h!.run('transport.record', {})).rejects.toThrow(reason);
      expect(await exists(journal)).toBe(false);
      expect(h!.core.recorder.isRecording).toBe(false);
      expect(h!.core.transport.recording).toBe(false);
    };
    // 2 beats at 120 BPM: a 1 s loop, which Tracktion will not record.
    await h!.run('song.setTempo', { bpm: 120 });
    await h!.run('loop.set', { on: true, start: 0, end: 2 });
    await refused(/Could not start recording: The loop is shorter than 2 seconds/);
    await h!.run('loop.set', { on: false });
    await h!.engine.request({ type: 'virtual.unplug' });
    await refused(/Could not start recording: the audio interface is not connected/);
    await h!.engine.request({ type: 'virtual.replug' });
    await h!.run('transport.record', {});
    expect(h!.core.recorder.isRecording).toBe(true);
    await sleep(100);
    await h!.run('transport.stop');
    expect(guitarClips()).toHaveLength(1);
  });

  it('device lost while recording lands the take (reason device-lost)', async () => {
    h = await startHarness();
    await armGuitar();
    const engineEvents: boolean[] = [];
    h!.core.on('engine', (e) => engineEvents.push(e.deviceOk));
    await h!.run('transport.record', { from: 4 });
    await sleep(150);
    await h!.engine.request({ type: 'virtual.unplug' });
    await waitFor(() => guitarClips().length === 1 && !h!.core.recorder.isRecording, {
      what: 'device-lost take',
    });
    expect(h!.core.recorder.isRecording).toBe(false);
    expect(await exists(join(h!.core.songDir, JOURNAL_FILE))).toBe(false);
    expect(engineEvents).toContain(false);
  });

  it('device lost before the answer to REC was read: the hits land and nothing records on', async () => {
    h = await startHarness();
    const drums = h.core.song.tracks[2]!.id;
    await h.run('track.arm', { trackId: drums, on: true });
    await h.run('countIn.set', { bars: 0 });
    // The engine has said hello by now: that looks for a take of a core before this one.
    await sleep(50);
    const { engine } = h;
    const real = engine.request.bind(engine);
    engine.request = (async (req, ms) => {
      const answer = await real(req, ms);
      if (req.type === 'record.start') {
        await real({ type: 'virtual.midi', events: [{ at: 0, note: 36, velocity: 100 }] });
        await real({ type: 'virtual.unplug' });
      }
      return answer;
    }) as typeof engine.request;
    await h.run('transport.record', { from: 4 });
    await waitFor(() => !h!.core.recorder.isRecording, { what: 'the end of the take' });
    const clip = h.core.song.tracks[2]!.clips[0] as DrumClip;
    expect([clip.start, clip.notes.map((n) => n.drum)]).toEqual([4, ['kick']]);
    expect(await exists(join(h.core.songDir, JOURNAL_FILE))).toBe(false);
  });

  it('records MIDI from a pad into a new whole-bar drum clip', async () => {
    h = await startHarness();
    const drums = h!.core.song.tracks[2]!.id;
    await h!.run('track.arm', { trackId: drums, on: true });
    await h!.run('countIn.set', { bars: 0 });
    await h!.run('transport.record', { from: 4 });
    await h!.engine.request({
      type: 'virtual.midi',
      events: [
        { at: 0, note: 36, velocity: 100 },
        { at: 0.25, note: 38, velocity: 90 },
      ],
    });
    await sleep(100);
    await h!.run('transport.stop');
    const clip = h!.core.song.tracks[2]!.clips[0] as DrumClip;
    expect([clip.start, clip.length]).toEqual([4, 4]);
    expect(clip.notes.map((n) => [n.beat, n.drum, n.velocity])).toEqual([
      [0, 'kick', 100],
      [0.5, 'snare', 90],
    ]);
    expect(h!.core.undo.undoLabel).toBe('Record take 1');
  });
});

describe('between the press of REC and the answer of the engine', () => {
  it.each(['export.mp3', 'export.wav', 'export.stems'])(
    '%s is refused, and the take runs with the song as it is',
    async (name) => {
      h = await startHarness();
      const guitar = await armGuitar();
      await addAudioClip(h, guitar, 0, 8, await h.wav('guitar.wav', 4));
      const { songSets } = h.engine;
      const { reached, release } = holdRequest(h.engine, 'record.start');
      const rec = h.run('transport.record', { from: 0 });
      await reached;
      const exported = await answerOf(h.run(name));
      release();
      await rec;
      expect(exported).toBe('Stop recording before exporting');
      expect(h.core.recorder.isRecording).toBe(true);
      // For stems the engine is given songs in which all tracks but one are muted.
      expect(h.engine.songSets).toBe(songSets);
    },
  );

  it('a REC that is refused leaves the engine free for an export', async () => {
    h = await startHarness();
    const guitar = await armGuitar();
    await addAudioClip(h, guitar, 0, 8, await h.wav('guitar.wav', 4));
    await h.engine.request({ type: 'virtual.unplug' });
    await expect(h.run('transport.record', { from: 0 })).rejects.toThrow(/not connected/);
    expect(await h.run('export.stems')).toHaveProperty('folder');
  });
});

/** Makes song.json impossible to replace (a stand-in for a full disk); returns the undo. */
async function breakSongFile(songDir: string): Promise<() => Promise<void>> {
  const file = join(songDir, 'song.json');
  await rename(file, `${file}.bak`);
  await mkdir(join(file, 'blocked'), { recursive: true });
  return () => rm(file, { recursive: true, force: true });
}

describe('a save that fails', () => {
  it("keeps the take's journal until song.json holds the take", async () => {
    h = await startHarness();
    await armGuitar();
    const songDir = h!.core.songDir;
    await h!.run('transport.record', { from: 0 });
    await sleep(150);
    const repair = await breakSongFile(songDir);
    await h!.run('transport.stop');
    expect(guitarClips()).toHaveLength(1);
    expect(await exists(join(songDir, JOURNAL_FILE))).toBe(true);
    // A new take would overwrite that journal, a song switch would leave the take unsaved.
    await expect(h!.run('transport.record', { from: 0 })).rejects.toThrow(/not saved/);
    await expect(h!.run('song.new', { name: 'Other' })).rejects.toThrow(/Could not save/);
    expect(h!.core.songDir).toBe(songDir);
    await repair();
    await h!.core.saveNow();
    const saved = JSON.parse(await readFile(join(songDir, 'song.json'), 'utf8')) as Song;
    expect(saved.tracks[0]!.clips).toHaveLength(1);
    expect(await exists(join(songDir, JOURNAL_FILE))).toBe(false);
    await h!.run('transport.record', { from: 0 });
    await h!.run('transport.stop');
  });

  it('makes closing the core fail, so shutdown exits non-zero', async () => {
    h = await startHarness();
    await h.run('marker.add', { beat: 1, name: 'UNSAVED' });
    const repair = await breakSongFile(h.core.songDir);
    await expect(h.core.close()).rejects.toThrow();
    await repair();
  });
});

describe('a take that recorded nothing says so', () => {
  type Recorded = { clipIds: string[]; takeNumber?: number; nothing?: string };
  const recordedEvents = (): Recorded[] => {
    const events: Recorded[] = [];
    h!.core.on('recorded', (e) => events.push(e));
    return events;
  };

  it('a take stopped in its count-in: no clip, the event says so, the file stays', async () => {
    h = await startHarness();
    // 300 bpm, one bar: 0.9 s of pre-roll; stopped after 0.3 s, as happened to a real second take.
    await h.run('song.setTempo', { bpm: 300 });
    await armGuitar(1);
    const events = recordedEvents();
    await h.run('transport.record', { from: 8 });
    await sleep(300);
    await h.run('transport.stop');
    await sleep(50);
    expect(events).toEqual([{ clipIds: [], takeNumber: 1, nothing: 'count-in' }]);
    expect(guitarClips()).toEqual([]);
    const audio = await readdir(join(h.core.songDir, 'audio'));
    expect(audio.filter((f) => f.includes('-take-1-'))).toHaveLength(1);
  });

  it('a drum take with no pad hit: the event says nothing came', async () => {
    h = await startHarness();
    await h.run('track.arm', { trackId: h.core.song.tracks[2]!.id, on: true });
    await h.run('countIn.set', { bars: 0 });
    const events = recordedEvents();
    await h.run('transport.record', { from: 4 });
    await sleep(100);
    await h.run('transport.stop');
    await sleep(50);
    expect(events).toEqual([{ clipIds: [], takeNumber: 1, nothing: 'empty' }]);
  });

  it('a take that lands: the event is { clipIds } as before', async () => {
    h = await startHarness();
    await armGuitar();
    const events = recordedEvents();
    await h.run('transport.record', { from: 0 });
    await sleep(150);
    await h.run('transport.stop');
    await sleep(50);
    expect(events).toEqual([{ clipIds: [guitarClips()[0]!.id] }]);
  });

  it('a late duplicate of a landed take (save failed, journal kept) says nothing', async () => {
    h = await startHarness();
    await armGuitar();
    const events = recordedEvents();
    await h.run('transport.record', { from: 0 });
    await sleep(150);
    const repair = await breakSongFile(h.core.songDir);
    await h.run('transport.stop');
    // The engine's own `recorded` comes after the reply and finds the kept journal.
    await sleep(100);
    await repair();
    expect(guitarClips()).toHaveLength(1);
    expect(events.filter((e) => e.nothing)).toEqual([]);
  });
});

describe('recovery', () => {
  it('engine crash mid-take: on reconnect the WAV header is repaired, the take lands', async () => {
    h = await startHarness({ recoveryWaitMs: 60_000 });
    await armGuitar();
    await h!.run('transport.record', { from: 2 });
    await sleep(200);
    await h!.engine.crash();
    expect(h!.core.recorder.isRecording).toBe(true);
    h!.engine.start();
    await waitFor(() => guitarClips().length === 1 && !h!.core.recorder.isRecording, {
      what: 'recovered take',
    });
    const [clip] = guitarClips();
    const info = await readWavInfo(join(h!.core.songDir, clip!.takes[0]!.file));
    expect(info.needsRepair).toBe(false);
    expect(info.frames).toBeGreaterThan(48000 * 0.15);
    expect(clip!.start).toBe(2);
    expect(clip!.length).toBeCloseTo((info.frames / 48000) * 2, 6);
    expect(await exists(join(h!.core.songDir, JOURNAL_FILE))).toBe(false);
    expect(h!.core.recorder.isRecording).toBe(false);
  });

  it('a crash in the first round of a loop: behind the take the old one plays on', async () => {
    h = await startHarness({ recoveryWaitMs: 60_000 });
    const id = await armGuitar();
    await addAudioClip(h, id, 0, 16, await h.wav('old.wav', 8));
    await h.run('loop.set', { on: true, start: 0, end: 16 });
    await h.run('transport.record', {});
    await sleep(1300);
    await h.engine.crash();
    h.engine.start();
    await waitFor(() => !h!.core.recorder.isRecording, { what: 'recovered take' });
    const clips = guitarClips();
    const played = clips[0]!.length;
    expect(played).toBeGreaterThan(2.4);
    expect(played).toBeLessThan(6);
    expect(clips.map((c) => [c.start, c.takes.length, c.activeTake])).toEqual([
      [0, 2, 1],
      [played, 1, 0],
    ]);
    expect(clips[1]!.start + clips[1]!.length).toBeCloseTo(16, 9);
    expect(clips[1]!.takes[0]!.file).toBe('audio/old.wav');
  });

  it.each([
    ['says 0', 0],
    ['kept a stale size (2.5 s)', 2.5 * 48000 * 4],
  ])('core start with a journal and a WAV whose header %s lands all 3 s', async (_, size) => {
    const env = await makeTestEnv('recover');
    try {
      const songDir = await createSongFolder(env.songsDir, 'Crashed');
      const song = createSong('Crashed');
      await writeSong(songDir, song);
      await writeSettings(env.configDir, { lastSong: songDir });
      const track = song.tracks[1]!;
      const file = 'audio/vocals-take-4-20261215-120000.wav';
      // 3 s of samples, but the header was never finished and half a frame trails.
      await writeFile(
        join(songDir, file),
        buildWav({
          format: 'float',
          bits: 32,
          channels: [sine(3 * 48000, 220, 0.3)],
          headerDataSize: size,
          headerRiffSize: 0,
          trailing: 2,
        }),
      );
      // Count-in of one bar: the file starts 4.5 beats before `from` = 8.
      await writeJournal(songDir, {
        version: 1,
        takeNumber: 4,
        start: 8,
        fileStart: 3.5,
        tempo: 120,
        countInBars: 1,
        startedAt: new Date().toISOString(),
        files: [file],
        tracks: [{ trackId: track.id, name: track.name, kind: 'audio', input: 'in2', file }],
      });
      const engine = new FakeEngine();
      const core = await Core.start({ configDir: env.configDir, songsDir: env.songsDir, engine });
      try {
        expect(core.songDir).toBe(songDir);
        await waitFor(() => core.song.tracks[1]!.clips.length === 1 && !core.recorder.isRecording, {
          what: 'journal recovery',
        });
        const clip = core.song.tracks[1]!.clips[0] as AudioClip;
        // 3 s = 6 beats from 3.5 → ends at 9.5; the clip starts at `from` = 8.
        expect(clip.start).toBe(8);
        expect(clip.length).toBeCloseTo(1.5, 6);
        expect(clip.takes[0]).toMatchObject({ file, offset: 2.25 });
        const info = await readWavInfo(join(songDir, file));
        expect(info).toMatchObject({
          needsRepair: false,
          frames: 3 * 48000,
          headerDataBytes: 3 * 48000 * 4,
        });
        expect(await exists(join(songDir, JOURNAL_FILE))).toBe(false);
        expect(core.undo.undoLabel).toBe('Record take 4');
      } finally {
        await core.close();
        await engine.close();
      }
    } finally {
      await env.cleanup();
    }
  });

  it('a journal left behind after the take was saved does not land it twice', async () => {
    h = await startHarness();
    await armGuitar();
    await h!.run('transport.record', { from: 0 });
    await sleep(150);
    await h!.run('transport.stop');
    const songDir = h!.core.songDir;
    const clip = guitarClips()[0]!;
    // As if the core died after saving song.json but before removing the journal.
    await writeJournal(songDir, {
      version: 1,
      takeNumber: 1,
      start: 0,
      fileStart: 0,
      tempo: 120,
      countInBars: 0,
      startedAt: new Date().toISOString(),
      files: [clip.takes[0]!.file],
      tracks: [
        {
          trackId: h!.core.song.tracks[0]!.id,
          name: 'GUITAR',
          kind: 'audio',
          input: 'in1',
          file: clip.takes[0]!.file,
        },
      ],
    });
    await h!.core.close();
    const engine = new FakeEngine();
    const core = await Core.start({
      configDir: h!.env.configDir,
      songsDir: h!.env.songsDir,
      engine,
    });
    try {
      await waitFor(async () => !(await exists(join(songDir, JOURNAL_FILE))), {
        what: 'journal gone',
      });
      expect(core.song.tracks[0]!.clips).toHaveLength(1);
      expect((core.song.tracks[0]!.clips[0] as AudioClip).takes).toHaveLength(1);
    } finally {
      await core.close();
      await engine.close();
    }
  });

  it('a restarted core adopts the recording the engine is still making', async () => {
    h = await startHarness();
    await armGuitar();
    await h!.run('transport.record', { from: 0 });
    await sleep(100);
    const songDir = h!.core.songDir;
    await h!.core.close();
    const core = await Core.start({
      configDir: h!.env.configDir,
      songsDir: h!.env.songsDir,
      engine: h!.engine,
    });
    try {
      expect(core.songDir).toBe(songDir);
      expect(core.recorder.isRecording).toBe(true);
      expect(await exists(join(songDir, JOURNAL_FILE))).toBe(true);
      await sleep(100);
      await core.execute('transport.stop', {});
      expect(core.song.tracks[0]!.clips).toHaveLength(1);
      expect(await exists(join(songDir, JOURNAL_FILE))).toBe(false);
    } finally {
      await core.close();
    }
  });
});
