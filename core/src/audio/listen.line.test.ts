// The hearing's line around a worker the test drives by hand: what a caller hears when the time
// went waiting, and that a place in the line is free as soon as the hearing before is answered.
// The clock is the test's own, so nothing here waits for real.
import { utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildListen } from '../../test/listen-builders.ts';
import { hearingsInLine, listen, stopHearing } from './listen.ts';
import { makeSong } from './listen-testkit.ts';
import type { Made } from './listen-testkit.ts';

interface MadeWorker {
  /** The hearing's answer. */
  answer(): void;
  /** The thread's end, which can come a while after its answer. */
  leave(): void;
}

const threads = vi.hoisted(() => ({ made: [] as MadeWorker[], leaveAtOnce: true }));

vi.mock('node:worker_threads', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  class HandWorker extends EventEmitter implements MadeWorker {
    #gone: Promise<number>;
    leave: () => void = () => {};
    constructor() {
      super();
      this.#gone = new Promise((resolve) => {
        this.leave = () => resolve(0);
      });
      threads.made.push(this);
    }
    postMessage() {}
    terminate(): Promise<number> {
      if (threads.leaveAtOnce) this.leave();
      return this.#gone;
    }
    answer(): void {
      this.emit('message', { ok: true, data: buildListen([{ level: 'medium', root: 40 }]) });
    }
  }
  return { ...real, Worker: HandWorker };
});

const ANOTHER_RAN = 'Another hearing ran first and the time ran out: try again in a moment';
const LIMIT_MS = 20_000;

/** Lets everything that is ready run; setImmediate stays real while the clock is made. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Up to 20 s of the real clock: a busy disk may take a while to say that a file has changed. */
async function until(ok: () => boolean) {
  const end = process.hrtime.bigint() + 20_000_000_000n;
  while (!ok() && process.hrtime.bigint() < end) await turn();
  expect(ok()).toBe(true);
}
const line = () => {
  const { running, waiting } = hearingsInLine();
  return `${running} runs, ${waiting} wait`;
};

let made: Made;
const hearing = (timeoutMs?: number) =>
  listen({ song: made.song, songDir: made.songDir, trackId: made.trackId, timeoutMs });
/** The hearing's end as a word, so a refusal is never left unhandled while the test goes on. */
const outcome = (timeoutMs?: number) =>
  hearing(timeoutMs).then(
    () => 'heard',
    (error: Error) => error.message,
  );

beforeAll(async () => {
  made = await makeSong(120, [{ sound: new Float32Array(4800).fill(0.1), start: 0, length: 4 }]);
});
afterAll(() => made.cleanup());
beforeEach(() => {
  threads.made = [];
  threads.leaveAtOnce = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
});
afterEach(async () => {
  stopHearing();
  for (const worker of threads.made) worker.leave();
  await until(() => line() === '0 runs, 0 wait');
  vi.useRealTimers();
});

describe('the time limit covers the wait in line, and its words name the cause', () => {
  it('most of the time went waiting: another hearing ran first, the track is not blamed', async () => {
    const first = outcome();
    await until(() => threads.made.length === 1);
    const second = outcome(LIMIT_MS);
    await until(() => line() === '1 runs, 1 wait');
    await vi.advanceTimersByTimeAsync(14_000);
    threads.made[0]!.answer();
    await until(() => threads.made.length === 2);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await first).toBe('heard');
    expect(await second).toBe(ANOTHER_RAN);
  });

  it('most of the time went hearing this track: its own words stay', async () => {
    const first = outcome();
    await until(() => threads.made.length === 1);
    const second = outcome(LIMIT_MS);
    await until(() => line() === '1 runs, 1 wait');
    await vi.advanceTimersByTimeAsync(2_000);
    threads.made[0]!.answer();
    await until(() => threads.made.length === 2);
    await vi.advanceTimersByTimeAsync(18_000);
    expect(await first).toBe('heard');
    expect(await second).toBe('Track GUITAR took too long to hear');
  });
});

describe('a recording read note by note is heard once', () => {
  const read = (more = {}) =>
    listen({ song: made.song, songDir: made.songDir, trackId: made.trackId, riff: true, ...more });
  /** What `ask` gives, and how many workers it took. */
  const cost = async (ask: () => Promise<{ data: { start: number } }>) => {
    const before = threads.made.length;
    let known = false;
    const heard = ask().finally(() => {
      known = true;
    });
    await until(() => known || threads.made.length > before);
    threads.made[before]?.answer();
    const { data } = await heard;
    await until(() => line() === '0 runs, 0 wait');
    return { data, workers: threads.made.length - before };
  };

  it('until the song or the file is another one; nobody can change what is kept', async () => {
    const first = await cost(read);
    expect(first.workers).toBe(1);
    first.data.start = 99;
    const again = await cost(read);
    expect(again.workers).toBe(0);
    expect(again.data.start).toBe(0);
    // A stretch, another tempo, and a file changed behind the program's back are new questions.
    expect((await cost(() => read({ end: 2 }))).workers).toBe(1);
    const { tempo } = made.song;
    made.song.tempo = 90;
    expect((await cost(read)).workers).toBe(1);
    made.song.tempo = tempo;
    const take = made.song.tracks[0]!.clips[0]!;
    const file = join(made.songDir, take.kind === 'audio' ? take.takes[0]!.file : '');
    await cost(read);
    expect((await cost(read)).workers).toBe(0);
    await utimes(file, new Date(2026, 0, 1), new Date(2026, 0, 1));
    expect((await cost(read)).workers).toBe(1);
    // Put back with its old time, as a backup does; the clock of a folder ticks every few ms.
    await sleep(30);
    await utimes(file, new Date(2026, 0, 1), new Date(2026, 0, 1));
    expect((await cost(read)).workers).toBe(1);
  });

  it('without its notes it is heard each time, as before', async () => {
    expect((await cost(() => hearing() as never)).workers).toBe(1);
    expect((await cost(() => hearing() as never)).workers).toBe(1);
  });
});

describe('a place in the line is free as soon as the hearing before is answered', () => {
  it('while the old thread still exits a new hearing may wait; the order stays', async () => {
    threads.leaveAtOnce = false;
    const heard: string[] = [];
    const named = async (name: string) => {
      const word = await outcome();
      heard.push(`${name}: ${word}`);
    };
    const all = [named('first')];
    await until(() => threads.made.length === 1);
    for (const name of ['second', 'third']) {
      all.push(named(name));
      await until(() => line() === `1 runs, ${name === 'second' ? 1 : 2} wait`);
    }
    threads.made[0]!.answer();
    await until(() => heard.length === 1);
    // Its thread is still there: the next one may not start, but it has left the two waiting places.
    all.push(named('fourth'));
    await until(() => line() === '0 runs, 3 wait' || heard.length === 2);
    expect(heard).toEqual(['first: heard']);
    expect(threads.made).toHaveLength(1);
    // The line is still bounded: two wait behind the one that starts next.
    expect(await outcome()).toBe('Two hearings are already waiting: try again in a moment');
    threads.leaveAtOnce = true;
    threads.made[0]!.leave();
    for (let i = 1; i < 4; i += 1) {
      await until(() => threads.made.length === i + 1);
      threads.made[i]!.answer();
    }
    await Promise.all(all);
    expect(heard).toEqual(['first', 'second', 'third', 'fourth'].map((n) => `${n}: heard`));
  });

  it('the one about to start leaves at its limit, and stopping the hearing ends it too', async () => {
    threads.leaveAtOnce = false;
    const first = outcome();
    await until(() => threads.made.length === 1);
    const late = outcome(1_000);
    await until(() => line() === '1 runs, 1 wait');
    const after = outcome();
    await until(() => line() === '1 runs, 2 wait');
    threads.made[0]!.answer();
    expect(await first).toBe('heard');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await late).toBe('Another hearing is still running: try again in a moment');
    expect(line()).toBe('0 runs, 1 wait');
    stopHearing();
    expect(await after).toBe('The hearing was stopped');
    expect(line()).toBe('0 runs, 0 wait');
    expect(threads.made).toHaveLength(1);
  });
});
