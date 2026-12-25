import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPreview } from './preview.ts';

const sent = vi.hoisted(() => [] as unknown[]);
vi.mock('./client.ts', () => ({
  call: (_name: string, args: { volume?: number; clear?: boolean }) => {
    sent.push(args.clear ? 'clear' : args.volume);
    return Promise.resolve({ result: {}, rev: 1 });
  },
}));

describe('a preview line behind another one', () => {
  beforeEach(() => {
    sent.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('is heard only once the line before it has let go', async () => {
    let letGo = () => {};
    const line = startPreview(
      { target: 't1', kind: 'volume' },
      new Promise<void>((r) => (letGo = r)),
    );
    line.push(-3);
    line.push(-4);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([]);
    letGo();
    await vi.advanceTimersByTimeAsync(50);
    // The newest value only: the older one was never worth sending.
    expect(sent).toEqual([-4]);
    await line.clear();
    expect(sent).toEqual([-4, 'clear']);
  });

  // The release before it waits for its command, and a long edit can hold the core's queue for
  // many seconds: the hand on the fader must still be heard.
  it('does not wait for ever: a busy core must not make the drag silent', async () => {
    const line = startPreview({ target: 't1', kind: 'volume' }, new Promise<void>(() => {}));
    line.push(-3);
    await vi.advanceTimersByTimeAsync(1900);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toContain(-3);
    line.push(-5);
    await vi.advanceTimersByTimeAsync(50);
    expect(sent.at(-1)).toBe(-5);
    void line.end();
  });
});
