// Several tracks become one that sounds as they did together: whether they can, and how. The window
// asks the same questions, so nothing here needs more than the song.
import { UserError } from '../errors.ts';
import { EFFECT_LABELS, EFFECT_PARAMS } from './effects.ts';
import { switchesOf, tracksOf } from './groups.ts';
import { clipEnd, findTrack } from './lookup.ts';
import { beatsPerBar, EPS } from './time.ts';
import { SILENT_DB } from './types.ts';
import type { Beats, Clip, Effect, EffectType, Song, Track, TrackGroup } from './types.ts';

/** From where to where something plays. */
export interface Stretch {
  from: Beats;
  to: Beats;
}

export interface OneTrackPlan {
  /** The tracks that go, in the order of the song. */
  tracks: Track[];
  /** Those of them with clips: the first says where the new track is. */
  playing: Track[];
  /** The clips go on one track as they are, or a recording of them does. */
  how: 'clips' | 'recording';
  /** The reverb of the tracks is in the recording, and the new track sends nothing to the bus. */
  reverbInside: boolean;
  /** What the new track is called when nobody says it. */
  name: string;
  stretches: Stretch[];
  /** All that the sound depends on: another text, another sound. */
  sound: string;
}

/** They answer to how loud all is that comes in: two sounds through one are not two through two. */
const BY_LEVEL: readonly EffectType[] = ['gate', 'compressor', 'limiter'];

export const working = (effects: readonly Effect[]): Effect[] => effects.filter((e) => e.on);

const byLevel = (effects: readonly Effect[]): Effect | undefined =>
  working(effects).find((effect) => BY_LEVEL.includes(effect.type));

export const paramOf = ({ type, params }: Effect, name: string): number =>
  params[name] ?? EFFECT_PARAMS[type][name]!.default;

const sendOf = (track: Track): number => Math.max(track.reverbSend, SILENT_DB);

/** All that makes the sound of a track besides its clips. */
const soundOf = (track: Track): string =>
  JSON.stringify([
    ...[track.kind, track.volume, track.pan, sendOf(track)],
    working(track.effects).map((effect) => [
      effect.type,
      Object.keys(EFFECT_PARAMS[effect.type]).map((name) => paramOf(effect, name)),
    ]),
  ]);

/** The stretches that clips cover, in order; a pause shorter than `pause` does not end one. */
function stretchesOf(clips: readonly Clip[], pause: Beats): Stretch[] {
  const out: Stretch[] = [];
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && clip.start < last.to + pause) last.to = Math.max(last.to, clipEnd(clip));
    else out.push({ from: clip.start, to: clipEnd(clip) });
  }
  return out;
}

const overlap = (clips: readonly Clip[]): boolean => stretchesOf(clips, -EPS).length < clips.length;

const fitTogether = (playing: readonly Track[]): boolean =>
  new Set(playing.map(soundOf)).size === 1 &&
  (playing.length === 1 ||
    (!byLevel(playing[0]!.effects) && !overlap(playing.flatMap((track) => track.clips))));

/** What is not heard now would be gone from the one track, or be heard from then on. */
function refuseUnheard(song: Song, tracks: readonly Track[], playing: readonly Track[]): void {
  const muted = playing.find((track) => switchesOf(song, track).mute);
  if (muted) {
    const own = song.session.tracks[muted.id]?.mute === true;
    const group = own ? undefined : song.groups.find((g) => g.id === muted.groupId);
    const [name, them] = group ? [group.name, 'its tracks'] : [muted.name, 'it'];
    throw new UserError(`${name} is muted: switch its M off, or leave ${them} out`);
  }
  // An empty one counts too: when the only solo goes with it, all the rest of the song is heard.
  const solo = (track: Track) => switchesOf(song, track).solo;
  if (tracks.some(solo) && !playing.every(solo)) {
    throw new UserError(
      'Some of these tracks are on solo and some are not: switch S on for all of them, or for none',
    );
  }
}

function refuseUnrecordable(song: Song, playing: readonly Track[], reverbInside: boolean): void {
  const down = playing.find((track) => track.volume <= SILENT_DB);
  if (down) {
    throw new UserError(
      `The fader of ${down.name} is all the way down, so nothing of it would be on the one track: ` +
        'move it up, or leave the track out',
    );
  }
  const effect = reverbInside ? byLevel(song.reverb.effects) : undefined;
  if (effect) {
    const label = EFFECT_LABELS[effect.type];
    throw new UserError(
      `These tracks send different amounts to the reverb, and the ${label} on REVERB works on all ` +
        `of them together: give them the same reverb send, or switch the ${label} off`,
    );
  }
}

/** The group that these tracks are, all of it and nothing else. */
export function groupOf(song: Song, tracks: readonly Track[]): TrackGroup | undefined {
  const group = song.groups.find((g) => g.id === tracks[0]!.groupId);
  const together =
    group &&
    tracks.every((track) => track.groupId === group.id) &&
    tracksOf(song, group.id).length === tracks.length;
  return together ? group : undefined;
}

export function planOneTrack(song: Song, trackIds: readonly string[]): OneTrackPlan {
  const chosen = new Set(trackIds.map((id) => findTrack(song, id)));
  const tracks = song.tracks.filter((track) => chosen.has(track));
  if (tracks.length < 2) throw new UserError('Choose at least two tracks to make one of them');
  const playing = tracks.filter((track) => track.clips.length > 0);
  if (playing.length === 0) {
    throw new UserError('There are no clips on these tracks: nothing to make one track of');
  }
  refuseUnheard(song, tracks, playing);
  const how = fitTogether(playing) ? 'clips' : 'recording';
  const reverbInside = how === 'recording' && new Set(playing.map(sendOf)).size > 1;
  if (how === 'recording') refuseUnrecordable(song, playing, reverbInside);
  const sound = JSON.stringify([
    ...[how, reverbInside, song.tempo, song.timeSig, song.sampleRate],
    playing.map((track) => [track.id, soundOf(track), track.clips]),
    reverbInside ? song.reverb : null,
  ]);
  return {
    ...{ tracks, playing, how, reverbInside, sound },
    name: (groupOf(song, tracks) ?? playing[0]!).name,
    stretches: stretchesOf(
      playing.flatMap((track) => track.clips),
      beatsPerBar(song.timeSig) - EPS,
    ),
  };
}
