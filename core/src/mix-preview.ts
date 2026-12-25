// A control a hand still holds: the engine plays its value before the song has it. The song
// (rev, history, autosave, the `song` event) changes only with the one command of the release.
import { UserError } from './errors.ts';
import { findTrack } from './model/lookup.ts';
import type { Song } from './model/types.ts';

export interface PreviewValues {
  /** Fader of a track or a bus, dB. */
  volume?: number;
  pan?: number;
  /** Reverb send of a track, dB. */
  send?: number;
}

/** A preview nobody refreshes for this long ends (its window died or lost the release). */
export const MIX_PREVIEW_TTL_MS = 3000;

const isBus = (target: string): target is 'reverb' | 'master' =>
  target === 'reverb' || target === 'master';

/** The values a preview can stand in for, or null when the target is not in the song. */
function mixOf(song: Song, target: string): Required<PreviewValues> | null {
  if (isBus(target)) return { volume: song[target].volume, pan: 0, send: 0 };
  const track = song.tracks.find((t) => t.id === target);
  return track ? { volume: track.volume, pan: track.pan, send: track.reverbSend } : null;
}

export class MixPreview {
  private readonly held = new Map<string, PreviewValues>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly ttlMs: number;
  private readonly onExpire: () => void;

  constructor(ttlMs: number, onExpire: () => void) {
    this.ttlMs = ttlMs;
    this.onExpire = onExpire;
  }

  /** Holds `values` for a track or a bus of `song`, on top of what is already held for it. */
  hold(song: Song, target: string, values: PreviewValues): void {
    if (isBus(target)) {
      if (values.pan !== undefined || values.send !== undefined)
        throw new UserError('Only a track has a pan and a reverb send');
    } else findTrack(song, target);
    if (values.volume === undefined && values.pan === undefined && values.send === undefined)
      throw new UserError('Nothing to preview: give a volume, a pan or a send');
    this.held.set(target, { ...this.held.get(target), ...values });
    this.restartTimer();
  }

  /** Lets go of one control; true when it was held. */
  release(target: string): boolean {
    const was = this.held.delete(target);
    if (this.held.size === 0) this.stopTimer();
    return was;
  }

  clear(): void {
    this.held.clear();
    this.stopTimer();
  }

  /**
   * Lets go of every control whose own value differs between two versions of the song: it was
   * just committed or undone (or its track is gone), and a held value on top would hide that.
   * An edit somewhere else leaves a running preview alone.
   */
  dropChanged(before: Song, after: Song): void {
    for (const target of [...this.held.keys()]) {
      const a = mixOf(before, target);
      const b = mixOf(after, target);
      if (!a || !b || a.volume !== b.volume || a.pan !== b.pan || a.send !== b.send)
        this.release(target);
    }
  }

  /** The song as the engine should play it now (the same object when nothing is held). */
  apply(song: Song): Song {
    if (this.held.size === 0) return song;
    const bus = (name: 'reverb' | 'master') => {
      const volume = this.held.get(name)?.volume;
      return volume === undefined ? song[name] : { ...song[name], volume };
    };
    return {
      ...song,
      tracks: song.tracks.map((track) => {
        const v = this.held.get(track.id);
        if (!v) return track;
        return {
          ...track,
          volume: v.volume ?? track.volume,
          pan: v.pan ?? track.pan,
          reverbSend: v.send ?? track.reverbSend,
        };
      }),
      reverb: bus('reverb'),
      master: bus('master'),
    };
  }

  private restartTimer(): void {
    this.stopTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.held.clear();
      this.onExpire();
    }, this.ttlMs);
    // A held control never keeps the core from stopping.
    this.timer.unref();
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
