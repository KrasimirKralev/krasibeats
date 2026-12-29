// Each place where docs/api.md leaves a reading open lives here, once (see
// docs/design-decisions.md).
import type { Beats, Clip, DrumId, Song, Track } from '../../../core/src/model/types.ts';
import { barNumber, barSpan, beatsPerBar } from '../interaction/format.ts';
import type { HistoryResult, RecordedEvent } from './types.ts';

/**
 * `track.move.toIndex` is the track's index after the move (array-move semantics). The screen
 * thinks in insertion slots 0..n between rows, so a slot below the track counts one less.
 */
export function trackMoveIndex(fromIndex: number, slot: number): number {
  return slot > fromIndex ? slot - 1 : slot;
}

/** `history.undo` is oldest-first, so the newest undo step is the last entry. */
export function latestUndoGroup(history: HistoryResult | null): string | undefined {
  if (!history || history.undo.length === 0) return undefined;
  return history.undo[history.undo.length - 1]?.group;
}

/**
 * Where the steps of one agent turn lie: undo takes them back `next`, something newer lies `above`
 * them, or they are `gone` (undone, or so old that the history has dropped them).
 */
export function undoPlace(history: HistoryResult | null, group: string): 'next' | 'above' | 'gone' {
  if (latestUndoGroup(history) === group) return 'next';
  return history?.undo.some((step) => step.group === group) ? 'above' : 'gone';
}

/** `song.get` carries no undo flags; the history lists tell them. */
export function undoFlags(history: HistoryResult): { canUndo: boolean; canRedo: boolean } {
  return { canUndo: history.undo.length > 0, canRedo: history.redo.length > 0 };
}

/**
 * The labels of the steps undo and redo would take next: the newest entry is the last one
 * (oldest first, see `latestUndoGroup`). `song.get` carries none, so after a (re)connect only the
 * history can name them.
 */
export function undoLabels(history: HistoryResult): { undoLabel?: string; redoLabel?: string } {
  return { undoLabel: history.undo.at(-1)?.label, redoLabel: history.redo.at(-1)?.label };
}

/**
 * Agent `text` events are whole assistant text blocks (Claude Code stream-json sends complete
 * messages), so each one becomes its own paragraph.
 */
export function agentParagraphs(previous: readonly string[], text: string): string[] {
  const trimmed = text.trim();
  return trimmed ? [...previous, trimmed] : [...previous];
}

/** `drums.addNote.beat` is from the clip start, like `DrumNote.beat` in song.json. */
export function addNoteArgs(
  clipId: string,
  col: number,
  step: Beats,
  drum: DrumId,
  velocity: number,
) {
  return { clipId, beat: col * step, drum, velocity };
}

export interface ClipboardTrack {
  /** Row offset from the first copied track. */
  row: number;
  /** The track it was copied from. */
  trackId: string;
  /** None when the copied stretch of time was empty there. */
  clips: Clip[];
}

/**
 * The track each copied row is pasted onto. With one of the copy's own tracks chosen it goes back
 * onto those: the click before a paste says when, and has to land on one of them. Else it goes from
 * the chosen track down. All of it or nothing (null): half of a copy would pass for the whole.
 */
export function pasteTargets(
  copied: readonly ClipboardTrack[],
  tracks: readonly Pick<Track, 'id' | 'kind'>[],
  chosenId: string,
): { trackId: string; clips: Clip[] }[] | null {
  const rows = copied.filter((r) => r.clips.length > 0);
  const top = rows[0];
  if (!top) return null;
  const onto = (trackOf: (row: ClipboardTrack) => Pick<Track, 'id' | 'kind'> | undefined) => {
    const out: { trackId: string; clips: Clip[] }[] = [];
    for (const row of rows) {
      const track = trackOf(row);
      if (!track || row.clips.some((c) => c.kind !== track.kind)) return null;
      out.push({ trackId: track.id, clips: row.clips });
    }
    return out;
  };
  // One of them gone: its part must not land on the track that took its place.
  if (copied.some((r) => r.trackId === chosenId))
    return onto((r) => tracks.find((t) => t.id === r.trackId));
  // A copy from one track goes where it was told to: the core says why when it cannot.
  if (rows.length === 1) return [{ trackId: chosenId, clips: top.clips }];
  const first = tracks.findIndex((t) => t.id === chosenId) - top.row;
  return onto((r) => tracks[first + r.row]);
}

/** No play-range command exists: Space on a time selection plays from its start. */
export function playSelectionArgs(sel: { start: Beats }): { from: Beats } {
  return { from: sel.start };
}

/** A recording starts at the cursor, or at the loop start while the loop is on. */
export function recordArgs(
  cursor: Beats,
  loop: { on: boolean; start: Beats; end: Beats },
): { from: Beats } {
  return { from: loop.on && loop.end > loop.start ? loop.start : cursor };
}

/**
 * EXPORT MP3 renders the time selection, else the loop while it is on, else the whole
 * song; `label` says which, in bars, for the menu.
 */
export function exportRange(
  selection: { start: Beats; end: Beats } | null,
  loop: { on: boolean; start: Beats; end: Beats },
  timeSig: readonly [number, number],
): { args: { start?: Beats; end?: Beats }; label: string } {
  const bars = (start: Beats, end: Beats) => barSpan(start, end, timeSig);
  if (selection && selection.end > selection.start) {
    const { start, end } = selection;
    return { args: { start, end }, label: `the selection (${bars(start, end)})` };
  }
  if (loop.on && loop.end > loop.start) {
    const { start, end } = loop;
    return { args: { start, end }, label: `the loop (${bars(start, end)})` };
  }
  return { args: {}, label: 'the whole song' };
}

/**
 * LOOP / L: loop the selection (time range or selected clips) and turn it on, or turn the loop
 * off when it already plays exactly that; with none, toggle the loop; with no loop yet, loop the
 * 4 bars from the bar under the cursor.
 */
export function loopArgs(
  span: { start: Beats; end: Beats } | null,
  loop: { on: boolean; start: Beats; end: Beats },
  cursor: Beats,
  timeSig: readonly [number, number],
): { on: boolean; start?: Beats; end?: Beats } {
  if (span && span.end > span.start) {
    const same = Math.abs(span.start - loop.start) < 1e-9 && Math.abs(span.end - loop.end) < 1e-9;
    return loop.on && same ? { on: false } : { on: true, start: span.start, end: span.end };
  }
  if (loop.end > loop.start) return { on: !loop.on };
  const bar = beatsPerBar(timeSig);
  const start = (barNumber(cursor, timeSig) - 1) * bar;
  return { on: true, start, end: start + 4 * bar };
}

/** `saved.at` may come as epoch ms or an ISO string. */
export function savedAtMs(at: number | string): number {
  if (typeof at === 'number') return at;
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

/** The core's read-only "look at the song" tool: not something the reply did. */
export const READ_TOOL = 'song_summary';

/** Tools that only read (their command has `undo: 'none'`): no "did" for them. */
const READ_TOOLS = new Set([
  READ_TOOL,
  'song.get',
  'history',
  'analysis.listen',
  'analysis.noiseFloor',
  'drums.notes',
  'bass.notes',
  'sync.check',
]);
const isReadTool = (tool: string | undefined) =>
  !!tool && (READ_TOOLS.has(tool) || READ_TOOLS.has(tool.replace(/^([a-z]+)_/, '$1.')));

/**
 * What a finished reply did, for the line under it: the `done` summary when the core sends one,
 * else the labels of the steps it took (the core's `done` carries only groupId and focus).
 */
export function agentDid(
  summary: string | undefined,
  items: readonly { kind: string; tool?: string; summary?: string }[],
): string | undefined {
  if (summary) return summary;
  const steps: string[] = [];
  for (const item of items) {
    if (item.kind !== 'tool' || isReadTool(item.tool)) continue;
    const label = item.summary ?? item.tool;
    if (label && !steps.includes(label)) steps.push(label);
  }
  return steps.length ? steps.join(' · ') : undefined;
}

/**
 * The core names a take's file `audio/<track>-take-<n>-<stamp>.<ext>` (`takeFileName` in
 * core/src/model/recording.ts), and the API names a take only by its number: a clip on the track
 * holding a take with that mark means take n has landed there (also when it stacked onto a clip
 * that was already there). MIDI takes have no file; `recorded` tells those.
 */
export function takeLanded(song: Song, trackId: string, takeNumber: number): boolean {
  const mark = `-take-${takeNumber}-`;
  const track = song.tracks.find((t) => t.id === trackId);
  return !!track?.clips.some(
    (c) => c.kind === 'audio' && c.takes.some((k) => k.file.includes(mark)),
  );
}

/** The one line a take that recorded nothing gets: nobody must believe a take is there. */
export function recordedNotice(e: RecordedEvent): string | null {
  if (!e.nothing) return null;
  const take = e.takeNumber === undefined ? 'The take' : `Take ${e.takeNumber}`;
  return e.nothing === 'count-in'
    ? `${take} stopped in the count-in: nothing recorded`
    : `${take} recorded nothing`;
}

/**
 * `drums.fromTrack` / `bass.fromTrack` refuse a target span that already holds clips with a 400
 * "naming the bars" (docs/api.md), unless `replace: true`. The contract fixes no
 * wording and no code, so this reads the sentence: a refusal that names bars ("bars 17-36",
 * "bar 5") and says they are taken (already, hold, occupied, taken, in the way, replace). Any
 * other refusal is shown as it is.
 */
/** The track a taken-span refusal names ("DRUMS already has clips in …"), or null. */
export function takenBy(message: string): string | null {
  return /^(.+?) already has clips in\b/.exec(message.trim())?.[1]?.trim() || null;
}

export function spanTaken(message: string): { first: number; last: number } | null {
  // Every stretch it names ("bars 5-8, bar 12"): replace: true cuts the whole span, so the
  // question names it from the first taken bar to the last.
  const found = [...message.matchAll(/\bbars?\s*\(?\s*(\d+)(?:\s*[-–]\s*(\d+))?/gi)];
  if (found.length === 0) return null;
  if (!/\b(already|hold|holds|holding|occupied|taken|in the way|replace)\b/i.test(message))
    return null;
  const first = Math.min(...found.map((m) => Number(m[1])));
  const last = Math.max(...found.map((m) => Number(m[2] ?? m[1])));
  return { first, last };
}
