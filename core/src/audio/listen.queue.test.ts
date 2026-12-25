// The hearing's queue: a hearing asked from inside a queued command is bounded by a deadline that
// covers its wait and its work (its words name the cause), a fourth hearing is refused while two
// wait, and stopping the hearing ends the running worker.
import { describe, expect, it } from 'vitest';
import { hearingsInLine, stopHearing } from './listen.ts';
import { synthGuitar } from './listen-synth.ts';
import { eighths, hear } from './listen-testkit.ts';

const riff = (midi: number, beats: number) =>
  synthGuitar({ tempo: 120, notes: eighths(midi, 0, beats), beats, drive: 6 });

/** Polls the line until `ok` holds (a fixed delay was flaky on a busy machine). */
async function lineUntil(ok: (line: { running: number; waiting: number }) => boolean) {
  for (let i = 0; i < 200 && !ok(hearingsInLine()); i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  expect(ok(hearingsInLine())).toBe(true);
}

describe('hearing queue', () => {
  it('a hearing still in line at its deadline says another one runs; the one before answers', async () => {
    await lineUntil((l) => l.running === 0 && l.waiting === 0);
    const first = hear(120, [{ sound: riff(40, 240), start: 0 }]);
    await lineUntil((l) => l.running === 1);
    // Its own stretch had nothing to do with it: no advice to hear a shorter one.
    const late = hear(120, [{ sound: riff(45, 16), start: 0 }], { timeoutMs: 1 });
    await expect(late).rejects.toThrow(/^Another hearing is still running: try again in a moment$/);
    expect((await first).data.bars[0]!.root).toBe(40);
  });

  // A running hearing past its deadline: listen.worker-start.test.ts (it sees the old thread go).

  it('a fourth hearing is refused while two are waiting', async () => {
    const all = await Promise.allSettled(
      [40, 45, 43, 47].map((midi) => hear(120, [{ sound: riff(midi, 48), start: 0 }])),
    );
    const refused = all.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(String((refused[0] as PromiseRejectedResult).reason.message)).toBe(
      'Two hearings are already waiting: try again in a moment',
    );
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
  });

  it('stopping the hearing ends the running and the waiting ones at once', async () => {
    const running = hear(120, [{ sound: riff(40, 240), start: 0 }]);
    const waiting = hear(120, [{ sound: riff(45, 16), start: 0 }]);
    // Wait until one runs and one waits: a fixed delay was flaky on a busy machine.
    for (let i = 0; i < 200; i += 1) {
      const line = hearingsInLine();
      if (line.running === 1 && line.waiting === 1) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(hearingsInLine()).toEqual({ running: 1, waiting: 1 });
    // Both handlers are on before the stop, so neither rejection is left unhandled for a tick.
    const ends = [running, waiting].map((h) =>
      expect(h).rejects.toThrow('The hearing was stopped'),
    );
    const t0 = Date.now();
    stopHearing();
    await Promise.all(ends);
    expect(Date.now() - t0).toBeLessThan(1000);
    // The queue works again afterwards.
    expect((await hear(120, [{ sound: riff(43, 16), start: 0 }])).data.bars[0]!.root).toBe(43);
  });
});
