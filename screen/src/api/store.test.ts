import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Preview } from '../interaction/drag.ts';

// The core's answer to the drop, given when the test says so.
const core = vi.hoisted(() => ({
  answer: (_rev: number) => {},
  refuse: (_why: string) => {},
}));
vi.mock('./client.ts', () => {
  class ApiError extends Error {}
  return {
    ApiError,
    call: () =>
      new Promise((resolve, reject) => {
        core.answer = (rev) => resolve({ result: {}, rev });
        core.refuse = (why) => reject(new ApiError(why));
      }),
  };
});

const MOVE: Preview = { kind: 'move', clipIds: ['c1'], delta: 4, toTrackId: null };

describe('the clips picked one by one', () => {
  it('are forgotten when clips are chosen in another way, and by nothing else', async () => {
    vi.resetModules();
    const { setUi, ui } = await import('./store.ts');
    const both = ['a', 'b'];
    setUi({ selectedClips: both, picked: both });
    setUi({ cursor: 4 });
    setUi(() => ({ snap: false }));
    expect(ui.get().picked).toEqual(both);
    // Ctrl+A in a song with these two: the same clips, but not by hand.
    setUi({ selectedClips: ['a', 'b'] });
    expect(ui.get().picked).toBeNull();
    setUi({ selectedClips: both, picked: both });
    setUi(() => ({ selectedClips: [] }));
    expect(ui.get().picked).toBeNull();
  });
});

describe('a dropped clip until the song shows it', () => {
  let store: typeof import('./store.ts');

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    store = await import('./store.ts');
    store.server.set((s) => ({ ...s, rev: 7 }));
    void store.commitPreview(MOVE, 'clip.move', {});
  });
  afterEach(() => vi.useRealTimers());

  const shown = () => store.ui.get().pending.map((p) => p.preview);

  it('stays where it was dropped when the song event comes late', async () => {
    core.answer(8);
    await vi.advanceTimersByTimeAsync(3000);
    expect(shown()).toEqual([MOVE]);
    store.server.set((s) => ({ ...s, rev: 8 }));
    expect(shown()).toEqual([]);
  });

  it('is not in doubt before the core has answered, however long that takes', async () => {
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown()).toEqual([MOVE]);
    core.answer(8);
    await vi.advanceTimersByTimeAsync(9000);
    expect(shown()).toEqual([MOVE]);
  });

  it('goes at last when the song never shows it', async () => {
    core.answer(8);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(shown()).toEqual([]);
  });

  it('goes at once when the core refuses it', async () => {
    core.refuse('Stop recording first');
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toEqual([]);
    expect(store.ui.get().toasts.map((t) => t.text)).toEqual(['Stop recording first']);
  });
});
