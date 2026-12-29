// Undo/redo by snapshots of whole songs. Committed songs are never mutated (every command edits a
// clone), so an entry can hold the previous song object itself. The session is never undone.
import { reconcileSession } from '../model/song-factory.ts';
import type { Song, TrackSession } from '../model/types.ts';

interface Entry {
  /** Stays the same through undo and redo. */
  id: number;
  label: string;
  group?: string;
  song: Song;
  /** Session entries of that song's tracks, for tracks the restore brings back. */
  sessions: Record<string, TrackSession>;
}

export interface HistoryView {
  undo: { label: string; group?: string }[];
  redo: { label: string }[];
}

export class UndoManager {
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];
  private readonly groups = new Map<string, { label: string; changed: boolean }>();
  /** Turns that are over: a call of theirs may still be on its way. */
  private readonly ended = new Set<string>();
  private readonly limit: number;
  private lastId = 0;

  constructor(limit = 200) {
    this.limit = limit;
  }

  /** Opens an agent turn: its commands share one undo step labelled `label`. */
  beginGroup(groupId: string, label: string): void {
    this.groups.set(groupId, { label, changed: false });
  }

  /** Closes the turn; true when it changed the song. */
  endGroup(groupId: string): boolean {
    const group = this.groups.get(groupId);
    this.groups.delete(groupId);
    this.ended.add(groupId);
    return group?.changed ?? false;
  }

  isGroupActive(groupId: string): boolean {
    return this.groups.has(groupId);
  }

  hasGroupEnded(groupId: string): boolean {
    return this.ended.has(groupId);
  }

  /** Called with the song as it was before an undoable change. */
  record(before: Song, label: string, groupId?: string): void {
    this.redoStack = [];
    const group = groupId ? this.groups.get(groupId) : undefined;
    if (group && groupId) {
      group.changed = true;
      // Later commands of the same turn merge into the step the turn's first command opened.
      if (this.undoStack[this.undoStack.length - 1]?.group === groupId) return;
      this.push({
        label: group.label,
        group: groupId,
        song: before,
        sessions: before.session.tracks,
      });
      return;
    }
    this.push({ label, song: before, sessions: before.session.tracks });
  }

  private push(entry: Omit<Entry, 'id'>): void {
    this.lastId += 1;
    this.undoStack.push({ id: this.lastId, ...entry });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /** The step that undo takes back next, to know it again later (`before`). */
  get newest(): number | undefined {
    return this.undoStack[this.undoStack.length - 1]?.id;
  }

  /** The song as it was before this step, while the step is the newest one. */
  before(id: number): Song | undefined {
    const newest = this.undoStack[this.undoStack.length - 1];
    return newest?.id === id ? newest.song : undefined;
  }

  undo(current: Song): { song: Song; label: string } | null {
    return this.step(this.undoStack, this.redoStack, current);
  }

  redo(current: Song): { song: Song; label: string } | null {
    return this.step(this.redoStack, this.undoStack, current);
  }

  private step(from: Entry[], to: Entry[], current: Song): { song: Song; label: string } | null {
    const entry = from.pop();
    if (!entry) return null;
    to.push({
      id: entry.id,
      label: entry.label,
      ...(entry.group ? { group: entry.group } : {}),
      song: current,
      sessions: current.session.tracks,
    });
    const song: Song = {
      ...entry.song,
      session: { ...current.session, tracks: { ...current.session.tracks } },
    };
    reconcileSession(song, entry.sessions);
    return { song, label: entry.label };
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): string | undefined {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }

  get redoLabel(): string | undefined {
    return this.redoStack[this.redoStack.length - 1]?.label;
  }

  /** Oldest first; the last element is what undo/redo takes next. */
  history(): HistoryView {
    return {
      undo: this.undoStack.map((e) =>
        e.group ? { label: e.label, group: e.group } : { label: e.label },
      ),
      redo: this.redoStack.map((e) => ({ label: e.label })),
    };
  }

  /** For another song: no step of the one before, and no turn about it goes on. */
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    for (const groupId of [...this.groups.keys()]) this.endGroup(groupId);
  }
}
