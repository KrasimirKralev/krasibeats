import { useEffect, useState } from 'react';
import { clearSolo, perform, toggleMixer } from '../actions.ts';
import { toggleAudioPanel } from '../actions-devices.ts';
import { STYLES, server, setStyle, ui, useStore } from '../api/store.ts';
import { deviceWords } from '../interaction/audio-panel.ts';
import { SIGNS } from '../interaction/signs.ts';
import { GRID_LABELS } from '../interaction/snap.ts';
import { OutputButton } from './OutputMenu.tsx';
import { ReadingPill } from './RecordPanel.tsx';

// CTRL+K stands on the AGENT button; `?` shows every other key.
const DEFAULT_HINT = 'SPACE PLAY · F9 REC · CTRL+Z UNDO · ? KEYS';
/** While a take runs, and as long as it is the newest step: the key that throws it away. */
const TAKE_HINT = 'F9 STOP · F10 TRY AGAIN FROM THE START';
const TAKEN_HINT = 'SPACE PLAY · F10 TRY AGAIN · CTRL+Z UNDO';

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function ago(seconds: number): string {
  if (seconds < 60) return `${seconds} S AGO`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} MIN AGO`;
  return `${Math.floor(seconds / 3600)} H AGO`;
}

/** "A", "A and B", "A, B and C". */
function names(list: readonly string[]): string {
  return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

export function StatusBar() {
  // Who is soloed: a solo out of sight (mixer hidden, header scrolled away) made silence that
  // nothing on screen explained.
  const song = useStore(server, (s) => s.song);
  const soloed = song
    ? song.tracks.filter((t) => song.session.tracks[t.id]?.solo).map((t) => t.name)
    : [];
  const soloText = `Solo is on for ${names(soloed)}: click to clear every solo`;
  const engine = useStore(server, (s) => s.engine);
  const audioOpen = useStore(ui, (s) => s.songPanel === 'audio');
  const audioChanging = useStore(ui, (s) => s.audioChanging);
  const device = deviceWords(engine);
  const saved = useStore(server, (s) => s.saved);
  const style = useStore(ui, (s) => s.style);
  const grid = useStore(ui, (s) => s.grid);
  const snap = useStore(ui, (s) => s.snap);
  const hint = useStore(ui, (s) => s.hint);
  const mixerOpen = useStore(ui, (s) => s.mixerOpen);
  const canUndo = useStore(server, (s) => s.canUndo);
  const canRedo = useStore(server, (s) => s.canRedo);
  const undoLabel = useStore(server, (s) => s.undoLabel);
  const redoLabel = useStore(server, (s) => s.redoLabel);
  const taking = useStore(server, (s) => s.transport.recording || s.transport.countIn);
  const taken = canUndo && undoLabel?.startsWith('Record take ') === true;
  // In a take the pointer still lies where the start was clicked, and nobody's hand is on it.
  const hints = taking ? TAKE_HINT : (hint ?? (taken ? TAKEN_HINT : DEFAULT_HINT));
  const now = useNow(1000);
  // What ↶ and ↷ would do, in the core's own words for the step.
  const undoText = canUndo ? `Undo ${undoLabel || 'the last step'} (Ctrl+Z)` : 'Nothing to undo';
  const redoText = canRedo ? `Redo ${redoLabel || 'the step'} (Ctrl+Y)` : 'Nothing to redo';
  const rate = engine.sampleRate ? ` · ${Math.round(engine.sampleRate / 100) / 10} KHZ` : '';
  const autosave =
    saved.status === 'failed'
      ? 'AUTOSAVE FAILED'
      : saved.at
        ? `AUTOSAVE ${ago(Math.max(0, Math.round((now - saved.at) / 1000)))}`
        : 'AUTOSAVE ON';

  return (
    <footer className="status">
      <button
        type="button"
        className={`mixbtn${mixerOpen ? '' : ' hidden'}`}
        aria-expanded={mixerOpen}
        aria-controls={mixerOpen ? 'lower-panel' : undefined}
        aria-label={mixerOpen ? 'Hide the mixer (M)' : 'Show the mixer (M)'}
        title={mixerOpen ? 'Hide the mixer (M)' : 'Show the mixer (M)'}
        onClick={toggleMixer}
      >
        {mixerOpen ? '▾ HIDE MIXER' : '▴ SHOW MIXER'}
      </button>
      {soloed.length > 0 && (
        <button
          type="button"
          className="solopill"
          aria-label={soloText}
          title={soloText}
          onClick={() => void clearSolo()}
        >
          SOLO ON
          <span className="sp-who">
            {' · '}
            <span className="sp-name">{soloed[0]}</span>
            {soloed.length > 1 ? ` +${soloed.length - 1}` : ''}
          </span>
          {' · '}
          <b>CLEAR</b>
        </button>
      )}
      <ReadingPill />
      <span className={engine.connected ? 'driver' : audioChanging ? '' : 'warn'}>
        {engine.connected && `AUDIO · ${(engine.driver ?? 'engine').toUpperCase()}${rate}`}
        {!engine.connected && (audioChanging ? 'AUDIO · STARTING AGAIN' : 'AUDIO ENGINE OFFLINE')}
      </span>
      <button
        type="button"
        className={`devbtn${device.warn ? ' away' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={audioOpen}
        title={`${engine.device ? `${engine.device}: ` : ''}input, output and block size`}
        onClick={toggleAudioPanel}
      >
        <span>{engine.device && 'IN · '}</span>
        <span className="dv-name">{device.name}</span>
        {device.state && ` · ${device.state}`}
      </button>
      <OutputButton />
      <span className={saved.status === 'failed' ? 'warn' : ''}>{autosave}</span>
      <span title={SIGNS.grid}>
        GRID {GRID_LABELS[grid]} · SNAP {snap ? 'ON' : 'OFF'}
      </span>
      <span className="styles" role="group" aria-label="Style">
        {STYLES.map((s) => (
          <button key={s} type="button" aria-pressed={style === s} onClick={() => setStyle(s)}>
            {s.toUpperCase()}
          </button>
        ))}
      </span>
      <span className="hist">
        <button
          type="button"
          className="histbtn undo"
          disabled={!canUndo}
          aria-label={undoText}
          title={undoText}
          onClick={() => perform('undo')}
        >
          <span aria-hidden="true">↶</span>
          <span className="hl">{canUndo ? undoLabel || 'Undo' : 'Undo'}</span>
        </button>
        <button
          type="button"
          className="histbtn redo"
          disabled={!canRedo}
          aria-label={redoText}
          title={redoText}
          onClick={() => perform('redo')}
        >
          <span aria-hidden="true">↷</span>
          <span className="hl">{canRedo ? redoLabel || 'Redo' : 'Redo'}</span>
        </button>
      </span>
      <span className="hints">{hints}</span>
    </footer>
  );
}
