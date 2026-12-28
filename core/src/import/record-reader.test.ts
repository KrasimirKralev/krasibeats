// What is kept of a record, what is cleaned up, and what the player reads when it cannot be read.
// The sound goes through the real ffmpeg; the downloader and the network are made up.
import { execFile } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerOf } from '../../test/core-harness.ts';
import { makeTestEnv, waitFor } from '../../test/helpers.ts';
import type { TestEnv } from '../../test/helpers.ts';
import { buildWav, sine } from '../../test/wav-builder.ts';
import type { HeardRecord } from '../audio/drum-finish.ts';
import { BEAT_MODEL, DRUM_MODEL } from '../audio/drum-model.ts';
import type { DrumModelSource, fetchDrumModel } from '../audio/drum-model.ts';
import type { readDrums } from '../audio/drum-read.ts';
import { fileExists, readWavInfo } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { findExecutable } from '../locations.ts';
import { setLogSink } from '../log.ts';
import { findBeats } from '../music/drum-beats.ts';
import { LONGEST_RECORD, RecordReader } from './record-reader.ts';
import type { ReadingState, RecordRequest } from './record-reader.ts';

const VIDEO = 'aBc-_123456';
const FOUR_FOUR = { timeSig: [4, 4] } as const satisfies RecordRequest['count'];

type Hit = HeardRecord['hits'][number];

/** A bar of rock over and over: kick on 1 and 3, snare on 2 and 4, eighths on the hat. */
function rock(seconds: number, bpm: number) {
  const hits: Hit[] = [];
  const add = (time: number, drum: Hit['drum'], curve: number) =>
    hits.push({ time, drum, curve, loud: -12, strength: 0.9 });
  for (let k = 0; (k * 30) / bpm < seconds; k++) {
    const time = 0.3 + (k * 30) / bpm;
    add(time, 'hatClosed', 3);
    if (k % 4 === 0) add(time, 'kick', 0);
    if (k % 4 === 2) add(time, 'snare', 1);
  }
  return hits;
}

let env: TestEnv;
let ffmpeg: string;
let states: (ReadingState | null)[];
/** The sound files the made-up network was given: name, seconds, sample rate. */
let heard: { seconds: number; rate: number; model: string }[];
/** The file of the second network each of them was given. */
let helpers: unknown[];
let reader: RecordReader;

const hear: typeof readDrums = async (file, { model, beatModel, count, onProgress, signal }) => {
  const { frames, sampleRate } = await readWavInfo(file);
  const seconds = frames / sampleRate;
  heard.push({ seconds, rate: sampleRate, model });
  helpers.push(beatModel);
  onProgress?.(0.5);
  signal?.throwIfAborted();
  const hits = rock(seconds, 120);
  const beats = findBeats(hits, seconds, { timeSig: count.timeSig });
  return { hits, seconds, beats, hints: [] };
};

const make = (options: ConstructorParameters<typeof RecordReader>[2] = {}) =>
  new RecordReader(env.configDir, (state) => states.push(state), {
    readDrums: hear,
    fetchModel: async () => {},
    ytdlp: join(env.configDir, 'not-asked'),
    ...options,
  });
const read = (request: Partial<RecordRequest>, by = reader) =>
  by.read({ source: { video: VIDEO }, count: FOUR_FOUR, ...request }, { ffmpeg });
const folders = async () =>
  (await readdir(join(env.configDir, 'drum-reader')).catch(() => [])).filter((n) =>
    n.startsWith('work-'),
  );

async function tone(name: string, seconds: number, rate = 48000): Promise<string> {
  const path = join(env.songsDir, name);
  const x = sine(Math.round(seconds * rate), 440, 0.5, rate);
  await writeFile(path, buildWav({ format: 'int', bits: 16, sampleRate: rate, channels: [x, x] }));
  return path;
}

/** A downloader that hands out `sound` and writes down that it was asked. */
async function downloader(sound: string, before = ''): Promise<string> {
  const path = join(env.configDir, 'yt-dlp');
  const lines = [
    '#!/bin/sh',
    `echo asked >> '${env.configDir}/asked'`,
    before,
    `echo '{"title":"A Song","duration":30,"live_status":"not_live"}'`,
    'echo "part 50"',
    `cp '${sound}' sound.wav`,
    'echo "\\"$PWD/sound.wav\\""',
  ];
  await writeFile(path, lines.join('\n'));
  await chmod(path, 0o755);
  return path;
}

beforeAll(async () => {
  ffmpeg = (await findExecutable('ffmpeg'))!;
  expect(ffmpeg, 'ffmpeg must be installed').toBeTruthy();
});
beforeEach(async () => {
  setLogSink(() => {});
  env = await makeTestEnv('records');
  await mkdir(env.configDir, { recursive: true });
  states = [];
  heard = [];
  helpers = [];
  reader = make();
});
afterEach(async () => {
  await reader.close();
  await env.cleanup();
  setLogSink(null);
});

describe('a sound file', () => {
  it('is read at 44.1 kHz, with its name as the title, and nothing of it stays', async () => {
    const path = await tone('My Record.wav', 16);
    const { title, seconds, hits, bars } = await read({ source: { path } });
    expect({ title, seconds }).toEqual({ title: 'My Record', seconds: 16 });
    expect(hits.length).toBeGreaterThan(60);
    expect(Math.round(bars!.bpm)).toBe(120);
    expect(heard).toEqual([
      { seconds: 16, rate: 44100, model: join(env.configDir, 'drum-reader', 'adtof.pth') },
    ]);
    expect(await folders()).toEqual([]);
    expect(await fileExists(path)).toBe(true);
  });

  it('tells what it does and says when it is over', async () => {
    await read({ source: { path: await tone('a.wav', 3) } });
    expect(states).toEqual([
      { step: 'fetch', part: 0 },
      { step: 'hear', part: 0 },
      { step: 'hear', part: 0.5 },
      null,
    ]);
    expect(reader.state).toBeNull();
  });

  it('can be stopped while ffmpeg decodes it, which ends with it', async () => {
    const [slow, pid] = [join(env.configDir, 'ffmpeg'), join(env.configDir, 'pid')];
    await writeFile(slow, `#!/bin/sh\necho $$ > '${pid}'\nexec sleep 20\n`);
    await chmod(slow, 0o755);
    const source = { path: await tone('a.wav', 3) };
    const reading = answerOf(reader.read({ source, count: FOUR_FOUR }, { ffmpeg: slow }));
    const started = async () => Number(await readFile(pid, 'utf8').catch(() => 0)) > 0;
    await waitFor(started, { what: 'ffmpeg' });
    const asked = Date.now();
    expect(reader.stop()).toBe(true);
    expect(await reading).toBe('Reading the record was stopped');
    expect(Date.now() - asked).toBeLessThan(5000);
    const its = Number(await readFile(pid, 'utf8'));
    expect(() => process.kill(its, 0)).toThrow('ESRCH');
    expect(await folders()).toEqual([]);
  });

  it('can be stopped, too, when it is known from memory', async () => {
    const source = { path: await tone('a.wav', 3) };
    await read({ source });
    const again = answerOf(read({ source }));
    expect(reader.stop()).toBe(true);
    expect(await again).toBe('Reading the record was stopped');
    expect(heard).toHaveLength(1);
  });

  it('can be read in part', async () => {
    const path = await tone('a.wav', 20);
    await read({ source: { path }, start: 5, end: 12 });
    await read({ source: { path }, start: 15 });
    expect(heard.map((h) => h.seconds)).toEqual([7, 5]);
  });

  it('is heard once for every tempo, and again when it has changed', async () => {
    const path = await tone('a.wav', 16);
    const source = { path };
    await read({ source });
    const slow = await read({ source, count: { ...FOUR_FOUR, bpm: 60 } });
    expect(Math.round(slow.bars!.bpm)).toBe(60);
    const three = await read({ source, count: { timeSig: [3, 4] } });
    expect(three.bars!.perBar).toBe(3);
    expect(heard).toHaveLength(1);
    await read({ source, end: 8 });
    expect(heard).toHaveLength(2);
    await utimes(path, new Date(0), new Date(0));
    await read({ source });
    expect(heard).toHaveLength(3);
  });

  it('forgets the one that was not asked for longest', async () => {
    const files = await Promise.all([1, 2, 3, 4, 5].map((n) => tone(`${n}.wav`, 2)));
    for (const path of files.slice(0, 4)) await read({ source: { path } });
    await read({ source: { path: files[0]! } });
    await read({ source: { path: files[4]! } });
    expect(heard).toHaveLength(5);
    await read({ source: { path: files[0]! } });
    expect(heard).toHaveLength(5);
    await read({ source: { path: files[1]! } });
    expect(heard).toHaveLength(6);
  });

  it('plain refusals: no file, a relative path, no sound in it, nearly nothing, too much', async () => {
    const say = (request: Partial<RecordRequest>) => answerOf(read(request));
    const text = join(env.songsDir, 'words.wav');
    await writeFile(text, 'only words');
    const list = join(env.songsDir, 'list.m3u8');
    await writeFile(list, '#EXTM3U\n#EXTINF:5,\nhttp://127.0.0.1:9/a.ts\n');
    expect(await say({ source: { path: join(env.songsDir, 'none.wav') } })).toBe(
      'Could not read none.wav: there is no such file',
    );
    expect(await say({ source: { path: 'a.wav' } })).toBe(
      'Could not read a.wav: its full path is needed',
    );
    expect(await say({ source: { path: env.songsDir } })).toMatch('it is a folder, not a file');
    const pipe = join(env.songsDir, 'pipe');
    await promisify(execFile)('mkfifo', [pipe]);
    expect(await say({ source: { path: pipe } })).toBe('Could not read pipe: it is not a file');
    for (const path of [text, list]) {
      expect(await say({ source: { path } })).toBe(
        'Could not read this record: it is not a sound file, or it is damaged',
      );
    }
    const short = await tone('short.wav', 5);
    expect(await say({ source: { path: short }, start: 4.5 })).toBe(
      'Could not read this record: there is less than a second of sound in it',
    );
    const long = await tone('long.wav', LONGEST_RECORD + 5, 8000);
    const tooLong =
      'Could not read this record: it is longer than 20 minutes. The agent can read a part of it: ' +
      'say where it starts and ends';
    expect(await say({ source: { path: long } })).toBe(tooLong);
    // What is known before is said before anything is fetched.
    states = [];
    expect(await say({ start: 0, end: LONGEST_RECORD + 1 })).toBe(tooLong);
    expect(await say({ start: 10, end: 10.5 })).toBe(
      'Could not read this record: there is less than a second of sound in it',
    );
    expect(states).toEqual([null, null]);
    expect(heard).toEqual([]);
    expect(await folders()).toEqual([]);
    await read({ source: { path: long }, start: 60, end: 64 });
    expect(heard).toHaveLength(1);
    // Bars of 32 beats take a lot of memory: said before they are counted, now and from memory.
    const wide = { timeSig: [32, 4] as const };
    const whole = { source: { path: long }, start: 0, end: LONGEST_RECORD };
    const tooWide =
      'Could not read this record: it is too long for bars of 32/4. The agent can read a part of ' +
      'it: say where it starts and ends';
    expect(await say({ ...whole, count: wide })).toBe(tooWide);
    expect(heard).toHaveLength(1);
    await read(whole);
    expect(await say({ ...whole, count: wide })).toBe(tooWide);
    expect(heard).toHaveLength(2);
  }, 30_000);
});

describe('the weights', () => {
  it('are fetched for both networks', async () => {
    const fetchModel = vi.fn<typeof fetchDrumModel>(async () => {});
    reader = make({ fetchModel });
    await read({ source: { path: await tone('a.wav', 3) } });
    const files = fetchModel.mock.calls.map(([path, source]) => [basename(path), source]);
    expect(new Map(files as [string, DrumModelSource][])).toEqual(
      new Map([
        ['adtof.pth', DRUM_MODEL],
        ['beat-this-small.ckpt', BEAT_MODEL],
      ]),
    );
    expect(helpers).toEqual([join(env.configDir, 'drum-reader', 'beat-this-small.ckpt')]);
  });

  it('of the second one are not missed', async () => {
    const fetchModel: typeof fetchDrumModel = async (_, source) => {
      if (source === BEAT_MODEL) throw new UserError('No internet');
    };
    reader = make({ fetchModel });
    const { bars, withoutHelper } = await read({ source: { path: await tone('a.wav', 16) } });
    expect(Math.round(bars!.bpm)).toBe(120);
    expect(helpers).toEqual([null]);
    expect(withoutHelper).toBe(true);
  });

  it('of the second one give a record another reading, once they are here', async () => {
    let [here, arrive] = [false, () => {}];
    const fetchModel: typeof fetchDrumModel = async (_, source) => {
      if (source === DRUM_MODEL || here) return;
      await new Promise<void>((resolve) => (arrive = resolve));
      here = true;
    };
    reader = make({ fetchModel, patience: [1, 1] });
    const source = { path: await tone('a.wav', 16) };
    expect(await read({ source })).toMatchObject({ withoutHelper: true });
    expect(await read({ source })).toMatchObject({ withoutHelper: true });
    expect(helpers).toEqual([null]);
    arrive();
    await sleep(1);
    expect(await read({ source })).toMatchObject({ withoutHelper: false });
    expect(await read({ source })).toMatchObject({ withoutHelper: false });
    expect(helpers).toEqual([null, join(env.configDir, 'drum-reader', 'beat-this-small.ckpt')]);
  });

  it('of the second one are used when they come while the sound is still on its way', async () => {
    const fetchModel: typeof fetchDrumModel = async (_, source) => {
      if (source === BEAT_MODEL) await sleep(100);
    };
    const ytdlp = await downloader(await tone('a.wav', 3), 'sleep 0.5');
    reader = make({ fetchModel, patience: [1, 1], ytdlp });
    await read({});
    expect(helpers).toEqual([join(env.configDir, 'drum-reader', 'beat-this-small.ckpt')]);
  });

  it('of the second one are waited for again after a stop', async () => {
    const asked = vi.fn();
    let arrive = () => {};
    const fetchModel: typeof fetchDrumModel = async (_, source) => {
      if (source === DRUM_MODEL) return;
      asked();
      await new Promise<void>((resolve) => (arrive = resolve));
    };
    reader = make({ fetchModel, patience: [5000, 1] });
    const source = { path: await tone('a.wav', 3) };
    const first = answerOf(read({ source }));
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    reader.stop();
    expect(await first).toBe('Reading the record was stopped');
    const second = read({ source });
    await sleep(100);
    arrive();
    await second;
    expect(asked).toHaveBeenCalledTimes(1);
    expect(helpers).toEqual([join(env.configDir, 'drum-reader', 'beat-this-small.ckpt')]);
  });

  it('of the second one come down beside the readings: only the first record waits for them', async () => {
    let [asked, here, arrive] = [0, false, () => {}];
    const fetchModel: typeof fetchDrumModel = async (_, source) => {
      if (source === DRUM_MODEL || here) return;
      asked++;
      await new Promise<void>((resolve) => (arrive = resolve));
    };
    reader = make({ fetchModel, patience: [400, 1] });
    const waited = async (name: string) => {
      const source = { path: await tone(name, 3) };
      const started = Date.now();
      await read({ source });
      return Date.now() - started;
    };
    expect(await waited('a.wav')).toBeGreaterThanOrEqual(390);
    expect(await waited('b.wav')).toBeLessThan(390);
    expect(asked).toBe(1);
    here = true;
    arrive();
    await waited('c.wav');
    expect(helpers).toEqual([
      null,
      null,
      join(env.configDir, 'drum-reader', 'beat-this-small.ckpt'),
    ]);
  });

  it('stop coming down when the link cannot be read, or the program closes', async () => {
    const over: string[] = [];
    const fetchModel: typeof fetchDrumModel = (path, _, { signal } = {}) =>
      new Promise((__, reject) => {
        signal!.addEventListener('abort', () => {
          over.push(basename(path));
          reject(signal!.reason as Error);
        });
      });
    const why = 'echo "ERROR: [youtube] x: Private video" >&2; exit 1';
    reader = make({ fetchModel, ytdlp: await downloader('none', why) });
    expect(await answerOf(read({}))).toBe('Could not read this link: the video is private');
    expect(over).toEqual(['adtof.pth']);
    await reader.close();
    expect(over).toEqual(['adtof.pth', 'beat-this-small.ckpt']);
  });

  it.each(['first', 'second'])(
    'can take long, and the %s download can be stopped',
    async (which) => {
      const slow = which === 'first' ? DRUM_MODEL : BEAT_MODEL;
      const asked = vi.fn();
      const fetchModel: typeof fetchDrumModel = (_, source, { signal } = {}) =>
        source === slow
          ? new Promise((__, reject) => {
              asked();
              signal!.addEventListener('abort', () => reject(signal!.reason as Error));
            })
          : Promise.resolve();
      reader = make({ fetchModel });
      const reading = answerOf(read({ source: { path: await tone('a.wav', 3) } }));
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      expect(reader.stop()).toBe(true);
      expect(await reading).toBe('Reading the record was stopped');
      expect(heard).toEqual([]);
      expect(await folders()).toEqual([]);
    },
  );
});

describe('a tempo', () => {
  it('that is not on the record is refused', async () => {
    const source = { path: await tone('a.wav', 16) };
    const at = async (bpm: number) => (await read({ source, count: { ...FOUR_FOUR, bpm } })).bars;
    expect(Math.round((await at(122))!.bpm)).toBe(120);
    expect(Math.round((await at(240))!.bpm)).toBe(240);
    expect(await at(100)).toBeNull();
    expect(await at(140)).toBeNull();
    expect(heard).toHaveLength(1);
  });
});

describe('a link', () => {
  it('is fetched once, and its title is kept', async () => {
    reader = make({ ytdlp: await downloader(await tone('a.wav', 16)) });
    for (const bpm of [undefined, 60]) {
      const { title } = await read({ count: { ...FOUR_FOUR, bpm } });
      expect(title).toBe('A Song');
    }
    expect((await stat(join(env.configDir, 'asked'))).size).toBe('asked\n'.length);
    expect(states.slice(0, 3)).toEqual([
      { step: 'fetch', part: 0 },
      { step: 'fetch', part: 0.5 },
      { step: 'hear', part: 0 },
    ]);
    expect(await folders()).toEqual([]);
  });

  it('says when the drum reader itself cannot be had', async () => {
    const fetchModel = vi.fn(async () => {
      throw new UserError('Could not download the drum reader');
    });
    reader = make({ fetchModel, ytdlp: await downloader(await tone('a.wav', 3), 'sleep 20') });
    const started = Date.now();
    expect(await answerOf(read({}))).toBe('Could not download the drum reader');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await folders()).toEqual([]);
  });

  it('is read one at a time, and can be stopped', async () => {
    reader = make({ ytdlp: await downloader(await tone('a.wav', 3), 'sleep 20') });
    expect(reader.stop()).toBe(false);
    const first = answerOf(read({}));
    await waitFor(() => fileExists(join(env.configDir, 'asked')), { what: 'the download' });
    expect(await answerOf(read({}))).toBe(
      'Another record is being read: wait until it is done, or stop it first',
    );
    expect(reader.stop()).toBe(true);
    expect(await first).toBe('Reading the record was stopped');
    expect(reader.state).toBeNull();
    expect(await folders()).toEqual([]);
    reader = make({ ytdlp: await downloader(await tone('a.wav', 3)) });
    expect(await answerOf(read({}))).toBe('ok');
  });

  it('leaves nothing behind when the program closes, nor after a crash', async () => {
    const left = join(env.configDir, 'drum-reader', 'work-old');
    await mkdir(left, { recursive: true });
    await writeFile(join(left, 'sound.webm'), 'x');
    reader = make({ ytdlp: await downloader(await tone('a.wav', 3), 'sleep 20') });
    const reading = answerOf(read({}));
    await waitFor(() => fileExists(join(env.configDir, 'asked')), { what: 'the download' });
    expect(await folders()).toHaveLength(1);
    expect(await fileExists(left)).toBe(false);
    await reader.close();
    expect(await folders()).toEqual([]);
    expect(await reading).toBe('The program is closing');
  });
});
