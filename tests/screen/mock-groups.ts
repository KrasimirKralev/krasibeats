// Mock core commands: groups of tracks, and where a track goes among them. The core's own functions do
// the work, so a test on it says something about the real one.
import {
  changeGroup,
  createGroup,
  moveGroup,
  moveTrack,
  removeGroup,
  setGroupFlag,
  setGroupVolume,
} from '../../core/src/model/group-ops.ts';
import { makeOneTrack } from '../../core/src/model/one-track-ops.ts';
import { planOneTrack } from '../../core/src/model/one-track.ts';
import type { GroupSession } from '../../core/src/model/types.ts';
import type { MockHandlers, MockKit } from './mock-kit.ts';

export function groupHandlers({ edit, session }: MockKit): MockHandlers {
  const flag =
    (name: keyof GroupSession): MockHandlers[string] =>
    (a) =>
      session((s) => setGroupFlag(s, a.groupId, name, a.on));
  return {
    'group.create': (a) => {
      let groupId = '';
      edit('Group tracks', (s) => void (groupId = createGroup(s, a.trackIds, a.name)));
      return { groupId };
    },
    'group.set': ({ groupId, ...change }) =>
      edit('Change group', (s) => changeGroup(s, groupId, change)),
    'group.remove': (a) => edit('Ungroup tracks', (s) => removeGroup(s, a.groupId)),
    'group.move': (a) => edit('Move group', (s) => moveGroup(s, a.groupId, a.toIndex)),
    'group.setVolume': (a) => {
      let db = 0;
      edit('Change group volume', (s) => void (db = setGroupVolume(s, a.groupId, a.db)));
      return { db };
    },
    'group.mute': flag('mute'),
    'group.solo': flag('solo'),
    'group.open': flag('open'),
    'track.consolidate': (a) => {
      const made = { trackId: '', how: '', reverbInside: false };
      edit('Make one track', (s) => {
        const plan = planOneTrack(s, a.trackIds);
        const { how, reverbInside, stretches } = plan;
        const recorded = { file: 'audio/one-joined.wav', start: 0, stretches };
        const trackId = makeOneTrack(s, plan, {
          name: a.name,
          ...(how === 'recording' && { recorded }),
        });
        Object.assign(made, { trackId, how, reverbInside });
      });
      return made;
    },
    'track.move': (a) =>
      edit('move track', (s) => {
        // The core takes any place; one that is not in the list is a mistake of the window.
        if (a.toIndex < 0 || a.toIndex >= s.tracks.length) throw new Error('bad move');
        moveTrack(s, a.trackId, a.toIndex, a.groupId);
      }),
  };
}
