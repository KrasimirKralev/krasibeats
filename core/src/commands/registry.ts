// The one command table (docs/api.md): name, argument spec, undo kind, label, run.
// HTTP, `kb call` and `kb mcp` all go through it.
import type { Core } from '../core.ts';
import type { Song } from '../model/types.ts';
import { APP_COMMANDS } from './app-defs.ts';
import { CLIP_COMMANDS } from './clip-defs.ts';
import { DEVICE_COMMANDS } from './device-defs.ts';
import { EXPORT_COMMANDS } from './export-defs.ts';
import { GROUP_COMMANDS } from './group-defs.ts';
import { IMPORT_COMMANDS } from './import-defs.ts';
import { LISTEN_COMMANDS } from './listen-defs.ts';
import { MIX_COMMANDS } from './mix-defs.ts';
import { PARTS_COMMANDS } from './parts-defs.ts';
import { RUNTIME_COMMANDS } from './runtime-defs.ts';
import { SONG_COMMANDS } from './song-defs.ts';
import { SYNC_COMMANDS } from './sync-defs.ts';
import type { Infer, ObjectSpec } from './validate.ts';
import { VERSION_COMMANDS } from './version-defs.ts';

/** yes = one undo step; session = saved but never undone; none = no song change of its own. */
export type UndoKind = 'yes' | 'session' | 'none';

export interface CommandContext {
  /** Edits get a private copy to change; other commands see the current song (read only). */
  song: Song;
  songDir: string;
  core: Core;
  /** The agent turn this command belongs to (X-KB-Group). */
  group?: string;
  /** It carried X-KB-Group: an agent sent it, also when its turn has already ended. */
  agent?: boolean;
}

export interface CommandDef<S extends ObjectSpec = ObjectSpec> {
  name: string;
  /** Plain words for the agent's tool list. */
  description: string;
  args: S;
  undo: UndoKind;
  /** The undo step's label ("Move clip", "Split"). */
  label?: string | ((args: Infer<S>) => string);
  /** Offered to the agent as an MCP tool (default true). */
  tool?: boolean;
  /** Non-edits that may run beside the queue (read-only or long work that must not block). */
  unqueued?: boolean;
  /**
   * For long work a second click must not do twice: the same call, arguments and all, is refused
   * with these words at once while the first one still waits or runs.
   */
  alreadyRunning?: string;
  run(ctx: CommandContext, args: Infer<S>): unknown;
}

/** Keeps each definition's own argument type while storing them in one table. */
export function defineCommand<S extends ObjectSpec>(def: CommandDef<S>): CommandDef {
  return def as unknown as CommandDef;
}

export const COMMANDS: ReadonlyMap<string, CommandDef> = new Map(
  [
    ...SONG_COMMANDS,
    ...GROUP_COMMANDS,
    ...CLIP_COMMANDS,
    ...RUNTIME_COMMANDS,
    ...LISTEN_COMMANDS,
    ...PARTS_COMMANDS,
    ...SYNC_COMMANDS,
    ...MIX_COMMANDS,
    ...DEVICE_COMMANDS,
    ...APP_COMMANDS,
    ...VERSION_COMMANDS,
    ...IMPORT_COMMANDS,
    ...EXPORT_COMMANDS,
  ].map((def) => [def.name, def]),
);

export function labelFor(def: CommandDef, args: unknown): string {
  if (typeof def.label === 'function') return def.label(args as never);
  return def.label ?? def.name;
}
