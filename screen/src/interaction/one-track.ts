// MAKE ONE TRACK in the menu of a group: whether it can be done, why not, and the question before
// it. The core says how several tracks become one (one-track.ts in its model); here are the words.
import { tracksOf } from '../../../core/src/model/groups.ts';
import { planOneTrack, working } from '../../../core/src/model/one-track.ts';
import type { OneTrackPlan } from '../../../core/src/model/one-track.ts';
import type { Song, Track, TrackGroup } from '../../../core/src/model/types.ts';
import { membersOf } from './groups.ts';
import type { AskText } from './track-menu.ts';

export interface OneTrackStep {
  /** The tracks that become one. */
  trackIds: string[];
  ask: AskText;
}

const listed = (words: readonly string[]): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const names = (tracks: readonly Track[]) => listed(tracks.map((t) => t.name));

/** What a recording of the tracks takes away: all of it comes back with an undo. */
function lostIn({ playing }: OneTrackPlan): string {
  const clips = playing.flatMap((track) => track.clips);
  const takes = clips.reduce((n, c) => n + (c.kind === 'audio' ? c.takes.length - 1 : 0), 0);
  const fixed = [
    'faders',
    ...(playing.some((track) => working(track.effects).length > 0) ? ['effects'] : []),
    ...(playing.some((track) => track.kind === 'drums') ? ['drum hits'] : []),
  ];
  const left = takes === 1 ? '1 other take is' : `${takes} other takes are`;
  return (
    `Their ${listed(fixed)} cannot be changed after that` +
    (takes > 0 ? `, and ${left} left out.` : '.')
  );
}

function saysWhat(plan: OneTrackPlan): string[] {
  const { how, tracks, playing, reverbInside } = plan;
  if (playing.length === 1) {
    return [`Only ${playing[0]!.name} has clips: it stays, and the empty tracks go.`];
  }
  const empty = tracks.filter((track) => !playing.includes(track));
  const [have, go] = empty.length === 1 ? ['has', 'goes'] : ['have', 'go'];
  return [
    ...(how === 'clips'
      ? [`The clips of ${membersOf(playing.length)} go onto one track that sounds the same.`]
      : [`${membersOf(playing.length)} become one recording that sounds the same.`, lostIn(plan)]),
    ...(reverbInside ? ['The reverb goes into the recording.'] : []),
    ...(empty.length > 0 ? [`${names(empty)} ${have} no clips and ${go} too.`] : []),
  ];
}

/**
 * What MAKE ONE TRACK would do with a group, or `why` it cannot. A track that is muted is not
 * heard now, so it stays out of it and as it is; an empty one goes with the others.
 */
export function oneTrackOf(song: Song, group: TrackGroup): OneTrackStep | { why: string } {
  const members = tracksOf(song, group.id);
  if (members.length < 2) return { why: 'It has only one track' };
  if (song.session.groups[group.id]?.mute) {
    return { why: `${group.name} is muted: switch its M off first` };
  }
  const muted = members.filter((t) => song.session.tracks[t.id]?.mute && t.clips.length > 0);
  const going = members.filter((track) => !muted.includes(track));
  if (going.length < 2) {
    return { why: 'Fewer than two of its tracks are heard: switch M off on the others first' };
  }
  const trackIds = going.map((track) => track.id);
  let plan: OneTrackPlan;
  try {
    plan = planOneTrack(song, trackIds);
  } catch (error) {
    // Whatever the core would refuse, in its words.
    return { why: (error as Error).message };
  }
  const stay =
    muted.length === 1 ? 'is muted and stays as it is' : 'are muted and stay as they are';
  const said = [
    ...saysWhat(plan),
    ...(muted.length > 0 ? [`${names(muted)} ${stay}.`] : []),
    'CTRL+Z undoes it.',
  ];
  return {
    trackIds,
    ask: {
      title: `MAKE ONE TRACK OF ${group.name}?`,
      text: said.join(' '),
      yes: 'MAKE ONE TRACK',
      no: 'CANCEL',
    },
  };
}
