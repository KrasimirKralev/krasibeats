// The number work runs off the core's main loop. Pass mark: a 10 ms timer on the main thread
// never waits more than 150 ms while a minute of audio is heard (the core serves meters at 30 Hz,
// one frame every 33 ms; 150 ms leaves room for the test machine's own load at idle priority).
import { describe, expect, it, vi } from 'vitest';
import { hearingsInLine } from './listen.ts';
import { synthGuitar } from './listen-synth.ts';
import { eighths, hear } from './listen-testkit.ts';

/** Hearing workers whose thread is alive, and the most there were at one time. */
const threads = vi.hoisted(() => ({ live: 0, most: 0 }));

vi.mock('node:worker_threads', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:worker_threads')>();
  class CountedWorker extends real.Worker {
    constructor(...args: ConstructorParameters<typeof real.Worker>) {
      super(...args);
      threads.live += 1;
      threads.most = Math.max(threads.most, threads.live);
      this.once('exit', () => (threads.live -= 1));
    }
  }
  return { ...real, Worker: CountedWorker };
});

describe('worker', () => {
  it('keeps the main loop free while it hears a minute of audio', async () => {
    const tempo = 120;
    const sound = synthGuitar({ tempo, notes: eighths([40, 47], 0, 120), beats: 120, drive: 8 });
    let last = Date.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks++;
    }, 10);
    const t0 = Date.now();
    try {
      const { data } = await hear(tempo, [{ sound, start: 0 }]);
      expect(data.bars).toHaveLength(30);
    } finally {
      clearInterval(timer);
    }
    const ms = Date.now() - t0;
    console.log(
      `listen: 60 s of audio in ${ms} ms, main loop max gap ${maxGap} ms, ${ticks} ticks`,
    );
    expect(maxGap).toBeLessThan(150);
  });

  it('answers two requests made at once (they queue)', async () => {
    const tempo = 120;
    const a = synthGuitar({ tempo, notes: eighths(40, 0, 16), beats: 16, drive: 6 });
    const b = synthGuitar({ tempo, notes: eighths(45, 0, 16), beats: 16, drive: 6 });
    // See the line itself, so the test fails if the queue goes (both would run).
    const seen: string[] = [];
    const watch = setInterval(() => {
      const { running, waiting } = hearingsInLine();
      seen.push(`${running}+${waiting}`);
    }, 5);
    threads.most = threads.live;
    const [ra, rb] = await Promise.all([
      hear(tempo, [{ sound: a, start: 0 }]),
      hear(tempo, [{ sound: b, start: 0 }]),
    ]).finally(() => clearInterval(watch));
    expect(ra.data.bars[0]!.root).toBe(40);
    expect(rb.data.bars[0]!.root).toBe(45);
    // `running` is 0 or 1 by the way it is made, so it cannot show two at work: the
    // threads themselves are counted.
    expect(threads.most).toBe(1);
    expect(seen).toContain('1+1');
  });
});
