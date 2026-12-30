// A stand-in for krasibeats-core that speaks docs/api.md: serves screen/dist, checks the token and
// Host, records every command, applies the simple ones to its song and streams SSE events. More
// commands live in mock-arrange.ts, mock-song.ts and mock-devices.ts.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { BassNote, BassNotesFile } from '../../core/src/audio/parts-types.ts';
import { copyClips, moveClips, takesLostByJoin } from '../../core/src/model/clip-ops.ts';
import { defaultParams, sanitizeParams } from '../../core/src/model/effects.ts';
import { tidyGroups } from '../../core/src/model/groups.ts';
import { rangeCopy } from '../../core/src/model/range-ops.ts';
import { carrySession, reconcileSession } from '../../core/src/model/song-factory.ts';
import { fitted, notesInClip } from '../../core/src/music/bass-clip.ts';
import { isWrittenBassFile } from '../../core/src/music/bass-name.ts';
import { prerollBeats } from '../../core/src/recorder.ts';
import { SCREEN_CSP } from '../../core/src/server/static.ts';
import type {
  AudioClip,
  Clip,
  DrumClip,
  EffectType,
  Song,
  Track,
} from '../../core/src/model/types.ts';
import { amplitudeAt, makeSong } from './fixture.ts';
import { arrangeHandlers } from './mock-arrange.ts';
import { deviceHandlers, engineState } from './mock-devices.ts';
import { groupHandlers } from './mock-groups.ts';
import type { MockKit } from './mock-kit.ts';
import { recordHandlers } from './mock-record.ts';
import { measured, songHandlers } from './mock-song.ts';

const DIST = fileURLToPath(new URL('../../screen/dist/', import.meta.url));

export interface Received {
  name: string;
  args: Record<string, any>;
}

interface UndoEntry {
  label: string;
  group?: string;
  song: Song;
}

export interface MockCore {
  url: string;
  token: string;
  song: Song;
  rev: number;
  commands: Received[];
  /** Names of the commands received so far, minus the screen's own bookkeeping reads. */
  edits(): Received[];
  emit(type: string, data: unknown): void;
  /** Closes every open event stream (the screen should show it lost the core and reconnect). */
  dropEvents(): void;
  /** Refuses the next command of this name with 400 and the message. */
  failNext(name: string, error: string): void;
  /** What `sync.check` measures, per reference ('grid' or a track id) and clip id. */
  syncReadings: Record<string, Record<string, SyncScript>>;
  /** Holds new event streams closed until allowed again. */
  refuseEvents(on: boolean): void;
  /** Agent turns stay running (text only, no done) until agent.cancel. */
  holdAgent(on: boolean): void;
  /** The core lost its held turn (a restart): agent.cancel finds nothing, no done ever comes. */
  forgetAgent(): void;
  /** A core restart: a new token, the old one is refused from now on. */
  rotateToken(): void;
  /** Requests that still carried a token from before rotateToken. */
  staleTokenUses(): number;
  /** Queues `song` events (a slow event stream); turning it off sends them in order. */
  holdSongEvents(on: boolean): void;
  /** Holds command replies (the events still go out first, as the real core sends them). */
  holdReplies(on: boolean): void;
  /** Keeps `export.mp3` rendering until released; a second one meanwhile is refused, as the core does. */
  holdExport(on: boolean): void;
  /**
   * Keeps every command of this name working (no reply) until released, while every other
   * command goes on: a three-minute recording heard and a bass rendered take seconds.
   */
  holdCommand(name: string, on: boolean): void;
  waitFor(name: string, count?: number, timeout?: number): Promise<Received>;
  close(): Promise<void>;
}

// `mix.preview` is a hand on a control, not an edit: the song does not change.
// `sync.check` only measures: opening the sync panel and choosing a reference change nothing.
const READS = new Set([
  'song.get',
  'history',
  'song.list',
  'song.versions',
  'range.copy',
  'mix.preview',
  'sync.check',
  'app.info',
  'audio.devices',
  'bass.notes',
]);

/** What `sync.check` finds for a clip against one reference (the mock decides the verdict). */
export interface SyncScript {
  offsetMs: number;
  confidence?: number;
  driftMs?: number;
}

/**
 * The fixture's RHYTHM against the grid, against DOUBLE and against the DRUMS notes: one clip of
 * each verdict. Against the drums RHYTHM TAKE 1 is in sync where the grid reads it 23 ms late (as on
 * a real take: the grid would move takes that sit with the drums). A clip missing here reads
 * 1.2 ms late, sure, no drift (in sync).
 */
export function defaultSync(): Record<string, Record<string, SyncScript>> {
  return {
    grid: {
      c535: { offsetMs: 23.4 },
      c151: { offsetMs: 61, confidence: 0.25 },
      c516: { offsetMs: -41.2 },
      c512: { offsetMs: 3.1 },
      c592: { offsetMs: 12, driftMs: 38.2 },
      c591: { offsetMs: -2.6 },
      c590: { offsetMs: 0.4 },
    },
    t5: {
      c535: { offsetMs: 4 },
      c151: { offsetMs: 20, confidence: 0.3 },
      c516: { offsetMs: -41.2 },
      c512: { offsetMs: 3.1 },
      c592: { offsetMs: 12, driftMs: 38.2 },
      c591: { offsetMs: -2.6 },
      c590: { offsetMs: 0.4 },
    },
    t24: {
      c535: { offsetMs: 15 },
      c516: { offsetMs: -20 },
    },
    t3: {
      c535: { offsetMs: 31 },
      c151: { offsetMs: 5, confidence: 0.3 },
      c516: { offsetMs: -33.5 },
      c512: { offsetMs: 18 },
      c592: { offsetMs: 9, driftMs: 41 },
      c591: { offsetMs: 1 },
      c590: { offsetMs: -2 },
    },
  };
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of req) parts.push(chunk as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

export interface MockOptions {
  song?: Song;
  /** Sends meters at 30 Hz with these levels (dBFS). */
  meters?: boolean;
  /** A core from before `mix.preview`: it answers that command with 400 "unknown command". */
  noPreview?: boolean;
  /**
   * transport.record runs the song's count-in first, as the engine does: the beat starts the
   * pre-roll before `from` with `countIn` set, which clears once the beat reaches `from`.
   */
  countIn?: boolean;
  /** The open song's folder (the songDir the core reports). */
  songDir?: string;
  /** What `song.list` answers (as the core: newest first, `modified` an ISO time). */
  songs?: { name: string; path: string; modified: string }[];
}

export async function startMockCore(opts: MockOptions = {}): Promise<MockCore> {
  let token = randomBytes(16).toString('hex');
  const oldTokens = new Set<string>();
  let stale = 0;
  const refused = (presented: string | null | undefined) => {
    if (presented && oldTokens.has(presented.replace(/^Bearer /, ''))) stale += 1;
  };
  const clients = new Set<ServerResponse>();
  const commands: Received[] = [];
  const failures = new Map<string, string>();
  const waiters: { name: string; count: number; resolve: (r: Received) => void }[] = [];
  let undo: UndoEntry[] = [];
  let redo: UndoEntry[] = [];
  let ids = 0;
  let refuse = false;
  let transport = { playing: false, recording: false, countIn: false, looping: false, beat: 0 };
  let recordFrom = 0;
  let takes = 0;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let turns = 0;
  let holdTurns = false;
  let held: { conversationId: string; turnId: string } | null = null;
  let exporting = false;
  let exportGate: { wait: Promise<void>; release: () => void } | null = null;
  const gates = new Map<string, { wait: Promise<void>; release: () => void }>();

  const core = {
    url: '',
    token,
    song: opts.song ?? makeSong(),
    rev: 1,
    commands,
    syncReadings: defaultSync(),
  } as MockCore;

  const send = (res: ServerResponse, type: string, data: unknown) => {
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  let heldSongs: unknown[] | null = null;
  let heldReplies: (() => void)[] | null = null;
  let lastReading: unknown = null;
  core.emit = (type, data) => {
    if (type === 'reading') lastReading = data;
    if (type === 'song' && heldSongs) {
      heldSongs.push(data);
      return;
    }
    for (const c of clients) send(c, type, data);
  };
  let songDir = opts.songDir ?? '/home/test/Music/KrasiBeats/Guitar-Test';
  const songEvent = () => ({
    rev: core.rev,
    song: core.song,
    songDir,
    canUndo: undo.length > 0,
    canRedo: redo.length > 0,
    undoLabel: undo[undo.length - 1]?.label,
    redoLabel: redo[redo.length - 1]?.label,
  });
  const changed = () => {
    core.rev += 1;
    core.emit('song', songEvent());
    setTimeout(() => core.emit('saved', { at: Date.now(), ok: true }), 60);
  };
  /** Another song in the window: a fresh history and, like the real core, no `saved` event. */
  const switchTo = (song: Song, dir: string) => {
    undo = [];
    redo = [];
    core.song = song;
    songDir = dir;
    core.rev += 1;
    core.emit('song', songEvent());
  };
  /** One undo step: snapshot, change, broadcast. */
  const edit = (label: string, fn: (s: Song) => void, group?: string) => {
    if (!group || undo[undo.length - 1]?.group !== group)
      undo.push({ label, group, song: clone(core.song) });
    redo = [];
    const next = clone(core.song);
    fn(next);
    // As every edit of the core ends: the tracks of a group stand together, an empty one is gone,
    // and the switches are those of the tracks that are there.
    tidyGroups(next);
    reconcileSession(next);
    core.song = next;
    changed();
  };
  /** Undo and redo leave the switches as they are; a track that comes back brings its own. */
  const restore = (was: Song) => {
    const next = { ...was };
    carrySession(next, core.song, was.session);
    core.song = next;
    changed();
  };
  const session = (fn: (s: Song) => void) => {
    const next = clone(core.song);
    fn(next);
    core.song = next;
    changed();
  };
  const track = (s: Song, id: string): Track => {
    const t = s.tracks.find((x) => x.id === id);
    if (!t) throw new Error(`no track ${id}`);
    return t;
  };
  const clipRef = (s: Song, id: string): { clip: Clip; track: Track } => {
    for (const t of s.tracks) {
      const c = t.clips.find((x) => x.id === id);
      if (c) return { clip: c, track: t };
    }
    throw new Error(`no clip ${id}`);
  };
  const paste = (rows: { trackId: string; clips: Clip[] }[], at: number) => {
    const created: string[] = [];
    edit('paste', (s) => {
      for (const { trackId, clips } of rows)
        for (const c of clips) {
          const id = newId('c');
          track(s, trackId).clips.push({ ...clone(c), id, start: at + c.start });
          created.push(id);
        }
    });
    return { created };
  };
  const effects = (s: Song, target: string) =>
    target === 'reverb'
      ? s.reverb.effects
      : target === 'master'
        ? s.master.effects
        : track(s, target).effects;
  // Never an id the song already has: the fixture's own tracks are t1, t3… and a new track that
  // took `t1` again was two tracks under one id (seen once: the wrong header got selected).
  const newId = (p: string) => {
    const song = JSON.stringify(core.song);
    let id = `${p}${++ids}`;
    while (song.includes(`"id":"${id}"`)) id = `${p}${++ids}`;
    return id;
  };
  const shiftTakes = (clip: Clip, beats: number, tempo: number) => {
    if (clip.kind === 'audio') for (const k of clip.takes) k.offset += (beats * 60) / tempo;
  };

  const tick = () => {
    if (ticker) clearInterval(ticker);
    ticker = null;
    if (!transport.playing && !transport.recording) {
      core.emit('transport', transport);
      return;
    }
    let last = Date.now();
    ticker = setInterval(() => {
      const now = Date.now();
      transport = {
        ...transport,
        beat: transport.beat + ((now - last) / 1000) * (core.song.tempo / 60),
      };
      if (transport.countIn && transport.beat >= recordFrom - 0.001)
        transport = { ...transport, countIn: false };
      last = now;
      core.emit('transport', transport);
    }, 33);
  };

  /** Take 4, and one more for each time it is thrown away. */
  const startTake = (from: number) => {
    recordFrom = from;
    takes += 1;
    const { countInBars } = core.song.session;
    const pre = opts.countIn ? prerollBeats(countInBars, core.song.timeSig) : 0;
    transport = {
      ...transport,
      playing: true,
      recording: true,
      countIn: pre > 0,
      beat: from - pre,
    };
    const takeNumber = takes + 3;
    core.emit('recording', { takeNumber, tracks: ['t99'] });
    tick();
    return { takeNumber };
  };

  // Like the core: a tool event names the command and carries its label as `summary`.
  const agentReply = (
    text: string,
  ): {
    reply: string;
    tool: string;
    label: string;
    focus?: { start: number; end?: number };
    apply?: (s: Song) => void;
  } => {
    const t = text.toLowerCase();
    if (t.includes('tighten')) {
      return {
        reply: 'Done: 14 hits moved onto the 1/16 grid in bars 25-27. One undo step.',
        tool: 'clip.move',
        label: 'Move 14 hits',
        focus: { start: 96, end: 108 },
        apply: (s) => {
          const c = s.tracks[0]?.clips[0];
          if (c) c.name = `${c.name}`;
        },
      };
    }
    if (t.includes('louder')) {
      return {
        reply: 'VOCALS +3 dB in bars 29-36. Loudest peak now -4.1 dB.',
        tool: 'track.setVolume',
        label: 'Volume VOCALS +3 dB',
        apply: (s) => {
          const v = s.tracks.find((x) => x.name === 'VOCALS');
          if (v) v.volume += 3;
        },
      };
    }
    // A reply in several lines, as the real agent writes when asked what is in the song.
    if (t.includes('what is in'))
      return {
        reply:
          'RHYTHM: guitar, bars 17-36.\n2 TRACK: a second guitar, bars 17-36.\nDRUMS: bars 17-36.',
        tool: 'song_summary',
        label: 'Read the song',
      };
    if (t.includes('bounce'))
      return {
        reply: 'Rendering the mix to an MP3… 62%',
        tool: 'song_summary',
        label: 'Read the song',
      };
    return {
      reply: `On it: ${text}.`,
      tool: 'track.setVolume',
      label: 'Volume RHYTHM -1 dB',
      focus: { start: 64 },
      apply: (s) => {
        const k = s.tracks[0];
        if (k) k.volume -= 1;
      },
    };
  };

  // drums.fromTrack / bass.fromTrack (docs/api.md). The span is the source's audio
  // unless start/end say otherwise; a target span that holds clips is a 400 naming the bars
  // unless `replace` (then the mock drops the clips that overlap it; the core cuts them at the
  // span's edges). The target is made in the same undo step when the song has none.
  const barOf = (beat: number) =>
    Math.floor(Math.max(0, beat) / ((core.song.timeSig[0] * 4) / core.song.timeSig[1]) + 1e-6) + 1;
  const bars = (span: { start: number; end: number }) => {
    const first = barOf(span.start);
    const last = barOf(span.end - 1e-3);
    return first === last ? `bar ${first}` : `bars ${first}-${last}`;
  };
  // The core's words (core/src/music/parts.ts clearSpan): each taken clip's bars in the span.
  const takenWords = (clips: Clip[], span: { start: number; end: number }) =>
    [
      ...new Set(
        clips.map((c) =>
          bars({
            start: Math.max(c.start, span.start),
            end: Math.min(c.start + c.length, span.end),
          }),
        ),
      ),
    ].join(', ');
  const partSource = (a: Record<string, any>) => {
    const src = track(core.song, a.sourceTrackId);
    if (src.kind !== 'audio')
      throw new Error(`${src.name} is not an audio track: pick a recording`);
    const audio = src.clips.filter((c) => c.kind === 'audio');
    if (audio.length === 0) throw new Error(`${src.name} has no recording to follow`);
    const start = a.start ?? Math.min(...audio.map((c) => c.start));
    const end = a.end ?? Math.max(...audio.map((c) => c.start + c.length));
    return { src, span: { start, end } };
  };
  const inSpan = (t: Track | undefined, span: { start: number; end: number }) =>
    t
      ? t.clips.filter((c) => c.start < span.end - 1e-9 && c.start + c.length > span.start + 1e-9)
      : [];
  /** `newTrack: true` on drums/bass.fromTrack: DRUMS 2, DRUMS 3… (BASS 2…), the first name free. */
  const freeName = (base: string) => {
    const taken = new Set(core.song.tracks.map((t) => t.name.trim().toUpperCase()));
    let n = 2;
    while (taken.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  };
  // The written basses by their file, as the notes file beside each WAV. The mock reads a guitar as
  // a note on every second beat, going E1 G1 A1 E2; ROOTS is one long note per bar.
  const basses = new Map<string, Omit<BassNotesFile, 'format' | 'version'>>();
  const bassFile = (bass: Omit<BassNotesFile, 'format' | 'version'>) => {
    const file = `audio/bass-20261228-${String(++ids).padStart(6, '0')}.wav`;
    basses.set(file, bass);
    return file;
  };
  const bassLine = (beats: number, style: string) => {
    const every = style === 'roots' ? 4 : 2;
    return Array.from({ length: Math.round(beats / every) }, (_, i) => ({
      beat: i * every,
      length: every - 0.5,
      midi: [28, 31, 33, 40][i % 4]!,
    }));
  };
  const writtenBass = (clipId: string) => {
    const { clip } = clipRef(core.song, clipId);
    const file = clip.kind === 'audio' ? (clip.takes[clip.activeTake]?.file ?? '') : '';
    const bass = basses.get(file);
    if (!bass)
      throw new Error(
        isWrittenBassFile(file)
          ? 'The notes of this bass are missing. Make the bass again'
          : 'This clip was not written by the bass writer',
      );
    return { clip: clip as AudioClip, bass };
  };
  const bassClip = (id: string, start: number, length: number, file: string): AudioClip => ({
    ...{ id, kind: 'audio', name: 'BASS', start, length, gain: 0, fadeIn: 0, fadeOut: 0 },
    takes: [{ id: newId('k'), file, offset: 0 }],
    activeTake: 0,
  });
  const newTrack = (s: Song, id: string, kind: 'audio' | 'drums', name: string) => {
    s.tracks.push({
      id,
      name,
      kind,
      color: kind === 'drums' ? 'green' : 'blue',
      volume: 0,
      pan: 0,
      reverbSend: -60,
      effects: [],
      clips: [],
    });
    s.session.tracks[id] = {
      input: kind === 'drums' ? 'midi' : 'none',
      armed: false,
      monitor: false,
      mute: false,
      solo: false,
    };
  };

  // sync.check / sync.fix (docs/api.md). The mock's verdict uses the core's
  // limits (core/src/audio/sync.ts SYNC_LIMITS): unsure below 0.5 confidence, drifts from 20 ms,
  // in sync under 10 ms. The window shows the core's verdict and never one of its own.
  // A clip moved since the start (a FIX, a drag, an undo of either) reads that much off: the
  // script is the offset at the fixture's own position.
  const scriptedAt = new Map<string, number>();
  for (const t of core.song.tracks) for (const c of t.clips) scriptedAt.set(c.id, c.start);
  const reading = (clip: Clip, trackId: string, reference: string) => {
    const script = core.syncReadings[reference]?.[clip.id] ?? { offsetMs: 1.2 };
    const movedMs =
      ((clip.start - (scriptedAt.get(clip.id) ?? clip.start)) * 60000) / core.song.tempo;
    const r = { ...script, offsetMs: script.offsetMs + movedMs };
    const confidence = r.confidence ?? 0.9;
    const driftMs = r.driftMs ?? 0;
    const verdict =
      confidence < 0.5
        ? 'unsure'
        : Math.abs(driftMs) >= 20
          ? 'drifts'
          : Math.abs(r.offsetMs) < 10
            ? 'in-sync'
            : r.offsetMs > 0
              ? 'late'
              : 'early';
    return {
      clipId: clip.id,
      trackId,
      name: clip.name,
      offsetMs: r.offsetMs,
      confidence,
      driftMs,
      verdict,
    };
  };
  const syncRef = (a: Record<string, any>) => {
    const reference = a.reference ?? 'grid';
    if (reference === 'grid') return reference as string;
    // As the core (audio/sync.ts): a reference with nothing to measure against is refused.
    const t = track(core.song, reference);
    if (t.kind === 'drums' && !t.clips.some((c) => c.kind === 'drums' && c.notes.length > 0))
      throw new Error(`${t.name} has no notes to measure against`);
    if (t.kind === 'audio' && !t.clips.some((c) => c.kind === 'audio'))
      throw new Error(`${t.name} has no audio to measure against`);
    return reference as string;
  };

  const handlers: Record<string, (a: Record<string, any>) => unknown> = {
    'song.get': () => ({ song: core.song, songDir }),
    history: () => ({
      undo: undo.map((e) => ({ label: e.label, ...(e.group ? { group: e.group } : {}) })),
      redo: redo.map((e) => ({ label: e.label })),
    }),
    'song.list': () => ({
      songs: opts.songs ?? [
        {
          name: 'Guitar-Test',
          path: '/home/test/Music/KrasiBeats/Guitar-Test',
          modified: new Date().toISOString(),
        },
        {
          name: 'Second Song',
          path: '/home/test/Music/KrasiBeats/Second Song',
          modified: new Date(Date.now() - 86_400_000).toISOString(),
        },
      ],
    }),
    'song.rename': (a) => edit('rename song', (s) => void (s.name = a.name)),
    'song.new': (a) => {
      const fresh = makeSong();
      const dir = `/home/test/Music/KrasiBeats/${a.name}`;
      switchTo(
        {
          ...fresh,
          id: `song-${++ids}`,
          name: a.name,
          tracks: [],
          session: { ...fresh.session, tracks: {} },
        },
        dir,
      );
      return { songDir: dir };
    },
    'song.open': (a) => {
      // As the real core: a folder copied in the file manager keeps the song's id and every
      // track, clip and effect id. Only the folder tells the two songs apart.
      switchTo({ ...makeSong(), name: String(a.path).split('/').pop() ?? 'Song' }, a.path);
      return { songDir: a.path };
    },
    'song.importMagda': async (a) => {
      await new Promise((r) => setTimeout(r, 300));
      const name = (String(a.path).split('/').pop() ?? 'Song').replace(/\.mgd$/, '');
      const dir = `/home/test/Music/KrasiBeats/${name}`;
      switchTo({ ...makeSong(), id: 'song-imported', name }, dir);
      return {
        songDir: dir,
        tracks: 5,
        clips: 12,
        files: 8,
        warnings: [
          '6 hits of "Clave-Hard" play as closed hi-hat: this kit has no such sound',
          'Effects, instruments and sends are not brought over (track "Drums")',
        ],
      };
    },
    'song.setTempo': (a) => edit('tempo', (s) => void (s.tempo = a.bpm)),
    'song.setTimeSig': (a) => {
      if (transport.recording) throw new Error('Stop recording before changing the time signature');
      edit('Change time signature', (s) => void (s.timeSig = [a.num, a.den]));
    },
    undo: () => {
      const e = undo.pop();
      if (!e) throw new Error('Nothing to undo.');
      redo.push({ label: e.label, song: clone(core.song) });
      restore(e.song);
      return { label: e.label };
    },
    redo: () => {
      const e = redo.pop();
      if (!e) throw new Error('Nothing to redo.');
      undo.push({ label: e.label, song: clone(core.song) });
      restore(e.song);
      return { label: e.label };
    },
    'track.add': (a) => {
      const id = newId('t');
      edit('add track', (s) => {
        s.tracks.push({
          id,
          name: a.kind === 'drums' ? 'DRUMS' : 'AUDIO',
          kind: a.kind,
          color: 'blue',
          volume: 0,
          pan: 0,
          reverbSend: -60,
          effects: [],
          clips: [],
        });
        s.session.tracks[id] = {
          input: a.kind === 'drums' ? 'midi' : 'none',
          armed: false,
          monitor: false,
          mute: false,
          solo: false,
        };
      });
      return { trackId: id };
    },
    'track.remove': (a) => {
      const armed = (core.song.session.tracks[a.trackId] as { armed?: boolean } | undefined)?.armed;
      if (transport.recording && armed)
        throw new Error('That track is recording; stop recording first');
      edit('Remove track', (s) => {
        track(s, a.trackId);
        s.tracks = s.tracks.filter((t) => t.id !== a.trackId);
      });
    },
    'track.rename': (a) => edit('rename track', (s) => void (track(s, a.trackId).name = a.name)),
    'track.setColor': (a) => edit('colour', (s) => void (track(s, a.trackId).color = a.color)),
    'track.setVolume': (a) => edit('volume', (s) => void (track(s, a.trackId).volume = a.db)),
    'track.setPan': (a) => edit('pan', (s) => void (track(s, a.trackId).pan = a.pan)),
    'track.setSend': (a) => edit('send', (s) => void (track(s, a.trackId).reverbSend = a.db)),
    'track.setInput': (a) =>
      session((s) => void ((s.session.tracks[a.trackId] as any).input = a.input)),
    'track.arm': (a) => session((s) => void ((s.session.tracks[a.trackId] as any).armed = a.on)),
    'track.monitor': (a) =>
      session((s) => void ((s.session.tracks[a.trackId] as any).monitor = a.on)),
    'track.mute': (a) => session((s) => void ((s.session.tracks[a.trackId] as any).mute = a.on)),
    'track.solo': (a) => session((s) => void ((s.session.tracks[a.trackId] as any).solo = a.on)),
    'clip.move': (a) => {
      const { clipIds, delta, toTrackId, rows } = a;
      let copied: object | undefined;
      edit(a.copy ? 'copy clips' : 'move clips', (s) => {
        if (a.copy) return void (copied = copyClips(s, clipIds, delta, toTrackId, rows));
        if (rows) return void moveClips(s, clipIds, delta, toTrackId, rows);
        const moving = (clipIds as string[]).map((id) => clipRef(s, id));
        for (const { clip, track: t } of moving) {
          clip.start += delta;
          if (toTrackId && toTrackId !== t.id) {
            t.clips = t.clips.filter((c) => c.id !== clip.id);
            track(s, toTrackId).clips.push(clip);
          }
        }
      });
      return copied;
    },
    'clip.trim': (a) =>
      edit('trim clip', (s) => {
        const { clip } = clipRef(s, a.clipId);
        if (a.edge === 'start') {
          const d = a.to - clip.start;
          shiftTakes(clip, d, s.tempo);
          clip.start = a.to;
          clip.length -= d;
        } else clip.length = a.to - clip.start;
      }),
    'clip.split': (a) => {
      const created: string[] = [];
      edit('split', (s) => {
        for (const t of s.tracks) {
          if (a.trackIds && !a.trackIds.includes(t.id)) continue;
          for (const c of [...t.clips]) {
            if (a.clipIds && !a.clipIds.includes(c.id)) continue;
            if (a.at <= c.start || a.at >= c.start + c.length) continue;
            const right = clone(c);
            right.id = newId('c');
            right.start = a.at;
            right.length = c.start + c.length - a.at;
            shiftTakes(right, a.at - c.start, s.tempo);
            c.length = a.at - c.start;
            t.clips.push(right);
            created.push(right.id);
          }
        }
      });
      return { created };
    },
    'clip.duplicate': (a) => {
      const created: string[] = [];
      // As the core lane's optional count: 1..64 copies end to end, one undo step.
      const count = a.count === undefined ? 1 : Number(a.count);
      if (!Number.isInteger(count) || count < 1 || count > 64)
        throw new Error('count must be a whole number from 1 to 64.');
      edit('duplicate', (s) => {
        const refs = (a.clipIds as string[]).map((id) => clipRef(s, id));
        const end = Math.max(...refs.map((r) => r.clip.start + r.clip.length));
        const start = Math.min(...refs.map((r) => r.clip.start));
        for (let k = 1; k <= count; k++) {
          for (const { clip, track: t } of refs) {
            const copy = clone(clip);
            copy.id = newId('c');
            copy.start = clip.start + k * (end - start);
            t.clips.push(copy);
            created.push(copy.id);
          }
        }
      });
      return { created };
    },
    'clip.delete': (a) =>
      edit('delete', (s) => {
        for (const t of s.tracks) t.clips = t.clips.filter((c) => !a.clipIds.includes(c.id));
      }),
    'clip.join': (a) => {
      let joined = '';
      // The core's own count (takesLostByJoin): every take but the playing one of each clip, none
      // when the clips are pieces of one split clip that merge back whole.
      const droppedTakes = (a.clipIds as string[]).every((id) => clipRef(core.song, id))
        ? takesLostByJoin(core.song, a.clipIds as string[]).reduce((n, x) => n + x.lost, 0)
        : 0;
      edit('join', (s) => {
        const refs = (a.clipIds as string[])
          .map((id) => clipRef(s, id))
          .sort((x, y) => x.clip.start - y.clip.start);
        const first = refs[0];
        const last = refs[refs.length - 1];
        if (!first || !last || new Set(refs.map((r) => r.track.id)).size > 1)
          throw new Error('Join needs clips on one track.');
        first.clip.length = last.clip.start + last.clip.length - first.clip.start;
        first.track.clips = first.track.clips.filter(
          (c) => c === first.clip || !a.clipIds.includes(c.id),
        );
        joined = first.clip.id;
      });
      return { clipId: joined, droppedTakes };
    },
    'clip.paste': (a) => paste([{ trackId: a.trackId, clips: a.clips }], a.at),
    'range.paste': (a) => paste(a.clips, a.at),
    'clip.setTake': (a) =>
      edit('take', (s) => {
        const { clip } = clipRef(s, a.clipId);
        if (clip.kind === 'audio') clip.activeTake = a.take;
      }),
    'range.split': () => ({ created: [] }),
    'range.delete': () => edit('delete range', () => undefined),
    'range.duplicate': () => edit('duplicate range', () => undefined),
    // The core's own: the parts of clips inside the stretch come along, and an empty one gives none.
    'range.copy': (a) => ({ clips: rangeCopy(clone(core.song), a.trackIds, a.start, a.end) }),
    'drums.addClip': (a) => {
      const id = newId('c');
      edit('drum clip', (s) => {
        const clip: DrumClip = {
          id,
          kind: 'drums',
          name: 'DRUMS',
          start: a.start,
          length: a.length,
          notes: [],
        };
        track(s, a.trackId).clips.push(clip);
      });
      return { clipId: id };
    },
    'drums.addNote': (a) => {
      const id = newId('n');
      edit('add hit', (s) => {
        const { clip } = clipRef(s, a.clipId);
        if (clip.kind === 'drums')
          clip.notes.push({ id, beat: a.beat, drum: a.drum, velocity: a.velocity ?? 100 });
      });
      return { noteId: id };
    },
    'drums.removeNote': (a) =>
      edit('remove hit', (s) => {
        const { clip } = clipRef(s, a.clipId);
        if (clip.kind === 'drums') clip.notes = clip.notes.filter((n) => n.id !== a.noteId);
      }),
    'drums.setVelocity': (a) =>
      edit('velocity', (s) => {
        const { clip } = clipRef(s, a.clipId);
        const n = clip.kind === 'drums' ? clip.notes.find((x) => x.id === a.noteId) : undefined;
        if (n) n.velocity = a.velocity;
      }),
    'drums.fromTrack': (a) => {
      const { src, span } = partSource(a);
      const target = a.newTrack
        ? undefined
        : a.targetTrackId
          ? track(core.song, a.targetTrackId)
          : core.song.tracks.find((t) => t.kind === 'drums');
      const taken = inSpan(target, span);
      if (taken.length > 0 && !a.replace)
        throw new Error(
          `${target!.name} already has clips in ${takenWords(taken, span)}. Pass replace: true to write over them`,
        );
      const trackId = target?.id ?? newId('t');
      const clipId = newId('c');
      const notes: DrumClip['notes'] = [];
      for (let b = 0; b < span.end - span.start - 1e-9; b += 1) {
        notes.push({ id: `${clipId}n${notes.length}`, beat: b, drum: 'hatClosed', velocity: 90 });
        notes.push({
          id: `${clipId}n${notes.length}`,
          beat: b,
          drum: b % 2 === 0 ? 'kick' : 'snare',
          velocity: 110,
        });
      }
      edit(`Drums from ${src.name}`, (s) => {
        if (!target) newTrack(s, trackId, 'drums', a.newTrack ? freeName('DRUMS') : 'Drums');
        const t = track(s, trackId);
        t.clips = t.clips.filter((c) => !taken.some((x) => x.id === c.id));
        t.clips.push({
          id: clipId,
          kind: 'drums',
          // As the core (parts.ts): the clip takes the name of the track it is on.
          name: t.name,
          start: span.start,
          length: span.end - span.start,
          notes,
        });
      });
      return {
        trackId,
        clipId,
        notes: notes.length,
        // The core's shape (parts.ts): the style in brackets, a closing stop.
        // As the core (parts.ts): a new track is named, the window shows it.
        summary: `Drums for ${bars(span)} after ${src.name} (${a.style ?? 'follow'}): ${notes.length} hits${a.newTrack ? `, on a new track ${track(core.song, trackId).name}` : ''}.`,
      };
    },
    'bass.fromTrack': (a) => {
      const { src, span } = partSource(a);
      const target = a.newTrack
        ? undefined
        : a.targetTrackId
          ? track(core.song, a.targetTrackId)
          : core.song.tracks.find(
              (t) => t.kind === 'audio' && t.name.trim().toUpperCase() === 'BASS',
            );
      const taken = inSpan(target, span);
      // On the exact span of a WRITTEN bass clip (one of its files is a written bass): a new take
      // of that clip, as the core does. A recorded bass there gets the REPLACE question.
      const same = taken.find(
        (c) =>
          c.kind === 'audio' &&
          c.takes.some((k) => isWrittenBassFile(k.file)) &&
          Math.abs(c.start - span.start) < 1e-3 &&
          Math.abs(c.start + c.length - span.end) < 1e-3,
      ) as AudioClip | undefined;
      if (taken.length > 0 && !same && !a.replace)
        throw new Error(
          `${target!.name} already has clips in ${takenWords(taken, span)}. Pass replace: true to write over them`,
        );
      const trackId = target?.id ?? newId('t');
      const clipId = same?.id ?? newId('c');
      const style = a.style ?? 'bassist';
      const sound = a.sound ?? 'both';
      const notes = bassLine(span.end - span.start, style);
      const count = notes.length;
      const made = {
        tempo: core.song.tempo,
        sound,
        notes,
        source: {
          ...{ trackId: src.id, style, feel: a.feel ?? 'player' },
          ...(a.transpose === undefined ? {} : { transpose: a.transpose }),
        },
      };
      // Read again, and the same comes out: no take, so no undo step.
      const now = same?.takes[same.activeTake];
      if (now && now.offset === 0 && isDeepStrictEqual(basses.get(now.file), made))
        return {
          ...{ trackId, clipId, file: now.file, notes: count },
          summary: `Nothing new in ${src.name}: the bass stays as it is.`,
        };
      const file = bassFile(made);
      edit(`Bass from ${src.name}`, (s) => {
        if (!target) newTrack(s, trackId, 'audio', a.newTrack ? freeName('BASS') : 'BASS');
        const t = track(s, trackId);
        if (same) {
          const clip = t.clips.find((c) => c.id === same.id) as AudioClip;
          clip.takes.push({ id: newId('k'), file, offset: 0 });
          clip.activeTake = clip.takes.length - 1;
          return;
        }
        t.clips = t.clips.filter((c) => !taken.some((x) => x.id === c.id));
        t.clips.push(bassClip(clipId, span.start, span.end - span.start, file));
      });
      return {
        trackId,
        clipId,
        file,
        notes: count,
        summary: `Bass for ${bars(span)} after ${src.name} (${style}, ${sound}): ${count} notes E1 to E2${a.newTrack ? `, on a new track ${track(core.song, trackId).name}` : ''}.`,
      };
    },
    'bass.notes': (a) => {
      const { clip, bass } = writtenBass(a.clipId);
      return clone({ ...bass, notes: notesInClip(bass, clip, core.song.tempo) });
    },
    'bass.write': (a) => {
      const sent = [...(a.notes as BassNote[])].sort((x, y) => x.beat - y.beat);
      const { tempo } = core.song;
      if (a.clipId === undefined) {
        // On a track of its own, read from no guitar: whole bars from `start`.
        const length = Math.ceil(Math.max(...sent.map((n) => n.beat + n.length)) / 4) * 4;
        const notes = fitted(sent, length);
        const file = bassFile({ tempo, sound: a.sound ?? 'both', notes });
        const [trackId, clipId] = [newId('t'), newId('c')];
        edit('Write bass', (s) => {
          newTrack(s, trackId, 'audio', 'BASS');
          track(s, trackId).clips.push(bassClip(clipId, a.start, length, file));
        });
        return { trackId, clipId, file, notes: notes.length };
      }
      const { clip, bass } = writtenBass(a.clipId);
      const late = sent.find((n) => n.beat >= clip.length - 1e-6);
      if (late)
        throw new Error(
          `A note at beat ${late.beat} starts after the clip's end (${clip.length} beats)`,
        );
      const notes = fitted(sent, clip.length);
      const file = bassFile({ ...bass, tempo, notes, sound: a.sound ?? bass.sound });
      edit('Change bass', (s) => {
        const c = clipRef(s, clip.id).clip as AudioClip;
        c.takes.push({ id: newId('k'), file, offset: 0 });
        c.activeTake = c.takes.length - 1;
      });
      return { clipId: clip.id, file, notes: notes.length };
    },
    'sync.check': (a) => {
      if (transport.recording) throw new Error('Stop recording first, then check sync');
      const reference = syncRef(a);
      const clips = core.song.tracks.flatMap((t) =>
        t.kind !== 'audio' || t.id === reference || (a.trackIds && !a.trackIds.includes(t.id))
          ? []
          : t.clips
              .filter((c) => !a.clipIds || a.clipIds.includes(c.id))
              .map((c) => reading(c, t.id, reference)),
      );
      const text = clips
        .map((r) => `${r.name}: ${r.verdict}, ${r.offsetMs.toFixed(1)} ms`)
        .join('\n');
      return { reference, clips, text };
    },
    'sync.fix': (a) => {
      const reference = syncRef(a);
      const moved: { clipId: string; ms: number }[] = [];
      const skipped: { clipId: string; why: string }[] = [];
      const ms = (v: number) => `${Math.abs(v).toFixed(1)} ms ${v >= 0 ? 'late' : 'early'}`;
      // Only against another recording (core sync-defs.ts GRID_FIX_WHY, DRUM_FIX_WHY): against
      // the beats chords read up to 30 ms late, against drum notes up to 15 ms. Nothing moves.
      const rough =
        reference === 'grid'
          ? 'a reading against the grid is rough, chords can read up to 30 ms late: fix it against another recording'
          : track(core.song, reference).kind === 'drums'
            ? 'a reading against drum notes is rough, chords can read up to 15 ms late: fix it against another recording'
            : null;
      if (rough)
        return {
          moved,
          skipped: (a.clipIds as string[]).map((clipId) => ({ clipId, why: rough })),
        };
      // The core's reasons (core/src/commands/sync-defs.ts, audio/sync.ts holdReason).
      for (const id of a.clipIds as string[]) {
        const { clip, track: t } = clipRef(core.song, id);
        if (t.id === reference) {
          skipped.push({ clipId: id, why: `it is on the reference track ${t.name}` });
          continue;
        }
        const r = reading(clip, t.id, reference);
        if (r.verdict === 'in-sync')
          skipped.push({ clipId: id, why: `in sync (${ms(r.offsetMs)}): nothing to move` });
        else if (r.verdict === 'unsure')
          skipped.push({
            clipId: id,
            why: `cannot tell: its notes do not follow the song's grid clearly (confidence ${r.confidence.toFixed(2)}), so it stays`,
          });
        else if (r.verdict === 'drifts')
          skipped.push({
            clipId: id,
            why: `drifts ${Math.abs(r.driftMs)} ms from its start to its end: one move cannot fix both ends (it may be played at another speed, or from another device)`,
          });
        else moved.push({ clipId: id, ms: -r.offsetMs });
      }
      if (moved.length === 0) return { moved, skipped };
      edit((a.clipIds as string[]).length === 1 ? 'Sync clip' : 'Sync clips', (s) => {
        for (const m of moved) clipRef(s, m.clipId).clip.start += ((m.ms / 1000) * s.tempo) / 60;
      });
      return { moved, skipped };
    },
    'effect.add': (a) => {
      const id = newId('fx');
      edit('add effect', (s) => {
        const list = effects(s, a.target);
        const fx = { id, type: a.type as EffectType, on: true, params: defaultParams(a.type) };
        list.splice(typeof a.index === 'number' ? a.index : list.length, 0, fx);
      });
      return { effectId: id };
    },
    'effect.remove': (a) =>
      edit('remove effect', (s) => {
        const list = effects(s, a.target);
        list.splice(
          list.findIndex((e) => e.id === a.effectId),
          1,
        );
      }),
    'effect.set': (a) =>
      edit('effect', (s) => {
        const e = effects(s, a.target).find((x) => x.id === a.effectId);
        if (e) e.params = { ...e.params, ...sanitizeParams(e.type, a.params) };
      }),
    'effect.toggle': (a) =>
      edit('effect on/off', (s) => {
        const e = effects(s, a.target).find((x) => x.id === a.effectId);
        if (e) e.on = a.on;
      }),
    'effect.move': (a) =>
      edit('move effect', (s) => {
        const list = effects(s, a.target);
        const from = list.findIndex((e) => e.id === a.effectId);
        const [e] = list.splice(from, 1);
        if (e) list.splice(a.toIndex, 0, e);
      }),
    'bus.setVolume': (a) =>
      edit('bus volume', (s) => void (s[a.bus as 'reverb' | 'master'].volume = a.db)),
    ...(opts.noPreview ? {} : { 'mix.preview': () => ({}) }),
    // The core refuses loop changes while it records.
    'loop.set': (a) => {
      if (transport.recording) throw new Error('Stop recording before changing the loop');
      session((s) => {
        s.session.loop = { ...s.session.loop, ...a };
      });
    },
    'click.set': (a) => session((s) => void (s.session.click = a.on)),
    'countIn.set': (a) => session((s) => void (s.session.countInBars = a.bars)),
    'transport.play': (a) => {
      transport = { ...transport, playing: true, recording: false, beat: a.from ?? transport.beat };
      tick();
    },
    'transport.record': (a) => {
      takes = 0;
      return startTake(a.from ?? transport.beat);
    },
    // As the core: the take goes, the window hears that it is over, and the next one begins.
    'transport.retake': () => {
      if (takes === 0) throw new Error('Nothing to try again yet: record a take first');
      transport = { ...transport, playing: false, recording: false, countIn: false };
      tick();
      const thrownAway = takes + 3;
      return { ...startTake(recordFrom), from: recordFrom, thrownAway };
    },
    'transport.stop': () => {
      transport = { ...transport, playing: false, recording: false, countIn: false };
      tick();
    },
    'transport.locate': (a) => {
      transport = { ...transport, beat: a.beat };
      core.emit('transport', transport);
    },
    'export.mp3': async (a) => {
      // The engine renders one export at a time; the core passes its refusal on.
      if (exporting)
        throw new Error('The sound engine could not render: an export is already running');
      exporting = true;
      try {
        await new Promise((r) => setTimeout(r, 300));
        await exportGate?.wait;
        return {
          file: '/home/test/Music/KrasiBeats/Guitar-Test/exports/Guitar-Test-2026-01-15.mp3',
          ...measured(a.loudness),
        };
      } finally {
        exporting = false;
      }
    },
    'agent.send': (a) => {
      turns += 1;
      const turnId = `turn-${turns}`;
      const conversationId = a.conversationId ?? 'conv-1';
      const groupId = `agent-${turns}`;
      const script = agentReply(a.text);
      setTimeout(
        () => core.emit('agent', { conversationId, turnId, kind: 'text', text: script.reply }),
        40,
      );
      if (holdTurns) {
        held = { conversationId, turnId };
        return { conversationId, turnId };
      }
      setTimeout(() => {
        core.emit('agent', {
          conversationId,
          turnId,
          kind: 'tool',
          tool: script.tool,
          summary: script.label,
        });
        if (script.apply) edit(`agent: ${a.text}`, script.apply, groupId);
      }, 80);
      setTimeout(
        () =>
          core.emit('agent', {
            conversationId,
            turnId,
            kind: 'done',
            ...(script.apply ? { groupId } : {}),
            ...(script.focus ? { focus: script.focus } : {}),
          }),
        120,
      );
      return { conversationId, turnId };
    },
    // Like the core: a stopped turn ends with a plain `done`.
    'agent.cancel': () => {
      if (held) core.emit('agent', { ...held, kind: 'done' });
      held = null;
      return {};
    },
  };

  /** What the command files beside this one work with (mock-arrange, mock-song, mock-devices). */
  const kit: MockKit = {
    core,
    options: opts,
    edit,
    session,
    switchTo,
    songDir: () => songDir,
    transport: () => transport,
    newId: (prefix) => `${prefix}-${++ids}`,
    held: async (name) => gates.get(name)?.wait,
    reading: () => lastReading,
  };
  Object.assign(
    handlers,
    arrangeHandlers(kit),
    songHandlers(kit),
    deviceHandlers(kit),
    groupHandlers(kit),
    recordHandlers(kit),
  );

  let port = 0;
  let closed = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    // The page keeps calling while the test tears the core down.
    if (closed) {
      res.writeHead(503).end();
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const host = req.headers.host ?? '';
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
        return json(res, 403, { ok: false, error: 'host' });
    }
    if (url.pathname === '/api/events') {
      if (url.searchParams.get('t') !== token) {
        refused(url.searchParams.get('t'));
        return json(res, 401, { ok: false, error: 'token' });
      }
      if (refuse) return json(res, 503, { ok: false, error: 'down' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('retry: 300\n\n');
      send(res, 'hello', { rev: core.rev, engine: engineState(core) });
      // As the core: a window that comes back learns whether a record is still being read.
      send(res, 'reading', lastReading);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/cmd' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${token}`) {
        refused(req.headers.authorization);
        return json(res, 401, { ok: false, error: 'token' });
      }
      const body = JSON.parse(await readBody(req)) as { name: string; args?: Record<string, any> };
      const rec: Received = { name: body.name, args: body.args ?? {} };
      commands.push(rec);
      for (const w of [...waiters]) {
        if (w.name === rec.name && commands.filter((c) => c.name === w.name).length >= w.count) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(rec);
        }
      }
      const fail = failures.get(body.name);
      if (fail !== undefined) {
        failures.delete(body.name);
        return json(res, 400, { ok: false, error: fail });
      }
      const handler = handlers[body.name];
      if (!handler) return json(res, 400, { ok: false, error: `unknown command ${body.name}` });
      try {
        // It waits by itself, after what it refuses at once.
        if (body.name !== 'drums.fromRecord') await gates.get(body.name)?.wait;
        const result = (await handler(rec.args)) ?? {};
        const reply = { ok: true, result, rev: core.rev };
        if (heldReplies) heldReplies.push(() => json(res, 200, reply));
        else json(res, 200, reply);
        return;
      } catch (err) {
        return json(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (url.pathname === '/api/peaks') {
      if (req.headers.authorization !== `Bearer ${token}`)
        return json(res, 401, { ok: false, error: 'token' });
      const file = url.searchParams.get('file') ?? '';
      const owner = core.song.tracks.flatMap((t) =>
        t.clips.flatMap((c) =>
          c.kind === 'audio'
            ? c.takes.filter((k) => k.file === file).map((k) => ({ t, c, k }))
            : [],
        ),
      )[0];
      if (!owner) return json(res, 404, { ok: false, error: 'no such file' });
      const clip = owner.c as AudioClip;
      const seconds = (clip.length * 60) / core.song.tempo + 1;
      const frames = Math.round(seconds * 48000);
      const buckets = Math.ceil(frames / 256);
      const data = Buffer.alloc(buckets * 2);
      const takeIndex = clip.takes.indexOf(owner.k);
      for (let b = 0; b < buckets; b++) {
        const sec = (b * 256) / 48000;
        const beat = clip.start + ((sec - owner.k.offset) * core.song.tempo) / 60;
        const wobble = takeIndex === clip.takes.length - 1 ? 1 : 0.55 + 0.2 * takeIndex;
        const amp = Math.min(1, amplitudeAt(owner.t.id, beat) * wobble);
        const v = Math.round(amp * 127);
        data.writeInt8(-Math.round(v * (0.86 + 0.14 * Math.sin(b))), 2 * b);
        data.writeInt8(v, 2 * b + 1);
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'X-Frames-Per-Peak': '256',
        'X-Sample-Rate': '48000',
        'X-Frames': String(frames),
      });
      res.end(data);
      return;
    }
    // Static screen/dist (no auth, like the real core).
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST)) return json(res, 404, {});
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        // The real core's policy, so every screen test runs under it.
        ...(file.endsWith('.html') ? { 'Content-Security-Policy': SCREEN_CSP } : {}),
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  core.url = `http://127.0.0.1:${port}`;

  let meterTimer: ReturnType<typeof setInterval> | null = null;
  if (opts.meters) {
    const lvl = (f: number) => f * 60 - 60 + 0.5;
    meterTimer = setInterval(() => {
      const tracks: Record<string, [number, number]> = {};
      for (const t of core.song.tracks) {
        const f = t.name === 'VOCALS' ? 0.74 : t.name === 'RHYTHM' ? 0.55 : 0.4;
        tracks[t.id] = [lvl(f), lvl(f) - 1];
      }
      core.emit('meters', {
        inputs: [lvl(0.62), lvl(0.78)],
        tracks,
        reverb: [lvl(0.3), lvl(0.3)],
        master: [lvl(0.82), lvl(0.82)],
      });
    }, 33);
  }

  core.edits = () => commands.filter((c) => !READS.has(c.name));
  core.dropEvents = () => {
    for (const c of clients) c.destroy();
    clients.clear();
  };
  core.refuseEvents = (on) => {
    refuse = on;
  };
  core.failNext = (name, error) => {
    failures.set(name, error);
  };
  core.waitFor = (name, count = 1, timeout = 5000) =>
    new Promise<Received>((resolve, reject) => {
      const have = commands.filter((c) => c.name === name);
      if (have.length >= count) return resolve(have[count - 1] as Received);
      const w = { name, count, resolve };
      waiters.push(w);
      setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) {
          waiters.splice(i, 1);
          const got = commands.map((c) => c.name).join(', ');
          reject(new Error(`no ${name} (#${count}) within ${timeout} ms; got ${got}`));
        }
      }, timeout);
    });
  core.holdAgent = (on) => {
    holdTurns = on;
  };
  core.forgetAgent = () => {
    held = null;
  };
  core.rotateToken = () => {
    oldTokens.add(token);
    token = randomBytes(16).toString('hex');
    core.token = token;
  };
  core.staleTokenUses = () => stale;
  core.holdReplies = (on) => {
    if (on) {
      heldReplies ??= [];
      return;
    }
    const queued = heldReplies ?? [];
    heldReplies = null;
    for (const send of queued) send();
  };
  core.holdExport = (on) => {
    if (on) {
      if (!exportGate) {
        let release = () => {};
        const wait = new Promise<void>((r) => (release = r));
        exportGate = { wait, release };
      }
      return;
    }
    exportGate?.release();
    exportGate = null;
  };
  core.holdCommand = (name, on) => {
    if (on) {
      if (!gates.has(name)) {
        let release = () => {};
        const wait = new Promise<void>((r) => (release = r));
        gates.set(name, { wait, release });
      }
      return;
    }
    gates.get(name)?.release();
    gates.delete(name);
  };
  core.holdSongEvents = (on) => {
    if (on) {
      heldSongs ??= [];
      return;
    }
    const queued = heldSongs ?? [];
    heldSongs = null;
    for (const data of queued) core.emit('song', data);
  };
  core.close = async () => {
    closed = true;
    if (ticker) clearInterval(ticker);
    if (meterTimer) clearInterval(meterTimer);
    for (const c of clients) c.destroy();
    const done = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await done;
  };
  return core;
}
