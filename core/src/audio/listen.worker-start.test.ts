// The hearing queue around its worker: the real worker class, wrapped so
// it can fail to start or never report its exit once on demand, and so the test can count the
// hearing workers alive at a time.
import { describe, expect, it, vi } from 'vitest';
import { hearingsInLine } from './listen.ts';
import { synthGuitar } from './listen-synth.ts';
import { eighths, hear } from './listen-testkit.ts';

const spy = vi.hoisted(() => ({ throwNext: false, hangExit: false, live: 0, most: 0 }));

vi.mock('node:worker_threads', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:worker_threads')>();
  class CountedWorker extends real.Worker {
    constructor(...args: ConstructorParameters<typeof real.Worker>) {
      if (spy.throwNext) {
        spy.throwNext = false;
        throw new Error('no thread could be made');
      }
      super(...args);
      spy.live += 1;
      spy.most = Math.max(spy.most, spy.live);
      this.once('exit', () => {
        spy.live -= 1;
      });
    }

    /** With `hangExit` the thread still stops, but the caller is never told so. */
    override terminate(): Promise<number> {
      const exit = super.terminate();
      if (!spy.hangExit) return exit;
      spy.hangExit = false;
      return new Promise<number>(() => {});
    }
  }
  return { ...real, Worker: CountedWorker };
});

const riff = (midi: number, beats: number) =>
  synthGuitar({ tempo: 120, notes: eighths(midi, 0, beats), beats, drive: 6 });

/** The promise, or a failure after `ms`: a stuck queue never answers at all. */
function within<T>(promise: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms: the queue is stuck`)), ms);
  });
  return Promise.race([promise, stuck]).finally(() => clearTimeout(timer));
}

/** Polls until `ok` holds (a fixed delay was flaky on a busy machine). */
async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 25));
  expect(ok()).toBe(true);
}
const idle = () => {
  const line = hearingsInLine();
  return line.running === 0 && line.waiting === 0 && spy.live === 0;
};

describe('hearing worker', () => {
  // First: a queue left stuck by the next test would hide this one.
  it('the next hearing starts only after the old worker is gone', async () => {
    await until(idle);
    spy.most = 0;
    const first = hear(120, [{ sound: riff(40, 240), start: 0 }]);
    await until(() => hearingsInLine().running === 1);
    const second = hear(120, [{ sound: riff(45, 16), start: 0 }]);
    await until(() => hearingsInLine().waiting === 1);
    const [a, b] = await within(Promise.all([first, second]), 30_000);
    expect([a.data.bars[0]!.root, b.data.bars[0]!.root]).toEqual([40, 45]);
    // Each hearing worker can hold about 115 MB: never two at once.
    expect(spy.most).toBe(1);
  });

  it('a worker that cannot start fails that one hearing; the next one runs', async () => {
    await until(idle);
    spy.throwNext = true;
    await expect(within(hear(120, [{ sound: riff(40, 16), start: 0 }]))).rejects.toThrow(
      /^Hearing failed to start: try again in a moment$/,
    );
    await until(idle);
    const next = await within(hear(120, [{ sound: riff(45, 16), start: 0 }]));
    expect(next.data.bars[0]!.root).toBe(45);
  });

  // Here, not in listen.queue.test.ts: only this file sees the old worker's thread exit, and a
  // 1 ms deadline met while it exits is a wait in line, with other words.
  it('a running hearing past its deadline: "a shorter stretch" only when one was picked', async () => {
    // From the window MAKE DRUMS / MAKE BASS hears the whole track: no stretch to pick.
    await until(idle);
    const whole = hear(120, [{ sound: riff(45, 16), start: 0 }], { timeoutMs: 1 });
    await expect(whole).rejects.toThrow(/^Track GUITAR took too long to hear$/);
    await until(idle);
    const picked = hear(120, [{ sound: riff(45, 16), start: 0 }], {
      start: 0,
      end: 16,
      timeoutMs: 1,
    });
    await expect(picked).rejects.toThrow(/took too long to hear: try a shorter stretch$/);
  });

  it('a worker that never reports its exit holds the line for 5 s at most', async () => {
    await until(idle);
    spy.hangExit = true;
    const first = await within(hear(120, [{ sound: riff(40, 16), start: 0 }]));
    expect(first.data.bars[0]!.root).toBe(40);
    const next = await within(hear(120, [{ sound: riff(45, 16), start: 0 }]), 15_000);
    expect(next.data.bars[0]!.root).toBe(45);
  });
});
