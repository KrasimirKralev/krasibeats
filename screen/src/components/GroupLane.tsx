import type { ReactNode } from 'react';
import type { Beats, Track } from '../../../core/src/model/types.ts';
import { beatToX, type View } from '../interaction/coords.ts';
import { barsIn } from '../interaction/groups.ts';

interface Props {
  groupId: string;
  color: string;
  tracks: readonly Track[];
  /** Where the clips of a track show now. */
  clipsOn: (trackId: string) => readonly { clip: { id: string }; start: Beats; length: Beats }[];
  /** The clips that are chosen. */
  chosen: readonly string[];
  view: View;
  laneWidth: number;
  children?: ReactNode;
}

/** The lane of a group: where its tracks have something, each one a line of thin bars. */
export function GroupLane({
  groupId,
  color,
  tracks,
  clipsOn,
  chosen,
  view,
  laneWidth,
  children,
}: Props) {
  const bars = barsIn(tracks.length);
  return (
    <div className="glane" data-lane={groupId} style={{ '--g': `var(--c-${color})` } as object}>
      <div className="lanesep" />
      {tracks.flatMap((track, i) =>
        clipsOn(track.id).map(({ clip, start, length }) => {
          const left = beatToX(view, start);
          const width = Math.max(2, length * view.pxPerBeat);
          if (left > laneWidth + 20 || left + width < -20) return null;
          return (
            <div
              key={clip.id}
              className={`gbar${chosen.includes(clip.id) ? ' sel' : ''}`}
              style={{ left, width, ...bars[i], background: `var(--c-${track.color})` }}
            />
          );
        }),
      )}
      {children}
    </div>
  );
}
