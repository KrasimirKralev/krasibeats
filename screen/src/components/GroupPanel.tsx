import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { groupName } from '../../../core/src/model/groups.ts';
import type { Song } from '../../../core/src/model/types.ts';
import { createGroup, setGroupTracks } from '../actions-groups.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import { likeIt, membersOf } from '../interaction/groups.ts';
import { insideWindow } from './inside-window.ts';
import { tabWithin } from './tab-within.ts';

const close = () => setUi({ groupPanel: null });

/**
 * GROUP TRACKS… and TRACKS…: every track of the song with a check mark on those of the group. It
 * is answered first: until then nothing else has the hand or the keys, and Esc leaves all as it was.
 */
export function GroupPanel() {
  const at = useStore(ui, (s) => s.groupPanel);
  const song = useStore(server, (s) => s.song);
  const gone =
    !!at &&
    !!song &&
    (at.groupId === undefined
      ? !song.tracks.some((t) => t.id === at.trackId)
      : !song.groups.some((g) => g.id === at.groupId));

  // Its track or its group went (an undo, the agent): there is nothing to answer.
  useEffect(() => {
    if (gone) close();
  }, [gone]);

  if (!at || !song || gone) return null;
  return (
    <>
      {/* A click on what is behind the panel would take the focus there, and the keys with it. */}
      <div
        className="veil"
        onMouseDown={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
      />
      <GroupBody key={`${at.trackId}:${at.groupId}`} at={at} song={song} />
    </>
  );
}

type At = { x: number; y: number; trackId: string; groupId?: string };

function GroupBody({ at, song }: { at: At; song: Song }) {
  const { trackId, groupId } = at;
  const group = song.groups.find((g) => g.id === groupId);
  const inIt = song.tracks.filter((t) => group && t.groupId === group.id).map((t) => t.id);
  const [checked, setChecked] = useState(() => new Set(group ? inIt : likeIt(song, trackId)));
  const [name, setName] = useState('');
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLFormElement>(null);

  // In front of the first check mark; closed, the focus is back on the name it was asked for on.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos(insideWindow(el, at));
    el.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
    return () =>
      document.querySelector<HTMLElement>(`[data-track-name="${groupId ?? trackId}"]`)?.focus();
  }, []);

  const tracks = song.tracks.filter((t) => checked.has(t.id));
  const trackIds = tracks.map((t) => t.id);
  const same = !!group && trackIds.join() === inIt.join();
  const send = () => {
    if (trackIds.length === 0) return;
    close();
    if (!group) void createGroup(trackIds, name.trim());
    else if (!same) void setGroupTracks(group.id, trackIds);
  };
  const check = (id: string) =>
    setChecked((was) => new Set(was.has(id) ? [...was].filter((x) => x !== id) : [...was, id]));

  return (
    <form
      ref={ref}
      className="pop askp groupp card box"
      role="dialog"
      aria-modal="true"
      aria-labelledby="groupp-title"
      style={pos ?? { left: at.x, top: at.y }}
      onKeyDown={(e) => tabWithin(e, ref.current)}
      onContextMenu={(e) => e.preventDefault()}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div className="chead" id="groupp-title">
        {group ? `TRACKS OF ${group.name}` : 'GROUP TRACKS'}
      </div>
      <div className="gp-list" role="group" aria-label="Tracks">
        {song.tracks.map((track) => {
          const other = song.groups.find((g) => g.id === track.groupId && g !== group);
          return (
            <label key={track.id} className="gp-row">
              <input
                type="checkbox"
                checked={checked.has(track.id)}
                onChange={() => check(track.id)}
              />
              <i style={{ background: `var(--c-${track.color})` }} />
              <span className="gp-name">{track.name}</span>
              {other && <span className="gp-in">IN {other.name}</span>}
            </label>
          );
        })}
      </div>
      {!group && (
        <label className="gp-new">
          NAME
          <input
            type="text"
            value={name}
            maxLength={100}
            placeholder={tracks.length > 0 ? groupName(song, tracks) : ''}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
      )}
      <div className="facts">
        <button type="submit" className="mini yes" disabled={trackIds.length === 0}>
          {group ? 'Save' : `Group ${membersOf(trackIds.length)}`}
        </button>
        <button type="button" className="mini no" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
