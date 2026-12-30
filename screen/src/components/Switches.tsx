import { run } from '../api/store.ts';
import type { Track, TrackSession } from '../../../core/src/model/types.ts';
import { switchWords, type InGroup } from '../interaction/groups.ts';
import { SIGNS } from '../interaction/signs.ts';

type Which = 'mute' | 'solo';

interface Props {
  name: string;
  /** What its own M and S say. */
  own: Record<Which, boolean>;
  /** `by`: on without being pressed, and why. */
  words: (which: Which) => { title: string; by: string };
  send: (which: Which, on: boolean) => unknown;
}

/** M and S. */
function Switches({ name, own, words, send }: Props) {
  return (['mute', 'solo'] as const).map((which) => {
    const on = own[which];
    const { title, by } = words(which);
    return (
      <button
        key={which}
        type="button"
        className={`sq${on ? ` on-${which}` : ''}${by ? ' by-group' : ''}`}
        aria-pressed={on}
        aria-label={`${which === 'mute' ? 'Mute' : 'Solo'} ${name}${by}`}
        title={title}
        onClick={() => void send(which, !on)}
      >
        {which === 'mute' ? 'M' : 'S'}
      </button>
    );
  });
}

/** Of a track, on its header and on its strip. */
export function TrackSwitches({
  track,
  session,
  group,
}: {
  track: Track;
  session: TrackSession;
  group: InGroup | null;
}) {
  return (
    <Switches
      name={track.name}
      own={session}
      words={(which) => switchWords(which, session[which], group)}
      send={(which, on) => run(`track.${which}`, { trackId: track.id, on })}
    />
  );
}

/** Of a group: for all of its tracks. */
export function GroupSwitches({ group }: { group: InGroup }) {
  return (
    <Switches
      name={group.name}
      own={group}
      words={(which) => ({ title: SIGNS[which === 'mute' ? 'groupMute' : 'groupSolo'], by: '' })}
      send={(which, on) => run(`group.${which}`, { groupId: group.id, on })}
    />
  );
}
