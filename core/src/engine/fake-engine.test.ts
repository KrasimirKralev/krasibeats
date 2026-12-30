import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gate } from '../../test/core-harness.ts';
import { makeTempDir, waitFor } from '../../test/helpers.ts';
import { readWavFrames, readWavInfo } from '../audio/wav.ts';
import { setLogSink } from '../log.ts';
import type { Song, TrackSession } from '../model/types.ts';
import { FakeEngine } from './fake-engine.ts';
import type { EngineEvent, HelloReply, RecordStopReply, StatusReply } from './protocol.ts';

type StateEvent = Extract<EngineEvent, { event: 'state' }>;
type MetersEvent = Extract<EngineEvent, { event: 'meters' }>;

const off = (input: TrackSession['input']): TrackSession => ({
  input,
  armed: false,
  monitor: false,
  mute: false,
  solo: false,
});

function song(loop = { on: false, start: 0, end: 16 }): Song {
  const track = (id: string, name: string, kind: 'audio' | 'drums') => ({
    id,
    name,
    kind,
    color: 'orange' as const,
    volume: 0,
    pan: 0,
    reverbSend: -60,
    effects: [],
    clips: [],
  });
  return {
    format: 'krasibeats-song',
    version: 1,
    id: 'song-1',
    name: 'Test',
    tempo: 120,
    timeSig: [4, 4],
    sampleRate: 48000,
    tracks: [
      {
        ...track('tr-g', 'GUITAR', 'audio'),
        clips: [
          {
            id: 'c1',
            kind: 'audio',
            name: 'Riff',
            start: 0,
            length: 8,
            gain: 0,
            fadeIn: 0,
            fadeOut: 0,
            takes: [],
            activeTake: 0,
          },
        ],
      },
      track('tr-v', 'VOCALS', 'audio'),
      track('tr-d', 'DRUMS', 'drums'),
    ],
    groups: [],
    reverb: { volume: 0, effects: [] },
    master: { volume: 0, effects: [] },
    markers: [],
    session: {
      loop,
      click: true,
      countInBars: 1,
      tracks: { 'tr-g': off('in1'), 'tr-v': off('in2'), 'tr-d': off('midi') },
      groups: {},
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('FakeEngine', () => {
  let dir: string;
  let engine: FakeEngine;
  let events: EngineEvent[];
  const states = () => events.filter((e): e is StateEvent => e.event === 'state');
  const meters = () => events.filter((e): e is MetersEvent => e.event === 'meters');

  beforeAll(async () => {
    dir = await makeTempDir('fake');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    setLogSink(() => {});
    engine = new FakeEngine({ tickMs: 10 });
    events = [];
    engine.on('event', (e) => events.push(e));
  });
  afterEach(async () => {
    await engine.close();
    setLogSink(null);
  });

  async function started(s: Song = song()): Promise<void> {
    engine.start();
    await once(engine, 'connected');
    engine.setSong(s, dir);
    await engine.songSynced();
  }

  it('says hello as the virtual driver and emits connected after start', async () => {
    await expect(engine.request({ type: 'hello' })).rejects.toThrow('not connected');
    engine.start();
    const [info] = (await once(engine, 'connected')) as [HelloReply];
    expect(info).toMatchObject({ driver: 'virtual', sampleRate: 48000, deviceOk: true });
    expect(engine.connected).toBe(true);
    expect(engine.info).toEqual(info);
    expect(await engine.request({ type: 'hello' })).toEqual(info);
    engine.setSong(song(), dir);
    expect(engine.song?.name).toBe('Test');
    expect(engine.songDir).toBe(dir);
    expect(engine.songSets).toBe(1);
  });

  it('moves its sound to another output while it plays, and says so after its answer', async () => {
    await started();
    const heard: EngineEvent[] = [];
    engine.on('event', (event) => {
      if (event.event === 'output') heard.push(event);
    });
    await engine.request({ type: 'transport.play', from: 0 });
    expect(await engine.request({ type: 'output.set', match: 'Box:' })).toEqual({ move: 1 });
    expect(heard).toEqual([]);
    await waitFor(() => heard.length === 1);
    const now = { ready: true, ok: true, port: 'Box:playback_1', move: 1, roundTrip: 0 };
    expect(heard).toEqual([{ event: 'output', ...now }]);
    expect(await engine.request({ type: 'hello' })).toMatchObject({ output: now });
    expect(states().at(-1)).toMatchObject({ playing: true });
    await engine.request({ type: 'virtual.output', match: 'Box:', on: false });
    await engine.request({ type: 'virtual.output', match: 'Box:', on: true });
    expect(heard.slice(1).map((e) => e.event === 'output' && e.ok)).toEqual([false, true]);
  });

  it('is done with a move once the delay of the new output is known', async () => {
    await started();
    const heard: EngineEvent[] = [];
    engine.on('event', (event) => {
      if (event.event === 'output') heard.push(event);
    });
    await engine.request({ type: 'virtual.output', match: 'Box:', on: true, settled: false });
    expect(await engine.request({ type: 'output.set', match: 'Box:' })).toEqual({ move: 1 });
    await waitFor(() => heard.length === 1);
    expect(heard[0]).toMatchObject({ ready: false, port: 'Box:playback_1', move: 0 });
    await engine.request({ type: 'virtual.output', match: 'Box:', on: true });
    expect(heard[1]).toMatchObject({ ready: true, port: 'Box:playback_1', move: 1 });
  });

  it('does not call a move done, nor its delay known, while the sound is still where it was', async () => {
    await started();
    const heard: EngineEvent[] = [];
    engine.on('event', (event) => {
      if (event.event === 'output') heard.push(event);
    });
    const way = gate();
    engine.moved = way.closed;
    expect(await engine.request({ type: 'output.set', match: 'Box:' })).toEqual({ move: 1 });
    await engine.request({ type: 'virtual.output', match: '', on: true });
    const was = { ready: false, ok: true, port: 'Virtual output:playback_1', move: 0 };
    expect(heard).toMatchObject([was]);
    expect(await engine.request({ type: 'hello' })).toMatchObject({ output: was });
    way.open();
    await waitFor(() => heard.length === 2);
    expect(heard[1]).toMatchObject({ ready: true, ok: true, port: 'Box:playback_1', move: 1 });
  });

  it('says nothing of a move that was asked for before it started again', async () => {
    await started();
    const heard: EngineEvent[] = [];
    engine.on('event', (event) => {
      if (event.event === 'output') heard.push(event);
    });
    const [before, after] = [gate(), gate()];
    engine.moved = before.closed;
    await engine.request({ type: 'output.set', match: 'Old:' });
    await engine.close();
    await started();
    engine.moved = after.closed;
    expect(await engine.request({ type: 'output.set', match: 'New:' })).toEqual({ move: 1 });
    before.open();
    await sleep(20);
    expect(heard).toEqual([]);
    after.open();
    await waitFor(() => heard.length > 0);
    expect(heard).toMatchObject([{ port: 'New:playback_1', move: 1 }]);
  });

  it('starts no take on an output whose delay is not known yet', async () => {
    await started();
    const file = join(dir, 'audio', 'take.wav');
    const tracks = [{ trackId: 't1', input: 'in1' as const, file }];
    const take = { type: 'record.start', from: 0, countInBars: 0, tracks } as const;
    await engine.request({ type: 'virtual.output', match: '', on: true, settled: false });
    expect(await engine.request({ type: 'hello' })).toMatchObject({ output: { ready: false } });
    await expect(engine.request(take)).rejects.toThrow(/^the output was only just connected/);
    await engine.request({ type: 'virtual.output', match: '', on: true });
    await engine.request(take);
    await engine.request({ type: 'record.stop' });
  });

  it('keeps the output that a take began on', async () => {
    await started();
    const file = join(dir, 'audio', 'take.wav');
    const tracks = [{ trackId: 't1', input: 'in1' as const, file }];
    await engine.request({ type: 'record.start', from: 0, countInBars: 0, tracks });
    await expect(engine.request({ type: 'output.set', match: 'Box:' })).rejects.toThrow(/take/);
    await engine.request({ type: 'record.stop' });
  });

  it('plays from a beat, advances by tempo and stops', async () => {
    await started();
    const t0 = performance.now();
    await engine.request({ type: 'transport.play', from: 4 });
    await sleep(150);
    const elapsed = (performance.now() - t0) / 1000;
    const last = states().at(-1)!;
    expect(last.playing).toBe(true);
    expect(last.beat).toBeGreaterThan(4);
    expect(last.beat).toBeLessThanOrEqual(4 + elapsed * 2 + 0.01);
    await engine.request({ type: 'transport.stop' });
    expect(states().at(-1)).toMatchObject({ playing: false });
    const status = await engine.request<StatusReply>({ type: 'status' });
    expect(status).toMatchObject({ playing: false, recording: false });
    expect(status.recordingTracks).toBeUndefined();
    await engine.request({ type: 'transport.locate', beat: 12 });
    expect(states().at(-1)).toMatchObject({ playing: false, beat: 12 });
  });

  it('wraps at the loop end', async () => {
    await started(song({ on: true, start: 0, end: 0.5 }));
    await engine.request({ type: 'transport.play', from: 0 });
    await sleep(400);
    const beats = states()
      .filter((s) => s.playing)
      .map((s) => s.beat);
    expect(Math.max(...beats)).toBeLessThan(0.5);
    expect(beats.some((b, i) => i > 0 && b < beats[i - 1]!)).toBe(true);
    expect(states().at(-1)!.looping).toBe(true);
  });

  it('in 6/8 pre-rolls a bar of eighths plus half an eighth, as the engine', async () => {
    await started({ ...song(), timeSig: [6, 8] });
    const file = join(dir, 'audio', 'guitar-take-68.wav');
    await engine.request({
      type: 'record.start',
      from: 8,
      countInBars: 1,
      tracks: [{ trackId: 'tr-g', input: 'in1', file }],
    });
    const status = await engine.request<StatusReply>({ type: 'status' });
    // 3 quarters of 6/8 plus 0.25 quarter (Tracktion's half beat): the file starts at 4.75.
    expect(status.recordingTracks).toEqual([{ trackId: 'tr-g', file, start: 4.75 }]);
    await engine.request({ type: 'record.stop' });
    // The recorded event follows the reply; wait for it so it cannot land in the next test.
    await waitFor(() => events.some((e) => e.event === 'recorded'));
  });

  it('records with a count-in pre-roll, replies first and emits recorded once', async () => {
    await started();
    const file = join(dir, 'audio', 'guitar-take-1.wav');
    const order: string[] = [];
    engine.on('event', (e) => {
      if (e.event === 'recorded') order.push('event');
    });
    const t0 = performance.now();
    await engine.request({
      type: 'record.start',
      from: 8,
      countInBars: 1,
      tracks: [{ trackId: 'tr-g', input: 'in1', file }],
    });
    await sleep(60);
    const first = states()[0]!;
    expect(first).toMatchObject({ playing: true, recording: true, countIn: true });
    expect(first.beat).toBeLessThan(8);
    const status = await engine.request<StatusReply>({ type: 'status' });
    expect(status.recordingTracks).toEqual([{ trackId: 'tr-g', file, start: 3.5 }]);
    await sleep(200);
    const result = await engine.request<RecordStopReply>({ type: 'record.stop' });
    order.push('reply');
    const elapsed = (performance.now() - t0) / 1000;
    expect(result.midi).toEqual([]);
    expect(result.takes).toHaveLength(1);
    const take = result.takes[0]!;
    expect(take).toMatchObject({ trackId: 'tr-g', file, start: 3.5, channels: 1 });
    expect(take.loop).toBeUndefined();
    expect(take.seconds).toBeGreaterThan(0.2);
    expect(take.seconds).toBeLessThanOrEqual(elapsed + 0.01);
    const info = await readWavInfo(file);
    expect(info).toMatchObject({
      format: 'float',
      bitsPerSample: 32,
      channels: 1,
      sampleRate: 48000,
    });
    expect(info.frames / 48000).toBeCloseTo(take.seconds, 6);
    const [samples] = await readWavFrames(file, info, 0, 480);
    for (let i = 0; i < 480; i += 37) {
      expect(samples![i]).toBeCloseTo(0.3 * Math.sin((2 * Math.PI * 220 * i) / 48000), 5);
    }
    await waitFor(() => order.length === 2);
    await sleep(30);
    expect(order).toEqual(['reply', 'event']);
    expect(events.find((e) => e.event === 'recorded')).toEqual({
      event: 'recorded',
      result,
      reason: 'stopped',
    });
    expect(states().at(-1)).toMatchObject({ playing: false, recording: false, countIn: false });
    await expect(engine.request({ type: 'record.stop' })).rejects.toThrow('Not recording');
  });

  it('reports the loop of a loop recording', async () => {
    await started(song({ on: true, start: 0, end: 8 }));
    const file = join(dir, 'audio', 'guitar-take-2.wav');
    await engine.request({
      type: 'record.start',
      from: 0,
      countInBars: 0,
      tracks: [{ trackId: 'tr-g', input: 'in1', file }],
    });
    expect(states()[0]).toMatchObject({ countIn: false, recording: true });
    await sleep(50);
    const result = await engine.request<RecordStopReply>({ type: 'record.stop' });
    expect(result.takes[0]).toMatchObject({ start: 0, loop: { start: 0, end: 8 } });
  });

  it('renders a stereo WAV of the span', async () => {
    await started();
    const file = join(dir, 'exports', 'render.wav');
    const reply = await engine.request({ type: 'render', from: 0, to: 4, file, sampleRate: 44100 });
    expect(reply).toEqual({ file, seconds: 2 });
    const info = await readWavInfo(file);
    expect(info).toMatchObject({ channels: 2, sampleRate: 44100, frames: 88200, format: 'float' });
    await expect(
      engine.request({ type: 'render', from: 4, to: 4, file, sampleRate: 44100 }),
    ).rejects.toThrow();
  });

  it('a float render is silent where no track that is heard has a clip', async () => {
    const s = song();
    Object.assign(s.tracks[0]!.clips[0]!, { start: 2, length: 4 });
    await started(s);
    const file = join(dir, 'exports', 'float.wav');
    /** The seconds of the render in which something plays. */
    const heard = async () => {
      const render = { type: 'render', from: 0, to: 8, file, sampleRate: 48000 } as const;
      await engine.request({ ...render, float: true });
      const info = await readWavInfo(file);
      const [left] = await readWavFrames(file, info, 0, info.frames);
      return [0, 1, 2, 3].filter((second) =>
        left!.slice(second * 48000, (second + 1) * 48000).some((sample) => sample !== 0),
      );
    };
    expect(await heard()).toEqual([1, 2]);
    s.session.tracks['tr-g']!.mute = true;
    engine.setSong(s, dir);
    expect(await heard()).toEqual([]);
  });

  it('meters an armed input when stopped and a clip under the play line when playing', async () => {
    const s = song();
    s.session.tracks['tr-g']!.armed = true;
    await started(s);
    await waitFor(() => meters().length > 0, { timeout: 1000 });
    const idle = meters().at(-1)!;
    expect(Math.abs(idle.inputs[0]! + 30)).toBeLessThanOrEqual(1);
    expect(idle.inputs[1]).toBe(-90);
    expect(idle.tracks['tr-g']).toEqual([-90, -90]);
    expect(idle.master).toEqual([-90, -90]);
    await engine.request({ type: 'transport.play', from: 1 });
    const seen = meters().length;
    await waitFor(() => meters().length > seen + 1);
    const playing = meters().at(-1)!;
    expect(Math.abs(playing.tracks['tr-g']![0] + 18)).toBeLessThanOrEqual(1);
    expect(Math.abs(playing.tracks['tr-g']![1] + 18)).toBeLessThanOrEqual(1);
    expect(playing.tracks['tr-v']).toEqual([-90, -90]);
    expect(Math.abs(playing.master[0] + 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(playing.reverb[0] + 30)).toBeLessThanOrEqual(1);
  });

  it('lands the take as device-lost when unplugged while recording', async () => {
    await started();
    const file = join(dir, 'audio', 'vocals-take-1.wav');
    await engine.request({
      type: 'record.start',
      from: 0,
      countInBars: 0,
      tracks: [{ trackId: 'tr-v', input: 'in2', file }],
    });
    await sleep(50);
    await engine.request({ type: 'virtual.unplug' });
    const recorded = await waitFor(() => events.find((e) => e.event === 'recorded'));
    expect(recorded).toMatchObject({
      reason: 'device-lost',
      result: { takes: [{ trackId: 'tr-v', file, start: 0 }] },
    });
    expect(events).toContainEqual({
      event: 'device',
      ok: false,
      message: 'Virtual device unplugged',
    });
    const status = await engine.request<StatusReply>({ type: 'status' });
    expect(status).toMatchObject({ recording: false, deviceOk: false });
    await engine.request({ type: 'virtual.replug' });
    expect(events.filter((e) => e.event === 'device').at(-1)).toMatchObject({ ok: true });
  });

  it('returns virtual MIDI notes at absolute beats', async () => {
    await started();
    await engine.request({
      type: 'record.start',
      from: 4,
      countInBars: 0,
      tracks: [{ trackId: 'tr-d', input: 'midi', file: join(dir, 'audio', 'drums-take-1.mid') }],
    });
    await engine.request({
      type: 'virtual.midi',
      events: [
        { at: 0.5, note: 36, velocity: 100 },
        { at: 1, note: 38, velocity: 90 },
      ],
    });
    const result = await engine.request<RecordStopReply>({ type: 'record.stop' });
    expect(result.takes).toEqual([]);
    expect(result.midi).toEqual([
      {
        trackId: 'tr-d',
        notes: [
          { beat: 5, note: 36, velocity: 100 },
          { beat: 6, note: 38, velocity: 90 },
        ],
      },
    ]);
  });

  it('gives no take for a track that left its mirror while recording (the engine)', async () => {
    await started();
    const guitar = join(dir, 'audio', 'guitar-take-7.wav');
    const vocals = join(dir, 'audio', 'vocals-take-7.wav');
    await engine.request({
      type: 'record.start',
      from: 0,
      countInBars: 0,
      tracks: [
        { trackId: 'tr-g', input: 'in1', file: guitar },
        { trackId: 'tr-v', input: 'in2', file: vocals },
      ],
    });
    await sleep(50);
    const without = song();
    without.tracks = without.tracks.filter((t) => t.id !== 'tr-v');
    engine.setSong(without, dir);
    const result = await engine.request<RecordStopReply>({ type: 'record.stop' });
    expect(result.takes.map((t) => t.trackId)).toEqual(['tr-g']);
  });

  it('crash leaves the take with a stale header size and forgets the recording', async () => {
    await started();
    const file = join(dir, 'audio', 'guitar-take-9.wav');
    await engine.request({
      type: 'record.start',
      from: 0,
      countInBars: 0,
      tracks: [{ trackId: 'tr-g', input: 'in1', file }],
    });
    await sleep(60);
    await engine.crash();
    expect(engine.connected).toBe(false);
    const info = await readWavInfo(file);
    const onDisk = (info.fileSize - info.dataOffset) / 4;
    expect(onDisk).toBeGreaterThan(0);
    expect(info.headerDataBytes / 4).toBe(Math.floor(onDisk / 2));
    engine.start();
    await once(engine, 'connected');
    expect(await engine.request<StatusReply>({ type: 'status' })).toMatchObject({
      recording: false,
      playing: false,
    });
  });

  it('close stops every timer', async () => {
    await started();
    await engine.request({ type: 'transport.play', from: 0 });
    await sleep(50);
    await engine.close();
    const seen = events.length;
    await sleep(80);
    expect(events.length).toBe(seen);
    expect(engine.connected).toBe(false);
  });
});
