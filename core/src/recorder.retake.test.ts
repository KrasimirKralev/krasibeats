// "Again" (transport.retake) on the FakeEngine: the try that was no good goes, as a step of its
// own, and the same place is recorded anew. What the player did since a take is never taken back.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { answerOf, startHarness } from '../test/core-harness.ts';
import type { Harness } from '../test/core-harness.ts';
import { EngineRefused } from './engine/engine.ts';
import type { AudioClip } from './model/types.ts';
import { JOURNAL_FILE } from './store/journal.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** A song at 300 BPM (a beat is 0.2 s) with the guitar armed. */
async function start(countIn: 0 | 1 = 0): Promise<Harness> {
  h = await startHarness();
  await h.run('song.setTempo', { bpm: 300 });
  await h.run('track.arm', { trackId: h.core.song.tracks[0]!.id, on: true });
  await h.run('countIn.set', { bars: countIn });
  return h;
}

/** Records from a beat for a while and stops, as F9 twice. */
async function take(from: number, ms = 200): Promise<void> {
  await h!.run('transport.record', { from });
  await sleep(ms);
  await h!.run('transport.stop');
}

/** The engine fails this kind of request until the function that comes back is called. */
function failing(type: string, error: Error): () => void {
  const engine = h!.engine;
  const real = engine.request.bind(engine);
  engine.request = (async (req, ms) => {
    if (req.type === type) throw error;
    return real(req, ms);
  }) as typeof engine.request;
  return () => {
    engine.request = real;
  };
}

type Again = { takeNumber: number; from: number; thrownAway?: number };
const again = () => h!.run<Again>('transport.retake');
const labels = () => h!.core.undo.history().undo.map((e) => e.label);
/** The guitar's clips as [start, numbers of their takes, the playing one]. */
const clips = (track = 0) =>
  (h!.core.song.tracks[track]!.clips as AudioClip[]).map((c) => {
    const n = (file: string) => Number(/-take-(\d+)-/.exec(file)![1]);
    return [c.start, c.takes.map((t) => n(t.file)), n(c.takes[c.activeTake]!.file)];
  });

describe('transport.retake while a take runs', () => {
  it('throws the try away and records again from the same beat', async () => {
    await start();
    await h!.run('marker.add', { beat: 1, name: 'A' });
    await h!.run('transport.record', { from: 8 });
    await sleep(200);
    expect(await again()).toEqual({ takeNumber: 2, from: 8, thrownAway: 1 });
    expect(h!.core.recorder.isRecording).toBe(true);
    expect(clips()).toEqual([]);
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [2], 2]]);
    expect(labels()).toEqual([
      'Change tempo',
      'Add marker',
      'Record take 1',
      'Throw take 1 away',
      'Record take 2',
    ]);
  });

  it('the engine names the first take once more after its answer: the second runs on', async () => {
    await start();
    await h!.run('transport.record', { from: 8 });
    await sleep(100);
    await again();
    await sleep(100);
    expect(h!.core.recorder.current?.takeNumber).toBe(2);
    expect((await stat(join(h!.core.songDir, JOURNAL_FILE))).isFile()).toBe(true);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [2], 2]]);
  });

  it('undo brings the try back that was thrown away; its file never went', async () => {
    await start();
    await h!.run('transport.record', { from: 8 });
    await sleep(200);
    await again();
    await sleep(200);
    await h!.run('transport.stop');
    expect(await h!.run('undo')).toEqual({ label: 'Record take 2' });
    expect(clips()).toEqual([]);
    expect(await h!.run('undo')).toEqual({ label: 'Throw take 1 away' });
    expect(clips()).toEqual([[8, [1], 1]]);
    const { file } = (h!.core.song.tracks[0]!.clips[0] as AudioClip).takes[0]!;
    expect((await stat(join(h!.core.songDir, file))).size).toBeGreaterThan(1000);
  });

  it('what the take was played over is there again', async () => {
    await start();
    await take(0, 900);
    await h!.run('transport.record', { from: 2 });
    await sleep(200);
    await again();
    expect(clips()).toEqual([[0, [1], 1]]);
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[0, [1], 1], [2, [1, 3], 3], expect.arrayContaining([[1], 1])]);
  });

  it('in the count-in there is nothing to throw away, and nothing of the player goes', async () => {
    await start(1);
    await h!.run('marker.add', { beat: 1, name: 'A' });
    const told: unknown[] = [];
    h!.core.on('recorded', (e) => told.push(e));
    await h!.run('transport.record', { from: 8 });
    await sleep(100);
    expect(await again()).toEqual({ takeNumber: 2, from: 8 });
    expect(labels()).toEqual(['Change tempo', 'Add marker']);
    expect(h!.core.song.markers).toHaveLength(1);
    // The player asked for it: no notice that a take recorded nothing.
    expect(told).toEqual([{ clipIds: [] }]);
    await h!.run('transport.stop');
  });

  it('tells the window that the first take is over before the next begins', async () => {
    await start();
    await h!.run('transport.record', { from: 8 });
    await sleep(200);
    const states: string[] = [];
    h!.core.on('transport', (t) => states.push(t.recording ? 'recording' : 'stopped'));
    h!.core.on('recording', (e) => states.push(`take ${e.takeNumber}`));
    await again();
    await sleep(80);
    await h!.run('transport.stop');
    const next = states.indexOf('take 2');
    expect(states.slice(0, next)).toContain('stopped');
    expect(states.slice(next)).toContain('recording');
  });

  it('while the loop is on it starts at the loop start again', async () => {
    await start();
    await h!.run('loop.set', { on: true, start: 4, end: 16 });
    await h!.run('transport.record');
    await sleep(200);
    expect(await again()).toEqual({ takeNumber: 2, from: 4, thrownAway: 1 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[4, [2], 2]]);
  });

  it('when the engine does not answer the stop, the take stays and none begins', async () => {
    await start();
    await h!.run('transport.record', { from: 8 });
    await sleep(100);
    const mend = failing('record.stop', new Error('no answer'));
    expect(await answerOf(again())).toMatch(/did not stop/);
    expect(h!.core.recorder.current?.takeNumber).toBe(1);
    mend();
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [1], 1]]);
  });
});

describe('transport.retake after a take', () => {
  it('throws away the take that was just recorded and starts where it began', async () => {
    await start();
    await take(8);
    expect(await again()).toEqual({ takeNumber: 2, from: 8, thrownAway: 1 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [2], 2]]);
  });

  it('a take the player went on from stays, with the new one in the same clip', async () => {
    await start();
    await take(8);
    await h!.run('marker.add', { beat: 1, name: 'A' });
    expect(await again()).toEqual({ takeNumber: 2, from: 8 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [1, 2], 2]]);
    expect(h!.core.song.markers).toHaveLength(1);
  });

  it('records the place again when the take was deleted or undone by hand', async () => {
    await start();
    await take(8);
    await h!.run('clip.delete', { clipIds: [h!.core.song.tracks[0]!.clips[0]!.id] });
    expect(await again()).toEqual({ takeNumber: 2, from: 8 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [2], 2]]);
    await h!.run('undo');
    expect(await again()).toEqual({ takeNumber: 3, from: 8 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [3], 3]]);
  });

  it('a take that was undone and brought back is still the one that goes', async () => {
    await start();
    await take(8);
    await h!.run('undo');
    await h!.run('redo');
    expect(await again()).toEqual({ takeNumber: 2, from: 8, thrownAway: 1 });
    await h!.run('transport.stop');
  });

  it('after a try with no hit on the pads, what was played before it stays', async () => {
    // Pads leave no file, so the next take of them has the same number.
    h = await startHarness();
    const drums = h.core.song.tracks[2]!;
    await h.run('track.arm', { trackId: drums.id, on: true });
    await h.run('countIn.set', { bars: 0 });
    const hits = () => h!.core.song.tracks[2]!.clips.length;
    await h.run('transport.record', { from: 0 });
    await h.engine.request({
      type: 'virtual.midi',
      events: [{ at: 0, note: 36, velocity: 100 }],
    });
    await h.run('transport.stop');
    await take(0, 50);
    expect([hits(), labels()]).toEqual([1, ['Record take 1']]);
    expect(await again()).toEqual({ takeNumber: 1, from: 0 });
    expect([hits(), labels()]).toEqual([1, ['Record take 1']]);
    await h.run('transport.stop');
  });

  it('with another track armed by now the take stays: that is the next instrument', async () => {
    await start();
    await take(8);
    const [guitar, vocals] = h!.core.song.tracks;
    await h!.run('track.arm', { trackId: guitar!.id, on: false });
    await h!.run('track.arm', { trackId: vocals!.id, on: true });
    expect(await again()).toEqual({ takeNumber: 2, from: 8 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([[8, [1], 1]]);
    expect(clips(1)).toEqual([[8, [2], 2]]);
  });

  it('with a loop somewhere else by now the take stays', async () => {
    await start();
    await take(8);
    await h!.run('loop.set', { on: true, start: 16, end: 28 });
    expect(await again()).toEqual({ takeNumber: 2, from: 16 });
    await sleep(200);
    await h!.run('transport.stop');
    expect(clips()).toEqual([
      [8, [1], 1],
      [16, [2], 2],
    ]);
  });

  it('keeps the take when nothing can be recorded', async () => {
    await start();
    await take(8);
    const trackId = h!.core.song.tracks[0]!.id;
    await h!.run('track.arm', { trackId, on: false });
    expect(await answerOf(again())).toBe('Arm a track first');
    expect(clips()).toEqual([[8, [1], 1]]);
    // Armed, but the engine will not record: the take was away for a moment and is back.
    await h!.run('track.arm', { trackId, on: true });
    const mend = failing('record.start', new EngineRefused('the input is gone'));
    expect(await answerOf(again())).toBe('Could not start recording: the input is gone');
    mend();
    expect(clips()).toEqual([[8, [1], 1]]);
    expect(h!.core.recorder.isRecording).toBe(false);
  });

  it('has nothing to go by before the first take, and in another song', async () => {
    await start();
    expect(await answerOf(again())).toBe('Nothing to try again yet: record a take first');
    await take(8);
    await h!.run('song.new', { name: 'Other' });
    await h!.run('track.arm', { trackId: h!.core.song.tracks[0]!.id, on: true });
    expect(await answerOf(again())).toBe('Nothing to try again yet: record a take first');
  });
});
