import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Track, TrackInput, TrackSession } from '../../../core/src/model/types.ts';
import { useKeyBurst } from '../api/key-burst.ts';
import { useMixPreview } from '../api/preview.ts';
import { openTrackMenu, removeTrack } from '../actions.ts';
import { openBass } from '../actions-bass.ts';
import { run, setUi, ui, useStore } from '../api/store.ts';
import { bassButton } from '../interaction/bass-roll.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { formatDb } from '../interaction/format.ts';
import { SIGNS } from '../interaction/signs.ts';
import { SETTLE_MS } from './Fader.tsx';
import { Meter, maxPair } from './Meter.tsx';
import { useEscape } from './use-held.ts';

interface Props {
  track: Track;
  index: number;
  count: number;
  session: TrackSession;
  selected: boolean;
  dragging: boolean;
  /** In the running take: getting ready in the count-in, or recording. */
  taking: 'count' | 'rec' | null;
  /** A press anywhere on the header: selects the track and may become a drag to reorder. */
  onHeaderPointerDown: (e: PointerEvent<HTMLElement>, index: number) => void;
}

// No stereo pair in v1; a song saved with `in12` keeps it and records IN 1.
const AUDIO_INPUTS: [TrackInput, string][] = [
  ['in1', 'IN 1 · GUITAR'],
  ['in2', 'IN 2 · VOCAL'],
  ['none', 'NO INPUT'],
];
const OLD_INPUTS: Partial<Record<TrackInput, string>> = { in12: 'IN 1+2 · PLAYS AS IN 1' };
const NAME_HELP = 'drag the header to reorder, double-click to rename, Alt+arrows to move';
/** The header menu's last item: not an input, it removes the track (one undo step). */
const REMOVE = 'remove-track';

const DRUM_INPUTS: [TrackInput, string][] = [
  ['midi', 'MIDI · DRUM KIT'],
  ['none', 'NO INPUT'],
];

const STEP_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/**
 * No key changes the input list while it is closed. Chrome takes a letter there for the entry that
 * begins with it (N: NO INPUT, R: REMOVE TRACK) and an arrow for the next one, and either was sent
 * at once, unseen. Here the arrows open the list, as Enter and Space do, and a letter does nothing.
 * The open list has its own keys: none of them comes here.
 */
function closedListKeys(e: KeyboardEvent<HTMLSelectElement>): void {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const opens = STEP_KEYS.has(e.key);
  if (!opens && (e.key.length !== 1 || e.key === ' ')) return;
  e.preventDefault();
  if (opens) e.currentTarget.showPicker();
}

/** The header's dB readout doubles as a small volume control: drag it up or down. */
function VolumeDrag({ track }: { track: Track }) {
  const [local, setLocal] = useState<number | null>(null);
  const drag = useRef<{ y: number; db: number; id: number; moved: boolean } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burst = useKeyBurst();
  // Not while it is held, as on a fader: the drag's value was wiped and its release sent nothing.
  useEffect(() => {
    if (!drag.current) setLocal(null);
  }, [track.volume]);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );
  const shown = local ?? track.volume;
  const live = useMixPreview({ target: track.id, kind: 'volume' });
  /** The song's own level is back, and nothing is sent. */
  const cancel = () => {
    drag.current = null;
    esc.end();
    setLocal(null);
    void live.finish();
  };
  const esc = useEscape(cancel);
  // As on the tempo box: a refused level goes at once, one the core left as it was after
  // SETTLE_MS, and a drag that is running keeps its value.
  const commit = (db: number) => {
    if (db === track.volume) {
      setLocal(null);
      return null;
    }
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      if (!drag.current) setLocal(null);
    }, SETTLE_MS);
    return run('track.setVolume', { trackId: track.id, db }).then((res) => {
      if (!res && !drag.current) setLocal(null);
      return res;
    });
  };
  return (
    <span
      className="hdb"
      role="slider"
      tabIndex={0}
      aria-label={`${track.name} volume`}
      aria-valuemin={-60}
      aria-valuemax={6}
      aria-valuenow={shown}
      aria-valuetext={`${formatDb(shown)} dB`}
      title="Drag up or down to change the volume"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Not a drag of the header, and never the start of a text selection or a text drag.
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus();
        setUi({ selTrackId: track.id });
        if (settle.current) clearTimeout(settle.current);
        settle.current = null;
        // A key burst not sent yet goes: the drag goes on from the value shown.
        burst.take();
        drag.current = { y: e.clientY, db: shown, id: e.pointerId, moved: false };
        esc.begin();
        live.start();
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const up = d.y - e.clientY;
        if (!d.moved && !passedThreshold(0, up)) return;
        d.moved = true;
        const db = Math.round(Math.min(6, Math.max(-60, d.db + up * 0.25)) * 10) / 10;
        setLocal(db);
        live.push(db);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        drag.current = null;
        esc.end();
        const value = local;
        void live.finish(value === null ? undefined : () => commit(value));
      }}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0;
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        // A drag that is running keeps its value; the arrow goes nowhere else either.
        if (drag.current) return;
        // Each press builds on the value shown, not on the song's: presses that came before the
        // core's answer were lost (three made +0.5 dB). One command once the keys settle, as on
        // a fader, so a held key is one undo step; each press is heard at once, as a drag is.
        const next = Math.round(Math.min(6, Math.max(-60, shown + step)) * 10) / 10;
        setLocal(next);
        if (settle.current) clearTimeout(settle.current);
        settle.current = null;
        if (burst.press(e.currentTarget, () => void live.finish(() => commit(next)), cancel))
          live.start();
        live.push(next);
      }}
    >
      {formatDb(shown)} dB
    </span>
  );
}

export function TrackHeader({
  track,
  index,
  count,
  session,
  selected,
  dragging,
  taking,
  onHeaderPointerDown,
}: Props) {
  const [editing, setEditing] = useState(false);
  // RENAME in the track's right-click menu opens the name here, like a double-click on it.
  const renameAsked = useStore(ui, (s) => s.renameTrack === track.id);
  useEffect(() => {
    if (!renameAsked) return;
    setEditing(true);
    setUi({ renameTrack: null });
  }, [renameAsked]);
  const inputs = track.kind === 'drums' ? DRUM_INPUTS : AUDIO_INPUTS;
  const known = inputs.some(([v]) => v === session.input);
  const label =
    inputs.find(([v]) => v === session.input)?.[1] ??
    OLD_INPUTS[session.input] ??
    session.input.toUpperCase();
  const toggle = (cmd: string, on: boolean) => () => void run(cmd, { trackId: track.id, on });
  const bass = taking ? null : bassButton(track);
  const listening = useStore(ui, (s) =>
    s.jobs.some((j) => j.trackId === track.id && j.action === 'bass'),
  );

  const nameKeys = (e: KeyboardEvent<HTMLElement>) => {
    // Alt+Up/Down moves the track for keyboard users (the mouse drags the name).
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      const toIndex = index + (e.key === 'ArrowUp' ? -1 : 1);
      if (toIndex >= 0 && toIndex < count) void run('track.move', { trackId: track.id, toIndex });
    } else if (e.key === 'F2') {
      e.preventDefault();
      setEditing(true);
    }
  };

  return (
    <div className={`hcell${dragging ? ' dragging' : ''}`} data-track-row={index}>
      <div
        className={`hd box${selected ? ' selected' : ''}${taking ? ` taking ${taking}` : ''}`}
        onPointerDown={(e) => onHeaderPointerDown(e, index)}
        onContextMenu={(e) => openTrackMenu(e, track.id)}
      >
        <div className="stripe" style={{ background: `var(--c-${track.color})` }} />
        <div className="hrow">
          {editing ? (
            <input
              className="hname-edit"
              aria-label="Track name"
              defaultValue={track.name}
              autoFocus
              onBlur={(e) => {
                setEditing(false);
                const name = e.currentTarget.value.trim();
                if (name && name !== track.name)
                  void run('track.rename', { trackId: track.id, name });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  e.currentTarget.value = track.name;
                  e.currentTarget.blur();
                }
              }}
            />
          ) : (
            <span
              className="hname disp"
              role="button"
              tabIndex={0}
              aria-label={`${track.name}: ${NAME_HELP}`}
              data-track-name={track.id}
              onDoubleClick={() => setEditing(true)}
              onKeyDown={nameKeys}
            >
              {track.name}
            </span>
          )}
          <label className="hsel" style={{ marginLeft: 'auto' }}>
            <span aria-hidden="true">{label} ▾</span>
            <select
              aria-label={`${track.name} input`}
              value={session.input}
              onKeyDown={closedListKeys}
              onChange={(e) => {
                const value = e.currentTarget.value;
                if (value === REMOVE) void removeTrack(track);
                else void run('track.setInput', { trackId: track.id, input: value });
                // Hand the keys back to the shortcuts (Space plays, not reopens the list).
                e.currentTarget.blur();
              }}
            >
              {!known && <option value={session.input}>{label}</option>}
              {inputs.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
              <option value={REMOVE}>REMOVE TRACK</option>
            </select>
          </label>
        </div>
        <div className="hrow">
          <button
            type="button"
            className={`sq${session.armed ? ' on-rec' : ''}`}
            aria-pressed={session.armed}
            aria-label={`Arm ${track.name} for recording`}
            title={SIGNS.arm}
            onClick={toggle('track.arm', !session.armed)}
          >
            ●
          </button>
          <button
            type="button"
            className={`sq${session.monitor ? ' on-mon' : ''}`}
            aria-pressed={session.monitor}
            aria-label={`Monitor ${track.name}`}
            title={SIGNS.monitor}
            onClick={toggle('track.monitor', !session.monitor)}
          >
            MON
          </button>
          <button
            type="button"
            className={`sq${session.mute ? ' on-mute' : ''}`}
            aria-pressed={session.mute}
            aria-label={`Mute ${track.name}`}
            title={SIGNS.mute}
            onClick={toggle('track.mute', !session.mute)}
          >
            M
          </button>
          <button
            type="button"
            className={`sq${session.solo ? ' on-solo' : ''}`}
            aria-pressed={session.solo}
            aria-label={`Solo ${track.name}`}
            title={SIGNS.solo}
            onClick={toggle('track.solo', !session.solo)}
          >
            S
          </button>
          {bass && (
            <button
              type="button"
              className="sq"
              data-bass=""
              aria-label={bass === 'bass' ? `Bass for ${track.name}` : `Notes of ${track.name}`}
              title={bass === 'bass' ? SIGNS.bass : SIGNS.bassNotes}
              aria-disabled={listening}
              onClick={(e) => {
                if (listening) return;
                const { left, bottom } = e.currentTarget.getBoundingClientRect();
                void openBass(track, { x: left, y: bottom });
              }}
            >
              {bass === 'bass' ? 'BASS' : 'NOTES'}
            </button>
          )}
          {taking && (
            <span
              className="recbadge"
              role="status"
              aria-label={`${track.name}: ${taking === 'count' ? 'count-in, about to record' : 'recording'}`}
            >
              {taking === 'count' ? 'COUNT-IN' : '● REC'}
            </span>
          )}
          <VolumeDrag track={track} />
        </div>
        <Meter className="vmeter" segments={9} read={(m) => maxPair(m.tracks[track.id])} />
      </div>
    </div>
  );
}
