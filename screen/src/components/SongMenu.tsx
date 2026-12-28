import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { Song } from '../../../core/src/model/types.ts';
import { importAudio } from '../actions-arrange.ts';
import { openAudioPanel } from '../actions-devices.ts';
import { openRecord } from '../actions-record.ts';
import { openSongPanel, showExport, startExport } from '../actions-song.ts';
import { appInfo, readAppInfo } from '../api/app-info.ts';
import { exportRange } from '../api/contract.ts';
import { run, server, setUi, ui, useStore } from '../api/store.ts';
import { loudnessLine } from '../interaction/export-panel.ts';
import { counted } from '../interaction/format.ts';
import { shortcuts } from '../interaction/keys.ts';
import { isRange } from '../interaction/selection.ts';
import { whenWords } from '../interaction/when.ts';
import { shell } from '../api/shell.ts';
import { PathText } from './PathText.tsx';
import type { ImportResult, SongListResult } from '../api/types.ts';

type Mode = 'menu' | 'new' | 'rename' | 'open' | 'export' | 'import';

/** A folder path without a trailing slash, so the list and the core's songDir compare equal. */
const bare = (path: string) => path.replace(/\/+$/, '');
const folderOf = (path: string) => bare(path).split('/').pop() ?? path;

/** The keys the window has: a line prints its key only when the key does something. */
const KEYS = new Set(shortcuts().map((s) => s.name));

interface LineProps {
  color: 'green' | 'blue' | 'yellow' | 'pink' | 'orange';
  /** The key that does the same. */
  keys?: string;
  /** The first of a group: a rule over it. */
  group?: boolean;
  onPick: () => void;
  children: ReactNode;
}

function Line({ color, keys, group, onPick, children }: LineProps) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`item${group ? ' group' : ''}`}
      onClick={onPick}
    >
      <i style={{ background: `var(--c-${color})` }} />
      {children}
      {keys && KEYS.has(keys) && <span className="keys">{keys}</span>}
    </button>
  );
}

/** Where a key takes the focus in a menu of `n` lines from line `i` (-1: none); null: no such key. */
function walk(key: string, i: number, n: number): number | null {
  if (key === 'ArrowDown') return (i + 1) % n;
  if (key === 'ArrowUp') return (Math.max(i, 0) - 1 + n) % n;
  if (key === 'Home') return 0;
  return key === 'End' ? n - 1 : null;
}

/** Everything about the song as a whole, and the program, behind the song's name. */
export function SongMenu({ song }: { song: Song }) {
  const open = useStore(ui, (s) => s.songMenu);
  const [mode, setMode] = useState<Mode>('menu');
  const [songs, setSongs] = useState<SongListResult['songs'] | null>(null);
  const job = useStore(ui, (s) => s.exportJob);
  const songDir = useStore(server, (s) => s.songDir);
  const [importing, setImporting] = useState<'ask' | 'busy' | 'done' | 'failed'>('ask');
  const [imported, setImported] = useState<ImportResult | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const version = useStore(appInfo, (s) => s?.version);
  const selection = useStore(ui, (s) => s.selection);
  const range = exportRange(isRange(selection) ? selection : null, song.session.loop, song.timeSig);
  // Whether the export's own view is on screen: its result shows there, else in a toast.
  const showsExport = useRef(false);
  showsExport.current = open && mode === 'export';

  useEffect(() => {
    if (!open) {
      setMode('menu');
      return;
    }
    const outside = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setUi({ songMenu: false });
    };
    window.addEventListener('pointerdown', outside);
    void readAppInfo();
    return () => window.removeEventListener('pointerdown', outside);
  }, [open]);

  // A new name being typed is this song's: it must not land on another one opened meanwhile.
  useEffect(() => {
    if (mode === 'rename') setUi({ songMenu: false });
  }, [songDir]);

  // The focus goes in with it, and on to each view it shows: the arrows walk its lines then, and
  // do not move the cursor of the song behind it. A field that took the focus itself keeps it.
  useEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    const at = document.activeElement;
    if (at !== el && el.contains(at)) return;
    (el.querySelector<HTMLElement>('.item.hot, [role=menuitem], input') ?? el).focus();
  }, [open, mode, songs]);

  // Under the song's name but fixed to the window: the arrangement cuts off whatever hangs out of
  // it, and in a small window its foot is higher than the menu's.
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const name = box.current?.getBoundingClientRect();
      if (name) setAt({ left: name.left, top: name.bottom + 6 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  const close = () => setUi({ songMenu: false });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      close();
      box.current?.querySelector<HTMLElement>('.songname')?.focus();
    } else {
      // In a text field the keys are the text's.
      if (e.target instanceof HTMLInputElement) return;
      const lines = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')];
      const to = walk(e.key, lines.indexOf(document.activeElement as HTMLElement), lines.length);
      if (to === null) return;
      lines[to]?.focus();
    }
    e.preventDefault();
    e.stopPropagation();
  };
  const loudness = loudnessLine(job?.lufs, job?.peakDb);
  const showFile = job ? showExport(job) : undefined;

  const submitName = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
    if (!name) return;
    void run(mode === 'new' ? 'song.new' : 'song.rename', { name });
    close();
  };

  const listSongs = async () => {
    setMode('open');
    setSongs(null);
    const res = await run<SongListResult>('song.list');
    setSongs(res?.result.songs ?? []);
  };

  // One click, the sound as it is mixed: the row never asks anything (EXPORT… does).
  const exportMp3 = () => {
    if (ui.get().exportJob?.status === 'busy') return;
    setMode('export');
    void startExport('mp3', range, 'mix', () => showsExport.current);
  };

  const importFrom = async (path: string) => {
    setMode('import');
    setImporting('busy');
    const res = await run<ImportResult>('song.importMagda', { path });
    if (res) {
      setImported(res.result);
      setImporting('done');
    } else setImporting('failed');
  };

  const importOld = async () => {
    const pick = shell()?.pickProject;
    if (!pick) {
      // A plain browser has no file dialog that gives a path: ask for it.
      setMode('import');
      setImporting('ask');
      return;
    }
    const path = await pick();
    if (path) await importFrom(path);
  };

  const submitPath = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const path = String(new FormData(e.currentTarget).get('path') ?? '').trim();
    if (path) void importFrom(path);
  };

  return (
    <div ref={box} style={{ position: 'relative', minWidth: 0 }}>
      <button
        type="button"
        className="songname disp"
        aria-haspopup="menu"
        aria-expanded={open}
        // The menu stands where its panels do: opening it closes the one that is up.
        onClick={() => setUi((s) => ({ songMenu: !s.songMenu, songPanel: null }))}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {song.name.toUpperCase()}
        </span>{' '}
        ▾
      </button>
      {open && (
        <div
          ref={list}
          className="menu songmenu box pop-in"
          role="menu"
          aria-label="Song"
          tabIndex={-1}
          style={at ?? undefined}
          onKeyDown={onKeyDown}
        >
          {mode === 'menu' && (
            <>
              <Line color="green" onPick={() => setMode('new')}>
                New song
              </Line>
              <Line color="blue" onPick={() => void listSongs()}>
                Open song
              </Line>
              <Line color="yellow" onPick={() => setMode('rename')}>
                Rename
              </Line>
              <Line color="yellow" onPick={() => openSongPanel('versions')}>
                Earlier versions…
              </Line>
              {job?.status === 'busy' ? (
                <div className="item busy group" role="status">
                  <i style={{ background: 'var(--c-pink)' }} />
                  Exporting {job.format.toUpperCase()}… · {job.what}
                </div>
              ) : (
                <Line color="pink" group onPick={exportMp3}>
                  Export MP3 · {range.label}
                </Line>
              )}
              <Line color="pink" keys="CTRL+SHIFT+E" onPick={() => openSongPanel('export')}>
                Export…
              </Line>
              <Line
                color="orange"
                keys="CTRL+I"
                onPick={() => {
                  close();
                  importAudio();
                }}
              >
                Import audio…
              </Line>
              <Line color="orange" onPick={() => openRecord()}>
                Drums from a link…
              </Line>
              <Line color="orange" onPick={() => void importOld()}>
                Import MAGDA project…
              </Line>
              <Line
                color="blue"
                group
                onPick={() => {
                  close();
                  openAudioPanel();
                }}
              >
                Audio settings…
              </Line>
              <Line color="blue" keys="?" onPick={() => openSongPanel('keys')}>
                Keys…
              </Line>
              <div className="ver">KrasiBeats{version ? ` ${version}` : ''}</div>
            </>
          )}
          {(mode === 'new' || mode === 'rename') && (
            <form onSubmit={submitName}>
              <input
                name="name"
                aria-label={mode === 'new' ? 'New song name' : 'Song name'}
                defaultValue={mode === 'rename' ? song.name : ''}
                placeholder="SONG NAME"
                autoFocus
              />
              <button type="submit" className="mini">
                {mode === 'new' ? 'Create' : 'Rename'}
              </button>
            </form>
          )}
          {mode === 'open' && (
            <div className="list">
              <div className="sect lbl songshead">
                <span>Songs</span>
                <span id="song-when">last changed</span>
              </div>
              {songs === null && <div className="note">Loading…</div>}
              {songs?.length === 0 && <div className="note">No songs yet.</div>}
              {songs?.map((s, i) => (
                // The time stands beside the row's button, not in it: the button is the song.
                <div key={s.path} className="songrow">
                  <button
                    type="button"
                    role="menuitem"
                    aria-describedby={`song-when song-when-${i}`}
                    // The open song is the one in its folder: two songs may share a name.
                    className={`item${bare(s.path) === bare(songDir) ? ' hot' : ''}`}
                    onClick={() => {
                      void run('song.open', { path: s.path });
                      close();
                    }}
                  >
                    <i style={{ background: 'var(--c-blue)' }} />
                    {s.name}{' '}
                    {songs.some(
                      (o) => o !== s && o.name.toUpperCase() === s.name.toUpperCase(),
                    ) && <span className="lbl where">folder {folderOf(s.path)}</span>}
                  </button>
                  <span className="when" id={`song-when-${i}`}>
                    {whenWords(new Date(s.modified).getTime(), Date.now())}
                  </span>
                </div>
              ))}
            </div>
          )}
          {mode === 'import' && importing === 'ask' && (
            <form onSubmit={submitPath}>
              <input
                name="path"
                aria-label="Path of the MAGDA project"
                placeholder="/PATH/TO/SONG.MGD"
                autoFocus
              />
              <button type="submit" className="mini">
                Import
              </button>
            </form>
          )}
          {mode === 'import' && importing !== 'ask' && (
            <div className="list" aria-live="polite">
              {importing === 'busy' && <div className="note">IMPORTING…</div>}
              {importing === 'failed' && <div className="note">Nothing was imported.</div>}
              {importing === 'done' && imported && (
                <>
                  <div className="note">
                    Imported: {counted(imported.tracks, 'track')}, {counted(imported.clips, 'clip')}
                    , {counted(imported.files, 'recording')}
                  </div>
                  {imported.warnings.length > 0 && <div className="sect lbl">Not as before</div>}
                  {imported.warnings.map((warning) => (
                    <div key={warning} className="note">
                      {warning}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
          {mode === 'export' && job && (
            <div aria-live="polite">
              {job.status === 'busy' && <div className="note">EXPORTING MP3… ({job.what})</div>}
              {job.status === 'failed' && <div className="note">The export did not finish.</div>}
              {job.status === 'done' && (
                <>
                  <div className="note">
                    Saved: <PathText text={job.file} />
                  </div>
                  {loudness && <div className="note">{loudness}</div>}
                  {showFile && (
                    <form onSubmit={(e) => e.preventDefault()}>
                      <button type="button" className="mini" onClick={showFile}>
                        Show in folder
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
