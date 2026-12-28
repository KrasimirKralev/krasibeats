// range.effect: an effect for one stretch (an intro, a break, the last bar). Effects stand on whole
// tracks, so the stretch moves to a track of its own right below, with the same sound, and the
// effect goes at the end of its chain. No audio file is touched.
import { UserError } from '../errors.ts';
import { canSplitAt, clipSeconds } from '../model/clip-core.ts';
import { mergeJoin, takesLostByJoin } from '../model/clip-ops.ts';
import { clipEnd, findTrack } from '../model/lookup.ts';
import { rangeSplit } from '../model/range-ops.ts';
import { makeEffect } from '../model/song-factory.ts';
import { beatsPerBar, beatsToSeconds, MIN_CLIP_BEATS } from '../model/time.ts';
import { freeName, trackLike } from '../model/track-ops.ts';
import type { AudioClip, Beats, Effect, Song, Track } from '../model/types.ts';
import { listed } from './balance.ts';
import { barsWord } from './parts.ts';

export const STRETCH_STYLES = ['radio', 'echo', 'space', 'swell'] as const;
export type StretchStyle = (typeof STRETCH_STYLES)[number];

/** What a style adds at the end of the chain. */
function effectsFor(style: StretchStyle, tempo: number): Effect[] {
  switch (style) {
    case 'radio':
      return [
        makeEffect('eq', {
          ...{ lowFreq: 400, lowGain: -18, mid1Freq: 900, mid1Gain: 5, mid1Q: 0.8 },
          ...{ highFreq: 3500, highGain: -18 },
        }),
      ];
    case 'echo': {
      // A dotted eighth, so that the echoes fall between the eighths that are played.
      const time = Math.round(beatsToSeconds(0.75, tempo) * 1000);
      return [
        makeEffect('delay', { time, feedback: 40, mix: 35 }),
        makeEffect('reverb', { size: 40, mix: 15 }),
      ];
    }
    case 'space':
      return [makeEffect('reverb', { size: 90, damping: 40, mix: 55 })];
    case 'swell':
      return [];
  }
}

const SPACE_FADE_BARS = 2;

/** What the player reads, for one track and for several. */
const SOUNDS: Record<StretchStyle, [one: string, more: string]> = {
  radio: ['sounds like a small radio', 'sound like a small radio'],
  echo: ['echoes in time with the song', 'echo in time with the song'],
  space: ['comes in from a big room', 'come in from a big room'],
  swell: ['swells up from nothing', 'swell up from nothing'],
};

export interface StretchEffect {
  trackIds: string[];
  start: Beats;
  end: Beats;
  style: StretchStyle;
}

export function effectForStretch(
  song: Song,
  { trackIds, start, end, style }: StretchEffect,
): { tracks: { trackId: string; from: string }[]; text: string } {
  const asked = [...new Set(trackIds)].map((id) => findTrack(song, id));
  const drums = asked.find((track) => track.kind === 'drums');
  if (drums) {
    throw new UserError(
      `${drums.name} is a drum track: an effect for a stretch works on recordings only`,
    );
  }
  for (const track of asked) refuseInFade(track, [start, end], song.tempo);
  rangeSplit(song, trackIds, start, end);
  const names = { from: [] as string[], own: [] as string[], resting: [] as string[] };
  const tracks: { trackId: string; from: string }[] = [];
  for (const track of asked) {
    // Cut at both ends, a clip lies in the stretch or beside it, but for less than a tick.
    const inside = track.clips.filter(
      (clip) => clip.start > start - MIN_CLIP_BEATS && clipEnd(clip) < end + MIN_CLIP_BEATS,
    ) as AudioClip[];
    if (inside.length === 0) {
      names.resting.push(track.name);
      continue;
    }
    const own = trackLike(song, track, freeName(song, `${track.name} ${style.toUpperCase()}`));
    // Unlike a second track to play on, this one is a part of the first: when that is muted, or is
    // the only one to be heard, so is this.
    const { mute = false, solo = false } = song.session.tracks[track.id] ?? {};
    Object.assign(song.session.tracks[own.id]!, { mute, solo });
    own.clips = inside;
    track.clips = track.clips.filter((clip) => !inside.includes(clip as AudioClip));
    own.effects.push(...effectsFor(style, song.tempo));
    if (style === 'space') {
      const most = beatsToSeconds(SPACE_FADE_BARS * beatsPerBar(song.timeSig), song.tempo);
      fadeIn(inside[0]!, most, song.tempo);
    }
    if (style === 'swell') swell(song, own);
    names.from.push(track.name);
    names.own.push(own.name);
    tracks.push({ trackId: own.id, from: track.id });
  }
  const bars = barsWord(start, end, song.timeSig);
  if (tracks.length === 0) {
    throw new UserError(`There is no recording of ${listed(names.resting)} in ${bars}`);
  }
  const one = tracks.length === 1;
  const text = [
    `In ${bars} ${listed(names.from)} ${SOUNDS[style][one ? 0 : 1]} now.`,
    `That part has its own ${one ? 'track' : 'tracks'} right below, ${listed(names.own)};`,
    'the rest is as it was.',
  ];
  if (names.resting.length > 0) {
    text.push(`${listed(names.resting)} ${names.resting.length === 1 ? 'rests' : 'rest'} there.`);
  }
  return { tracks, text: text.join(' ') };
}

/** A shorter fade only keeps an edge from clicking. */
const HEARD_FADE_SECONDS = 0.05;

/**
 * A cut takes the fades off both sides of it, so inside a fade it would change the sound outside of
 * the stretch as well.
 */
function refuseInFade(track: Track, edges: Beats[], tempo: number): void {
  for (const clip of track.clips as AudioClip[]) {
    for (const edge of edges) {
      if (!canSplitAt(clip, edge)) continue;
      const before = beatsToSeconds(edge - clip.start, tempo);
      const after = beatsToSeconds(clipEnd(clip) - edge, tempo);
      const cuts = (fade: number, length: number) => fade > HEARD_FADE_SECONDS && length < fade;
      const [way, whole] = cuts(clip.fadeIn, before)
        ? ['in', 'starts after it']
        : cuts(clip.fadeOut, after)
          ? ['out', 'ends before it']
          : [];
      if (!way) continue;
      throw new UserError(
        `${track.name} fades ${way} over the edge of that stretch: choose one that ${whole} or ` +
          'takes in all of the fade, or make the fade shorter first',
      );
    }
  }
}

/** Fades a clip in over up to `most` seconds; a fade it has already may be longer. */
function fadeIn(clip: AudioClip, most: number, tempo: number): void {
  const room = clipSeconds(clip, tempo) - clip.fadeOut;
  clip.fadeIn = Math.max(clip.fadeIn, Math.min(most, room));
}

/** One rise from nothing over all the clips of a track. */
function swell(song: Song, track: Track): void {
  const ids = track.clips.map((clip) => clip.id);
  // Pieces of one take close again, so that it rises in one line through the old cuts.
  if (ids.length > 1 && takesLostByJoin(song, ids).length === 0) {
    mergeJoin(song, { track, clips: [...track.clips] });
  }
  const clips = track.clips as AudioClip[];
  const from = clips[0]!.start;
  const height = (beat: Beats) => (beat - from) / (clipEnd(clips.at(-1)!) - from);
  // A fade can only begin at nothing: the first clip fades in, each later one stands at the height
  // that the line has in its middle.
  clips.forEach((clip, i) => {
    if (i === 0) fadeIn(clip, Infinity, song.tempo);
    const to = i === 0 ? height(clipEnd(clip)) : height(clip.start + clip.length / 2);
    clip.gain = Math.max(-60, clip.gain + 20 * Math.log10(to));
  });
}
