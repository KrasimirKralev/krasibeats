// Saves 300 ms after the last change, but never later than 2 s after the first unsaved one.

export interface AutosaveOptions {
  save: () => Promise<void>;
  onSaved: (ok: boolean, error?: unknown) => void;
  debounceMs?: number;
  maxDelayMs?: number;
  now?: () => number;
}

export class Autosave {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private firstDirtyAt: number | null = null;
  private dirtyAgain = false;
  private saving: Promise<void> | null = null;
  /** Why the last save failed; null once a save succeeds. */
  private lastError: unknown = null;
  private readonly opts: Required<Omit<AutosaveOptions, 'now'>> & { now: () => number };

  constructor(opts: AutosaveOptions) {
    this.opts = { debounceMs: 300, maxDelayMs: 2000, now: () => Date.now(), ...opts };
  }

  get dirty(): boolean {
    return this.firstDirtyAt !== null;
  }

  markDirty(): void {
    const now = this.opts.now();
    if (this.saving) this.dirtyAgain = true;
    this.firstDirtyAt ??= now;
    const due = Math.min(now + this.opts.debounceMs, this.firstDirtyAt + this.opts.maxDelayMs);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), Math.max(0, due - now));
    this.timer.unref?.();
  }

  private async run(): Promise<void> {
    this.timer = null;
    if (this.saving) {
      // A save is running; go again once it is done.
      this.dirtyAgain = true;
      return;
    }
    if (this.firstDirtyAt === null) return;
    this.firstDirtyAt = null;
    this.dirtyAgain = false;
    this.saving = (async () => {
      try {
        await this.opts.save();
        this.lastError = null;
        this.opts.onSaved(true);
      } catch (error) {
        this.lastError = error ?? new Error('The save failed');
        this.opts.onSaved(false, error);
        // Keep the change pending so the next tick retries.
        this.firstDirtyAt ??= this.opts.now();
      }
    })();
    await this.saving;
    this.saving = null;
    if (this.dirtyAgain || this.firstDirtyAt !== null) {
      this.dirtyAgain = false;
      this.markDirty();
    }
  }

  /**
   * Saves now if anything is unsaved (shutdown, song switch, a landed take). Rejects when that
   * save fails: callers must not act as if the song were on disk. The change stays pending.
   */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.saving) await this.saving;
    if (this.firstDirtyAt !== null || this.dirtyAgain) {
      this.firstDirtyAt ??= this.opts.now();
      await this.run();
    }
    if (this.firstDirtyAt !== null && this.lastError !== null) throw this.lastError;
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
