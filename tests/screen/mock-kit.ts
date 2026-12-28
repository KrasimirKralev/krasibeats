// What the mock core lends to the files that add commands to it.
import type { Song } from '../../core/src/model/types.ts';
import type { MockCore, MockOptions } from './mock-core.ts';

export interface MockKit {
  core: MockCore;
  options: MockOptions;
  /** One undo step: snapshot, change, broadcast. */
  edit(label: string, fn: (song: Song) => void, group?: string): void;
  /** A change that is saved but never undone (arming, inputs, loop). */
  session(fn: (song: Song) => void): void;
  /** Another song in the window: a fresh history. */
  switchTo(song: Song, dir: string): void;
  songDir(): string;
  transport(): { playing: boolean; recording: boolean; countIn: boolean; beat: number };
  newId(prefix: string): string;
  /** Waits while `holdCommand` keeps this one: for a command that refuses some things before that. */
  held(name: string): Promise<void>;
  /** The last `reading` event: what a window that connects now is told. */
  reading(): unknown;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- arguments arrive as parsed JSON
export type MockHandlers = Record<string, (args: Record<string, any>) => unknown>;
