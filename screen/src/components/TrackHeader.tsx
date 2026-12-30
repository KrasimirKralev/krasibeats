import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import type { Track, TrackInput, TrackSession } from '../../../core/src/model/types.ts';
import { openTrackMenu, removeTrack } from '../actions.ts';
import { openBass } from '../actions-bass.ts';
import { stepRow } from '../actions-groups.ts';
import { run, setUi, ui, useStore } from '../api/store.ts';
import { bassButton } from '../interaction/bass-roll.ts';
import type { InGroup } from '../interaction/groups.ts';
import { SIGNS } from '../interaction/signs.ts';
import { LevelDrag } from './LevelDrag.tsx';
import { Meter, maxPair } from './Meter.tsx';
import { RowName } from './RowName.tsx';
import { TrackSwitches } from './Switches.tsx';

interface Props {
  track: Track;
  session: TrackSession;
  /** The open group it is in, and what that one's M and S say. */
  group: InGroup | null;
  selected: boolean;
  dragging: boolean;
  /** In the running take: getting ready in the count-in, or recording. */
  taking: 'count' | 'rec' | null;
  /** A press anywhere on the header: selects the track and may become a drag to reorder. */
  onHeaderPointerDown: (e: PointerEvent<HTMLElement>, trackId: string) => void;
}

// No stereo pair in v1; a song saved with `in12` keeps it and records IN 1.
const AUDIO_INPUTS: [TrackInput, string][] = [
  ['in1', 'IN 1 · GUITAR'],
  ['in2', 'IN 2 · VOCAL'],
  ['none', 'NO INPUT'],
];
const OLD_INPUTS: Partial<Record<TrackInput, string>> = { in12: 'IN 1+2 · PLAYS AS IN 1' };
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

export function TrackHeader({
  track,
  session,
  group,
  selected,
  dragging,
  taking,
  onHeaderPointerDown,
}: Props) {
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

  return (
    <div
      className={`hcell${dragging ? ' dragging' : ''}${group ? ' grouped' : ''}`}
      style={group ? ({ '--g': `var(--c-${group.color})` } as CSSProperties) : undefined}
    >
      <div
        className={`hd box${selected ? ' selected' : ''}${taking ? ` taking ${taking}` : ''}`}
        onPointerDown={(e) => onHeaderPointerDown(e, track.id)}
        onContextMenu={(e) => openTrackMenu(e, track.id)}
      >
        <div className="stripe" style={{ background: `var(--c-${track.color})` }} />
        <div className="hrow">
          <RowName
            id={track.id}
            name={track.name}
            label="Track name"
            onRename={(name) => void run('track.rename', { trackId: track.id, name })}
            onStep={(dir) => stepRow(track.id, dir)}
          />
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
          <TrackSwitches track={track} session={session} group={group} />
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
          <LevelDrag
            target={track.id}
            name={track.name}
            db={track.volume}
            send={(db) => run('track.setVolume', { trackId: track.id, db })}
            onHold={() => setUi({ selTrackId: track.id })}
          />
        </div>
        <Meter className="vmeter" segments={9} read={(m) => maxPair(m.tracks[track.id])} />
      </div>
    </div>
  );
}
