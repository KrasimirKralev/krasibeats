import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { groupLevel } from '../../../core/src/model/groups.ts';
import type { Track } from '../../../core/src/model/types.ts';
import { openGroup, openGroupMenu, stepRow } from '../actions-groups.ts';
import { run, setUi } from '../api/store.ts';
import type { MetersEvent } from '../api/types.ts';
import { membersOf, type InGroup } from '../interaction/groups.ts';
import { SIGNS } from '../interaction/signs.ts';
import { LevelDrag } from './LevelDrag.tsx';
import { Meter, maxPair } from './Meter.tsx';
import { RowName } from './RowName.tsx';
import { GroupSwitches } from './Switches.tsx';

/** The loudest of them: what one meter shows for all. */
export const loudest = (tracks: readonly Track[]) => (m: MetersEvent) =>
  Math.max(...tracks.map((track) => maxPair(m.tracks[track.id]) ?? -Infinity));

/** ▾ and ▸: the tracks of a group under it, or only the group. */
export function OpenButton({
  group,
  tracks,
  open,
  children,
}: {
  group: InGroup;
  tracks: readonly Track[];
  open: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className="gopen"
      aria-expanded={open}
      aria-label={`${membersOf(tracks.length)} of ${group.name}`}
      title={open ? SIGNS.groupClose : SIGNS.groupOpen}
      onClick={() => void openGroup(group.id, !open)}
    >
      <span className="gsign">{open ? '▾' : '▸'}</span>
      {children}
    </button>
  );
}

interface Props {
  group: InGroup;
  tracks: readonly Track[];
  open: boolean;
  /** Closed, with the chosen track in it. */
  selected: boolean;
  dragging: boolean;
  /** One of its tracks is in the running take. */
  taking: 'count' | 'rec' | null;
  onHeaderPointerDown: (e: PointerEvent<HTMLElement>, groupId: string) => void;
}

/** The row of a group: what a track's header has for one, for all of its tracks together. */
export function GroupHeader({
  group,
  tracks,
  open,
  selected,
  dragging,
  taking,
  onHeaderPointerDown,
}: Props) {
  return (
    <div
      className={`hcell group${open ? ' open' : ''}${dragging ? ' dragging' : ''}`}
      style={{ '--g': `var(--c-${group.color})` } as CSSProperties}
    >
      <div
        className={`gh box${selected ? ' selected' : ''}${taking ? ` taking ${taking}` : ''}`}
        role="group"
        aria-label={`Group ${group.name}`}
        onPointerDown={(e) => onHeaderPointerDown(e, group.id)}
        onContextMenu={(e) => openGroupMenu(e, group.id)}
      >
        <OpenButton group={group} tracks={tracks} open={open} />
        <RowName
          id={group.id}
          name={group.name}
          label="Group name"
          onRename={(name) => void run('group.set', { groupId: group.id, name })}
          onStep={(dir) => stepRow(group.id, dir)}
        />
        {taking ? (
          <span
            className="recbadge"
            role="status"
            aria-label={`${group.name}: ${taking === 'count' ? 'count-in, about to record' : 'recording'}`}
          >
            {taking === 'count' ? 'COUNT-IN' : '● REC'}
          </span>
        ) : (
          // The button before the name says it aloud.
          <span className="gcount" aria-hidden="true">
            {tracks.length}
          </span>
        )}
        <span className="gright">
          <GroupSwitches group={group} />
          <LevelDrag
            target={group.id}
            name={group.name}
            db={groupLevel(tracks)}
            send={(db) => run('group.setVolume', { groupId: group.id, db })}
            onHold={() => setUi({ selTrackId: tracks[0]?.id ?? null })}
          />
        </span>
        <Meter className="vmeter" segments={5} read={loudest(tracks)} />
      </div>
    </div>
  );
}
