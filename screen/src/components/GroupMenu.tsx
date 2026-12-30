import { Fragment, useEffect } from 'react';
import { makeOneTrack, setGroupColor, stepRow, ungroup } from '../actions-groups.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import { groupMenuItems, type GroupAction, type GroupMenuItem } from '../interaction/groups.ts';
import { oneTrackOf } from '../interaction/one-track.ts';
import { stepOf } from '../interaction/rows.ts';
import { MenuShell } from './MenuShell.tsx';
import { Swatches } from './Swatches.tsx';

const close = () => setUi({ groupMenu: null });

/** The right-click menu of a group, on its header in the song and on its name in the mixer. */
export function GroupMenu() {
  const at = useStore(ui, (s) => s.groupMenu);
  const song = useStore(server, (s) => s.song);
  const jobs = useStore(ui, (s) => s.jobs);
  const group = song?.groups.find((g) => g.id === at?.groupId);

  // The group went while its menu was open (an undo, the agent): the menu goes with it.
  useEffect(() => {
    if (at && !group) close();
  }, [at, group]);

  if (!at || !song || !group) return null;
  const { id, color } = group;
  const inIt = new Set(song.tracks.filter((t) => t.groupId === id).map((t) => t.id));
  const oneTrack = oneTrackOf(song, group);
  const { items, ways } = groupMenuItems({
    up: stepOf(song, id, -1) !== null,
    down: stepOf(song, id, 1) !== null,
    oneTrack: {
      why: 'why' in oneTrack ? oneTrack.why : null,
      working: jobs.some((job) => job.action === 'oneTrack' && inIt.has(job.trackId)),
    },
  });
  const pick = (action: GroupAction) => {
    close();
    if (action === 'rename') setUi({ renameTrack: id });
    else if (action === 'moveUp') stepRow(id, -1);
    else if (action === 'moveDown') stepRow(id, 1);
    else if (action === 'ungroup') void ungroup(group);
    else if (action === 'oneTrack') void makeOneTrack(id, { x: at.x, y: at.y });
    else {
      const trackId = song.tracks.find((t) => t.groupId === id)!.id;
      setUi({ groupPanel: { x: at.x, y: at.y, trackId, groupId: id } });
    }
  };
  const row = ({ action, label, keys, enabled, line }: GroupMenuItem) => (
    <Fragment key={action}>
      <button
        type="button"
        role="menuitem"
        className="item"
        disabled={!enabled}
        aria-describedby={line ? `line-${action}` : undefined}
        onClick={() => pick(action)}
      >
        <span>{label}</span>
        {keys && (
          <span className="keys" aria-hidden="true">
            {keys}
          </span>
        )}
      </button>
      {line && (
        <div className="what" id={`line-${action}`}>
          {line}
        </div>
      )}
    </Fragment>
  );
  return (
    <MenuShell at={at} label={`Group ${group.name}`} onClose={close}>
      {items.map(row)}
      <Swatches
        color={color}
        onPick={(picked) => {
          close();
          if (picked !== color) void setGroupColor(id, picked);
        }}
      />
      <div className="msep" role="separator" />
      {ways.map(row)}
    </MenuShell>
  );
}
