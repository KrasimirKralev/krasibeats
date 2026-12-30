import { useEffect } from 'react';
import { setGroupColor, stepRow, ungroup } from '../actions-groups.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import { groupMenuItems, type GroupAction } from '../interaction/groups.ts';
import { stepOf } from '../interaction/rows.ts';
import { MenuShell } from './MenuShell.tsx';
import { Swatches } from './Swatches.tsx';

const close = () => setUi({ groupMenu: null });

/** The right-click menu of a group, on its header in the song and on its name in the mixer. */
export function GroupMenu() {
  const at = useStore(ui, (s) => s.groupMenu);
  const song = useStore(server, (s) => s.song);
  const group = song?.groups.find((g) => g.id === at?.groupId);

  // The group went while its menu was open (an undo, the agent): the menu goes with it.
  useEffect(() => {
    if (at && !group) close();
  }, [at, group]);

  if (!at || !song || !group) return null;
  const { id, color } = group;
  const items = groupMenuItems({
    up: stepOf(song, id, -1) !== null,
    down: stepOf(song, id, 1) !== null,
  });
  const pick = (action: GroupAction) => {
    close();
    if (action === 'rename') setUi({ renameTrack: id });
    else if (action === 'moveUp') stepRow(id, -1);
    else if (action === 'moveDown') stepRow(id, 1);
    else if (action === 'ungroup') void ungroup(group);
    else {
      const trackId = song.tracks.find((t) => t.groupId === id)!.id;
      setUi({ groupPanel: { x: at.x, y: at.y, trackId, groupId: id } });
    }
  };
  const row = ({ action, label, keys, enabled }: (typeof items)[number]) => (
    <button
      key={action}
      type="button"
      role="menuitem"
      className="item"
      disabled={!enabled}
      aria-describedby={action === 'ungroup' ? 'line-ungroup' : undefined}
      onClick={() => pick(action)}
    >
      <span>{label}</span>
      {keys && (
        <span className="keys" aria-hidden="true">
          {keys}
        </span>
      )}
    </button>
  );
  return (
    <MenuShell at={at} label={`Group ${group.name}`} onClose={close}>
      {items.slice(0, -1).map(row)}
      <Swatches
        color={color}
        onPick={(picked) => {
          close();
          if (picked !== color) void setGroupColor(id, picked);
        }}
      />
      <div className="msep" role="separator" />
      {items.slice(-1).map(row)}
      <div className="what" id="line-ungroup">
        Its tracks stay where they are and sound as before
      </div>
    </MenuShell>
  );
}
