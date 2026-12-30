import { Fragment, useEffect } from 'react';
import { doubleTrack, duplicateTrack } from '../actions-arrange.ts';
import { stepRow, takeOut } from '../actions-groups.ts';
import { openRecord } from '../actions-record.ts';
import { consolidate, makePart, removeTrack } from '../actions.ts';
import { run, server, setUi, ui, useStore } from '../api/store.ts';
import { stepOf } from '../interaction/rows.ts';
import {
  musicItems,
  trackMenuItems,
  type MusicAction,
  type TrackAction,
} from '../interaction/track-menu.ts';
import { MenuShell } from './MenuShell.tsx';
import { Swatches } from './Swatches.tsx';

const close = () => setUi({ trackMenu: null });

/**
 * The right-click menu of a track, on its header in the song and on its name in the mixer: what
 * the header only offers by double-click, by a key or at the foot of the input list (rename,
 * move, delete), and what no other place in the window has: the group it is in, a second track with
 * its sound, and its colour. Under DELETE TRACK, on an audio track, what can be made from its recording.
 */
export function TrackMenu() {
  const at = useStore(ui, (s) => s.trackMenu);
  const song = useStore(server, (s) => s.song);
  const jobs = useStore(ui, (s) => s.jobs);
  const track = song?.tracks.find((t) => t.id === at?.trackId);

  // The track went while its menu was open (an undo, the agent): the menu goes with it.
  useEffect(() => {
    if (at && !track) close();
  }, [at, track]);

  if (!at || !track || !song) return null;
  const group = song.groups.find((g) => g.id === track.groupId);
  const items = trackMenuItems({
    up: stepOf(song, track.id, -1) !== null,
    down: stepOf(song, track.id, 1) !== null,
    kind: track.kind,
    group: group?.name ?? null,
  });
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
    else if (action === 'group')
      setUi({ groupPanel: { ...place, trackId, ...(group && { groupId: group.id }) } });
    else if (action === 'takeOut') takeOut(trackId);
    else stepRow(trackId, action === 'moveUp' ? -1 : 1);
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
      <Swatches
        color={track.color}
        onPick={(color) => {
          close();
          if (color !== track.color) void run('track.setColor', { trackId, color });
        }}
      />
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
