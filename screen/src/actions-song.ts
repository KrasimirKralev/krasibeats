// What the song menu's rows, its panels and their keys do: export, earlier versions, the demo song.
import { shell } from './api/shell.ts';
import { run, server, setUi, toastDone, ui, type SongPanelName } from './api/store.ts';
import type { ExportResult, SongVersion, StemsResult } from './api/song-types.ts';
import {
  exportArgs,
  savedToast,
  type ExportFormat,
  type Loudness,
  type RangeChoice,
} from './interaction/export-panel.ts';
import { whenWords } from './interaction/when.ts';

/**
 * Opens one of the song menu's panels in the menu's place. A result left on the last one goes: a
 * panel that opens is ready for the next export (one still at work shows).
 */
export function openSongPanel(songPanel: SongPanelName): void {
  setUi((s) => ({
    songMenu: false,
    songPanel,
    exportJob: s.exportJob?.status === 'busy' ? s.exportJob : null,
  }));
}

export function closeSongPanel(): void {
  setUi({ songPanel: null });
}

/** The panel's key opens it and closes it again, as Ctrl+K does with the agent. */
export function toggleSongPanel(panel: SongPanelName): void {
  if (ui.get().songPanel === panel) closeSongPanel();
  else openSongPanel(panel);
}

/** SHOW IN FOLDER for a finished export, or undefined where no file manager can be asked. */
export function showExport(job: { file: string; files?: string[] }): (() => void) | undefined {
  const showItem = shell()?.showItem;
  // Of the stems the first one: the file manager then opens their folder, not the one above it.
  return showItem ? () => showItem(job.files?.[0] ?? job.file) : undefined;
}

/**
 * Renders one file (or the stems). It outlives the menu or panel it began in: `shown` says whether
 * that view is still there when it ends, else a toast tells the result. The engine renders one at a
 * time, so a second start meanwhile does nothing.
 */
export async function startExport(
  format: ExportFormat,
  range: Pick<RangeChoice, 'args' | 'label'>,
  loudness: Loudness,
  shown: () => boolean,
): Promise<void> {
  if (ui.get().exportJob?.status === 'busy') return;
  const job = { format, what: range.label };
  setUi({ exportJob: { ...job, status: 'busy', file: '' } });
  const res = await run<ExportResult | StemsResult>(
    `export.${format}`,
    exportArgs(format, range, loudness),
  );
  // A refusal is already a toast (run).
  if (!res) {
    setUi({ exportJob: { ...job, status: 'failed', file: '' } });
    return;
  }
  const { result } = res;
  const saved =
    'folder' in result
      ? { file: result.folder, files: result.files.map((f) => f.file) }
      : { file: result.file, lufs: result.lufs, peakDb: result.peakDb };
  setUi({ exportJob: { ...job, status: 'done', ...saved } });
  if (shown()) return;
  const show = showExport(saved);
  toastDone(
    savedToast({ format, ...saved }),
    show ? { label: 'Show in folder', run: show } : undefined,
  );
}

/**
 * GO BACK TO THIS: the song becomes that version in one undo step, without a question, since the
 * core keeps the state before as a version too. Returns the rev it made, or null when refused.
 */
export async function restoreVersion(version: SongVersion): Promise<number | null> {
  const before = server.get().rev;
  const res = await run('song.restoreVersion', { id: version.id });
  if (!res) return null;
  const when = whenWords(Date.parse(version.at), Date.now());
  // The newest copy is often the song as it is: no step was made, so CTRL+Z would undo another.
  toastDone(
    res.rev === before
      ? `The song already is as it was ${when}`
      : `The song is as it was ${when} · CTRL+Z returns to where you were`,
  );
  return res.rev;
}

/** OPEN THE DEMO SONG: the core makes a new song and opens it; the open one stays as it is. */
export async function openDemo(): Promise<void> {
  await run('song.demo');
}
