import { Fragment, useEffect } from 'react';
import { TRACK_COLORS } from '../../../core/src/model/types.ts';
import { doubleTrack, duplicateTrack } from '../actions-arrange.ts';
import { openRecord } from '../actions-record.ts';
import { consolidate, makePart, removeTrack } from '../actions.ts';
import { run, server, setUi, ui, useStore } from '../api/store.ts';
import {
  musicItems,
  trackMenuItems,
  type MusicAction,
  type TrackAction,
} from '../interaction/track-menu.ts';
import { MenuShell } from './MenuShell.tsx';

const close = () => setUi({ trackMenu: null });

/**
 * The right-click menu of a track, on its header in the song and on its name in the mixer: what
 * the header only offers by double-click, by a key or at the foot of the input list (rename,
 * move, delete), and what no other place in the window has: a second track with its sound, and
 * its colour. Under DELETE TRACK, on an audio track, what can be made from its recording.
 */
export function TrackMenu() {
  const at = useStore(ui, (s) => s.trackMenu);
  const tracks = useStore(server, (s) => s.song?.tracks);
  const jobs = useStore(ui, (s) => s.jobs);
  const index = at && tracks ? tracks.findIndex((t) => t.id === at.trackId) : -1;
  const track = index >= 0 ? tracks?.[index] : undefined;

  // The track went while its menu was open (an undo, the agent): the menu goes with it.
  useEffect(() => {
    if (at && !track) close();
  }, [at, track]);

  if (!at || !track || !tracks) return null;
  const items = trackMenuItems({ index, count: tracks.length, kind: track.kind });
  const working = jobs.filter((j) => j.trackId === track.id).map((j) => j.action);
  const music = musicItems({ kind: track.kind, clips: track.clips.length }, working);
  const trackId = track.id;
  const place = { x: at.x, y: at.y };

  const pick = (action: TrackAction) => {
    close();
    if (action === 'rename') setUi({ renameTrack: trackId });
    else if (action === 'remove') void removeTrack(track);
    else if (action === 'duplicate') void duplicateTrack(trackId);
    else if (action === 'double') void doubleTrack(track);
    else void run('track.move', { trackId, toIndex: index + (action === 'moveUp' ? -1 : 1) });
  };
  const last = items[items.length - 1]!;
  const make = (action: MusicAction) => {
    close();
    if (action === 'sync') setUi({ syncPanel: { trackId, ...place } });
    else if (action === 'record') openRecord(trackId);
    else if (action === 'consolidate') void consolidate(trackId, place);
    else void makePart(action, track, place);
  };

  return (
    <MenuShell at={at} label={`Track ${track.name}`} onClose={close}>
      {items.slice(0, -1).map((item) => (
        <Fragment key={item.action}>
          <button
            type="button"
            role="menuitem"
            className="item"
            disabled={!item.enabled}
            aria-describedby={item.line ? `line-${item.action}` : undefined}
            onClick={() => pick(item.action)}
          >
            <span>{item.label}</span>
            {item.keys && (
              <span className="keys" aria-hidden="true">
                {item.keys}
              </span>
            )}
          </button>
          {item.line && (
            <div className={item.enabled ? 'what' : 'why'} id={`line-${item.action}`}>
              {item.line}
            </div>
          )}
        </Fragment>
      ))}
      <div className="swatches" role="group" aria-label="Colour">
        {TRACK_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            role="menuitemradio"
            className="sw"
            aria-checked={color === track.color}
            aria-label={`Colour ${color}`}
            title={color.toUpperCase()}
            style={{ background: `var(--c-${color})` }}
            onClick={() => {
              close();
              if (color !== track.color) void run('track.setColor', { trackId, color });
            }}
          >
            {color === track.color ? '✓' : ''}
          </button>
        ))}
      </div>
      <button
        type="button"
        role="menuitem"
        className="item group"
        disabled={!last.enabled}
        onClick={() => pick(last.action)}
      >
        <span>{last.label}</span>
      </button>
      {/* Its own line: drawn on the first row, it would grey with that row. */}
      {music.items.length > 0 && <div className="msep" role="separator" />}
      {music.items.map((m) => (
        <Fragment key={m.action}>
          <button
            type="button"
            role="menuitem"
            className="item"
            disabled={!m.enabled}
            aria-describedby={m.why ? `why-${m.action}` : undefined}
            onClick={() => make(m.action)}
          >
            <span>{m.label}</span>
          </button>
          {m.why && (
            <div className="why" id={`why-${m.action}`}>
              {m.why}
            </div>
          )}
        </Fragment>
      ))}
      {music.note && <div className="why">{music.note}</div>}
    </MenuShell>
  );
}
