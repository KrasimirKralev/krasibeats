// Where a take begins to change its track. REC starts with the loop, or bars before the part, and
// the player waits: those bars are recorded too, but silence does not cover an older recording.
import { firstSound, playingLevel } from './audio/first-sound.ts';
import { log } from './log.ts';
import { clipEnd } from './model/lookup.ts';
import { takePath } from './model/paths.ts';
import type { LandingTake } from './model/recording.ts';
import { beatsPerBar, EPS, secondsPerBeat } from './model/time.ts';
import type { AudioClip, Beats, Song } from './model/types.ts';

/** The clip starts on a sixteenth, so that it can still be dragged along the grid. */
const LINE_BEATS = 0.25;
/** The attack of a note begins just before the level says so. */
const ATTACK_SECONDS = 0.01;

/**
 * The beat of the first note, when the player waited for it over an older recording that plays
 * there; undefined when the take begins where REC was pressed (`from`), as it does otherwise.
 */
export async function playedFrom(
  songDir: string,
  song: Song,
  take: LandingTake,
): Promise<Beats | undefined> {
  try {
    return await firstNoteOver(songDir, song, take);
  } catch (error) {
    log.warn(`Take ${take.file} begins where REC was pressed: it could not be listened to`, error);
    return undefined;
  }
}

async function firstNoteOver(
  songDir: string,
  song: Song,
  take: LandingTake,
): Promise<Beats | undefined> {
  // The rounds of a loop are cut at its ends.
  if (take.loop) return undefined;
  const spb = secondsPerBeat(song.tempo);
  const from = Math.max(take.start, take.from);
  const end = take.start + take.seconds / spb;
  const track = song.tracks.find((t) => t.id === take.trackId);
  const older = (track?.clips ?? []).filter(
    (c): c is AudioClip => c.kind === 'audio' && c.start < end - EPS && clipEnd(c) > from + EPS,
  );
  if (older.length === 0) return undefined;

  const file = takePath(songDir, take.file);
  const countIn = (from - take.start) * spb;
  const level = await playingLevel(file, countIn);
  const sound = await firstSound(file, level, countIn);
  // Nothing heard: it may only be very quiet, and nothing recorded may vanish.
  if (sound === null) return undefined;
  const note = take.start + (sound - ATTACK_SECONDS) / spb;
  const start = Math.floor(note / LINE_BEATS) * LINE_BEATS;
  if (start <= from + EPS) return undefined;

  const rest = beatsPerBar(song.timeSig) / 2 + EPS;
  let covers = false;
  for (const clip of older) {
    const head = Math.max(clip.start, from);
    if (head >= start - EPS) continue;
    const old = clip.takes[clip.activeTake]!;
    const second = (beat: Beats) => old.offset + (beat - clip.start) * spb;
    const until = Math.min(clipEnd(clip), start);
    // Listened to at the same level: it is the same input. A file that is gone plays nothing.
    const plays = await firstSound(
      takePath(songDir, old.file),
      level,
      second(head),
      second(until),
    ).catch(() => null);
    if (plays === null) continue;
    const begins = clip.start + (plays - old.offset) / spb;
    const before = start - begins;
    // A try of the same place that came in a little sooner leaves no scrap before the new one:
    // it goes along, from where its clip begins. At least half of it lies under the new one; the
    // end of the part before, or a pick-up, does not, and plays on.
    if (before <= rest && clipEnd(clip) - start >= before) {
      return head > from + EPS ? head : undefined;
    }
    covers = true;
  }
  return covers ? start : undefined;
}
