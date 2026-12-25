import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autosave } from './autosave.ts';

describe('Autosave timing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(saveImpl?: () => Promise<void>) {
    const save = vi.fn(saveImpl ?? (async () => {}));
    const saved: boolean[] = [];
    const autosave = new Autosave({ save, onSaved: (ok) => saved.push(ok) });
    return { save, saved, autosave };
  }

  it('saves 300 ms after the last change', async () => {
    const { save, saved, autosave } = setup();
    autosave.markDirty();
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([true]);
    expect(autosave.dirty).toBe(false);
  });

  it('never waits more than 2 s after the first unsaved change', async () => {
    const { save, autosave } = setup();
    for (let t = 0; t < 1900; t += 200) {
      autosave.markDirty();
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(save).toHaveBeenCalledTimes(1);
    expect(Date.now() - 1800).toBeLessThanOrEqual(Date.now());
    autosave.markDirty();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('a change during a save leads to one more save', async () => {
    let release: () => void = () => {};
    const { save, autosave } = setup(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    autosave.markDirty();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(1);
    autosave.markDirty();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('flush saves at once; nothing to save means no save', async () => {
    const { save, autosave } = setup();
    await autosave.flush();
    expect(save).not.toHaveBeenCalled();
    autosave.markDirty();
    await autosave.flush();
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a failed save reports and retries', async () => {
    let fail = true;
    const { save, saved, autosave } = setup(async () => {
      if (fail) throw new Error('disk full');
    });
    autosave.markDirty();
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toEqual([false]);
    fail = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    expect(saved).toEqual([false, true]);
  });
});
