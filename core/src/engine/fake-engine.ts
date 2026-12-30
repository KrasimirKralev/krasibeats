// Stand-in for the C++ engine (`--engine fake` and tests): same interface as the socket client,
// a clock-driven transport, synthetic meters, sine takes and renders written as real WAV files.
import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { floatWavHeader, FloatWavWriter } from '../audio/wav.ts';
import { log } from '../log.ts';
import type { Song } from '../model/types.ts';
import { EngineRefused } from './engine.ts';
import type { Engine, EngineEvents, EngineRequestBody } from './engine.ts';
import type {
  EngineEvent,
  HelloReply,
  OutputState,
  RecordedMidi,
  RecordedTake,
  RecordStopReply,
  StatusReply,
} from './protocol.ts';

export interface FakeEngineOptions {
  /** Transport and meter tick (default 33 ms ≈ 30 Hz). */
  tickMs?: number;
}

type RecordStart = Extract<EngineRequestBody, { type: 'record.start' }>;

interface Recording {
  from: number;
  /** Song beat of the files' sample 0: earlier than `from` by the count-in pre-roll. */
  fileStart: number;
  startedAt: number;
  tracks: RecordStart['tracks'];
  loop?: { start: number; end: number };
  midi: { at: number; note: number; velocity: number }[];
  tempo: number;
  sampleRate: number;
}

const SINE_HZ = 220;
const SINE_AMP = 0.3;
const BLOCK_FRAMES = 48_000;
const SILENT = -90;
const IDLE_METERS_MS = 100;

function sineBlock(first: number, frames: number, sampleRate: number): Float32Array {
  const out = new Float32Array(frames);
  const step = (2 * Math.PI * SINE_HZ) / sampleRate;
  for (let i = 0; i < frames; i++) out[i] = SINE_AMP * Math.sin(step * (first + i));
  return out;
}

/** Writes in blocks so a long fake take or render never sits in memory whole. */
async function writeSineWav(
  path: string,
  channels: number,
  frames: number,
  sampleRate: number,
  { plays = () => true }: { plays?: ((frame: number) => boolean) | undefined } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const writer = await FloatWavWriter.create(path, channels, sampleRate);
  try {
    for (let first = 0; first < frames; first += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, frames - first);
      const block = sineBlock(first, count, sampleRate);
      for (let i = 0; i < count; i++) if (!plays(first + i)) block[i] = 0;
      await writer.write(
        Array.from({ length: channels }, () => block),
        count,
      );
    }
  } finally {
    await writer.close();
  }
}

const jitter = () => Math.random() * 2 - 1;

export class FakeEngine extends EventEmitter<EngineEvents> implements Engine {
  /** The last mirrored song and folder, for tests. */
  song: Song | null = null;
  songDir = '';
  songSets = 0;
  /** Test hook: what `hello` says instead, for example an interface on the JACK driver. */
  helloAs: Partial<HelloReply> = {};
  /** Test hook: seconds at the start of the next takes in which nobody plays. */
  waits = 0;
  /** The output that was asked for last, as `output.set` names it. */
  outputMatch = '';
  /** Test hook: the desktop's default output, which an empty match takes. */
  defaultOutput = 'Virtual output:';
  /**
   * Test hook: when the sound has moved. Usually right after the answer; null: before the answer
   * is out, as when both arrive in one piece.
   */
  moved: Promise<void> | null = Promise.resolve();
  private readonly tickMs: number;
  private isConnected = false;
  private hello: HelloReply | null = null;
  private timer: NodeJS.Timeout | null = null;
  private playing = false;
  private countIn = false;
  private beat = 0;
  private lastTickAt = 0;
  private lastMetersAt = 0;
  private deviceOk = true;
  private readonly outputsAway = new Set<string>();
  private readonly outputsWaking = new Set<string>();
  private outputAsked = 0;
  /** How often it was started: a move that was asked for before ends with that start. */
  private starts = 0;
  /**
   * Where the sound goes, by which move, and the last move that is done: the delay is known by
   * then.
   */
  private output = { match: '', by: 0, move: 0 };
  private rec: Recording | null = null;

  constructor(opts: FakeEngineOptions = {}) {
    super();
    this.tickMs = opts.tickMs ?? 33;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get info(): HelloReply | null {
    return this.hello;
  }

  start(): void {
    if (this.isConnected) return;
    this.isConnected = true;
    this.starts += 1;
    this.output = { match: this.outputMatch, by: 0, move: 0 };
    this.outputAsked = 0;
    this.hello = this.helloReply();
    this.lastMetersAt = performance.now();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref();
    // Async like a real connection, so listeners added right after start() still hear it.
    setImmediate(() => {
      if (!this.isConnected || !this.hello) return;
      try {
        this.emit('connected', this.hello);
      } catch (error) {
        log.error('Engine connected listener failed', error);
      }
    });
  }

  async close(): Promise<void> {
    this.stopTimer();
    const was = this.isConnected;
    this.isConnected = false;
    this.playing = false;
    this.countIn = false;
    this.rec = null;
    if (was) this.emit('disconnected', 'closed');
  }

  /**
   * Test hook: dies like a killed engine. A take in progress keeps its samples on disk but its
   * header still holds the size of an earlier update (half the take), as the engine leaves it.
   */
  async crash(): Promise<void> {
    const rec = this.rec;
    this.rec = null;
    this.stopTimer();
    this.playing = false;
    this.countIn = false;
    const was = this.isConnected;
    this.isConnected = false;
    if (rec) {
      const frames = this.recordedFrames(rec);
      for (const track of rec.tracks) {
        if (track.input === 'midi') continue;
        const samples = sineBlock(0, frames, rec.sampleRate);
        const data = Buffer.alloc(frames * 4);
        for (let i = 0; i < frames; i++) data.writeFloatLE(samples[i]!, i * 4);
        await mkdir(dirname(track.file), { recursive: true });
        const stale = floatWavHeader(1, rec.sampleRate, Math.floor(frames / 2));
        await writeFile(track.file, Buffer.concat([stale, data]));
      }
    }
    if (was) this.emit('disconnected', 'crashed');
  }

  setSong(song: Song, songDir: string): void {
    this.song = song;
    this.songDir = songDir;
    this.songSets += 1;
  }

  songSynced(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async request<T = Record<string, unknown>>(
    req: EngineRequestBody,
    _timeoutMs?: number,
  ): Promise<T> {
    if (!this.isConnected) throw new EngineRefused('Sound engine is not connected');
    try {
      return (await this.handle(req)) as T;
    } catch (error) {
      // What the real engine answers with `ok: false` (EngineClient rejects the same way).
      throw new EngineRefused((error as Error).message);
    }
  }

  private async handle(req: EngineRequestBody): Promise<unknown> {
    switch (req.type) {
      case 'hello':
        return this.helloReply();
      case 'song.set':
        this.setSong(req.song, req.songDir);
        return {};
      case 'status':
        return this.status();
      case 'transport.play':
        if (this.rec) throw new Error('Recording in progress');
        this.playing = true;
        this.beat = req.from;
        this.lastTickAt = performance.now();
        this.emitState();
        return {};
      case 'transport.stop':
        if (this.rec) {
          const result = await this.stopRecording();
          setImmediate(() => this.emitEvent({ event: 'recorded', result, reason: 'stopped' }));
        }
        this.playing = false;
        this.countIn = false;
        this.emitState();
        return {};
      case 'transport.locate':
        if (this.rec) throw new Error('Recording in progress');
        this.beat = req.beat;
        this.lastTickAt = performance.now();
        this.emitState();
        return {};
      case 'output.set':
        if (this.rec) throw new Error('a take is running');
        return this.moveOutput(req.match);
      case 'record.start':
        return this.startRecording(req);
      case 'record.stop': {
        if (!this.rec) throw new Error('Not recording');
        const result = await this.stopRecording();
        // The real engine answers first and then broadcasts; the core has to land the take once.
        setImmediate(() => this.emitEvent({ event: 'recorded', result, reason: 'stopped' }));
        return result;
      }
      case 'render':
        return this.render(req);
      case 'virtual.unplug':
        this.deviceOk = false;
        this.emitEvent({ event: 'device', ok: false, message: 'Virtual device unplugged' });
        if (this.rec) {
          const result = await this.stopRecording();
          this.emitEvent({ event: 'recorded', result, reason: 'device-lost' });
        }
        return {};
      case 'virtual.replug':
        this.deviceOk = true;
        this.emitEvent({ event: 'device', ok: true, message: 'Virtual device back' });
        return {};
      case 'virtual.output':
        if (req.on) this.outputsAway.delete(req.match);
        else this.outputsAway.add(req.match);
        if (req.settled === false) this.outputsWaking.add(req.match);
        else this.outputsWaking.delete(req.match);
        if (req.match !== this.output.match) return {};
        this.settleOutput();
        this.emitOutput();
        return {};
      case 'virtual.midi':
        this.rec?.midi.push(...req.events);
        return {};
      case 'virtual.input':
      case 'virtual.capture':
        return {};
      default:
        throw new Error(`Unknown request ${(req as { type: string }).type}`);
    }
  }

  private moveOutput(match: string): { move: number } {
    const move = ++this.outputAsked;
    const { starts } = this;
    this.outputMatch = match;
    const done = () => {
      // Another one was asked for meanwhile: that one is told.
      if (this.outputAsked !== move || this.starts !== starts || !this.isConnected) return;
      Object.assign(this.output, { match, by: move });
      this.settleOutput();
      this.emitOutput();
    };
    if (this.moved) void this.moved.then(() => setImmediate(done));
    else done();
    return { move };
  }

  private settleOutput(): void {
    if (!this.outputsWaking.has(this.output.match)) this.output.move = this.output.by;
  }

  private outputState(): OutputState {
    const { match, move } = this.output;
    const ok = !this.outputsAway.has(match);
    const port = ok ? `${match || this.defaultOutput}playback_1` : '';
    const ready = !this.outputsWaking.has(match) && move === this.outputAsked;
    return { ready, ok, port, move, roundTrip: 0 };
  }

  private emitOutput(): void {
    this.emitEvent({ event: 'output', ...this.outputState() });
  }

  private helloReply(): HelloReply {
    return {
      engine: 'krasibeats-fake',
      version: '1.0.0',
      driver: 'virtual',
      sampleRate: 48000,
      blockSize: 256,
      inputs: [
        { id: 'in1', name: 'Virtual In 1', connected: true },
        { id: 'in2', name: 'Virtual In 2', connected: true },
      ],
      midiInputs: ['Virtual MIDI'],
      deviceOk: this.deviceOk,
      output: this.outputState(),
      ...this.helloAs,
    };
  }

  private status(): StatusReply {
    const rec = this.rec;
    return {
      playing: this.playing,
      recording: rec !== null,
      countIn: this.countIn,
      beat: this.beat,
      deviceOk: this.deviceOk,
      ...(rec
        ? {
            recordingTracks: rec.tracks.map((t) => ({
              trackId: t.trackId,
              file: t.file,
              start: rec.fileStart,
            })),
          }
        : {}),
    };
  }

  private startRecording(req: RecordStart): Record<string, never> {
    if (this.rec) throw new Error('Already recording');
    // The engine's refusals, word for word (EngineApp::recordStart).
    if (!this.deviceOk) throw new Error('the audio interface is not connected');
    if (!this.outputState().ready)
      throw new Error('the output was only just connected, try again in a moment');
    const song = this.song;
    const [num, den] = song?.timeSig ?? [4, 4];
    // The count-in bars plus half a time-signature beat, as Tracktion pre-rolls.
    const preroll = req.countInBars > 0 ? (req.countInBars * num * 4) / den + 2 / den : 0;
    const loop = song?.session.loop;
    if (loop?.on && ((loop.end - loop.start) * 60) / this.tempo() < 2) {
      throw new Error(
        'The loop is shorter than 2 seconds. Make it longer or turn the loop off to record.',
      );
    }
    this.rec = {
      from: req.from,
      fileStart: req.from - preroll,
      startedAt: performance.now(),
      tracks: req.tracks.map((t) => ({ ...t })),
      ...(loop?.on ? { loop: { start: loop.start, end: loop.end } } : {}),
      midi: [],
      tempo: this.tempo(),
      sampleRate: song?.sampleRate ?? 48000,
    };
    this.playing = true;
    this.countIn = preroll > 0;
    this.beat = req.from - preroll;
    this.lastTickAt = this.rec.startedAt;
    this.emitState();
    return {};
  }

  private recordedFrames(rec: Recording): number {
    const seconds = Math.max(0, (performance.now() - rec.startedAt) / 1000);
    return Math.round(seconds * rec.sampleRate);
  }

  private async stopRecording(): Promise<RecordStopReply> {
    const rec = this.rec!;
    // Cleared before any await, so a second stop (or unplug) cannot land the same take twice.
    this.rec = null;
    const frames = this.recordedFrames(rec);
    this.playing = false;
    this.countIn = false;
    // The engine deletes a track that leaves its mirror and returns nothing recorded on it.
    if (this.song) {
      const mirrored = new Set(this.song.tracks.map((t) => t.id));
      rec.tracks = rec.tracks.filter((t) => mirrored.has(t.trackId));
    }
    const takes: RecordedTake[] = [];
    for (const track of rec.tracks) {
      if (track.input === 'midi') continue;
      const waited = Math.round(this.waits * rec.sampleRate);
      await writeSineWav(track.file, 1, frames, rec.sampleRate, {
        plays: (frame) => frame >= waited,
      });
      takes.push({
        trackId: track.trackId,
        file: track.file,
        start: rec.fileStart,
        seconds: frames / rec.sampleRate,
        channels: 1,
        ...(rec.loop ? { loop: { ...rec.loop } } : {}),
      });
    }
    const midi: RecordedMidi[] = [];
    if (rec.midi.length > 0) {
      for (const track of rec.tracks) {
        if (track.input !== 'midi') continue;
        midi.push({
          trackId: track.trackId,
          notes: rec.midi.map((e) => ({
            beat: rec.fileStart + (e.at * rec.tempo) / 60,
            note: e.note,
            velocity: e.velocity,
          })),
        });
      }
    }
    this.emitState();
    return { takes, midi };
  }

  private async render(
    req: Extract<EngineRequestBody, { type: 'render' }>,
  ): Promise<{ file: string; seconds: number }> {
    if (!(req.to > req.from)) throw new Error('Nothing to render: the end is not after the start');
    const frames = Math.round((((req.to - req.from) * 60) / this.tempo()) * req.sampleRate);
    // A float render is one that gets listened to: it is silent where nothing of the song plays.
    const plays = req.float ? this.whatPlays(req.from, req.sampleRate) : undefined;
    await writeSineWav(req.file, 2, frames, req.sampleRate, { plays });
    return { file: req.file, seconds: frames / req.sampleRate };
  }

  /** Whether a frame lies in a clip of a track that is heard. */
  private whatPlays(from: number, sampleRate: number): (frame: number) => boolean {
    const { tracks = [], session } = this.song ?? {};
    const frameAt = (beat: number) =>
      Math.round((((beat - from) * 60) / this.tempo()) * sampleRate);
    const spans = tracks
      .filter((track) => !session?.tracks[track.id]?.mute)
      .flatMap((track) => track.clips)
      .map((clip) => [frameAt(clip.start), frameAt(clip.start + clip.length)] as const);
    return (frame) => spans.some(([first, end]) => frame >= first && frame < end);
  }

  private tempo(): number {
    return this.song?.tempo ?? 120;
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const now = performance.now();
    if (this.playing) {
      this.advance(now);
      this.emitState();
      this.emitMeters();
      this.lastMetersAt = now;
    } else if (now - this.lastMetersAt >= IDLE_METERS_MS) {
      this.emitMeters();
      this.lastMetersAt = now;
    }
  }

  private advance(now: number): void {
    const before = this.beat;
    this.beat += (((now - this.lastTickAt) / 1000) * this.tempo()) / 60;
    this.lastTickAt = now;
    const loop = this.song?.session.loop;
    // Wraps only when crossing the loop end, so playing from past the loop keeps going.
    if (loop?.on && loop.end > loop.start && before < loop.end && this.beat >= loop.end) {
      this.beat = loop.start + ((this.beat - loop.end) % (loop.end - loop.start));
    }
    const rec = this.rec;
    this.countIn = rec !== null && rec.fileStart < rec.from && this.beat < rec.from;
  }

  private emitState(): void {
    this.emitEvent({
      event: 'state',
      playing: this.playing,
      recording: this.rec !== null,
      countIn: this.countIn,
      beat: this.beat,
      looping: this.song?.session.loop.on ?? false,
    });
  }

  private emitMeters(): void {
    const song = this.song;
    const inputs = [SILENT, SILENT];
    const tracks: Record<string, [number, number]> = {};
    let sounding = false;
    if (song) {
      const sessions = song.session.tracks;
      const anySolo = Object.values(sessions).some((s) => s.solo);
      for (const track of song.tracks) {
        const session = sessions[track.id];
        if (session?.armed) {
          if (session.input === 'in1' || session.input === 'in12') inputs[0] = -30 + jitter();
          if (session.input === 'in2' || session.input === 'in12') inputs[1] = -30 + jitter();
        }
        const audible = !session?.mute && (!anySolo || session?.solo === true);
        const underLine = track.clips.some(
          (c) => c.start <= this.beat && this.beat < c.start + c.length,
        );
        if (this.playing && audible && underLine) {
          tracks[track.id] = [-18 + jitter(), -18 + jitter()];
          sounding = true;
        } else {
          tracks[track.id] = [SILENT, SILENT];
        }
      }
    }
    this.emitEvent({
      event: 'meters',
      inputs,
      tracks,
      reverb: sounding ? [-30 + jitter(), -30 + jitter()] : [SILENT, SILENT],
      master: sounding ? [-16 + jitter(), -16 + jitter()] : [SILENT, SILENT],
    });
  }

  private emitEvent(event: EngineEvent): void {
    try {
      this.emit('event', event);
    } catch (error) {
      log.error(`Engine event listener failed for ${event.event}`, error);
    }
  }
}
