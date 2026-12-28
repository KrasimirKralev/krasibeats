// The bass written to a recording: the BASS button of a track, and what its notes panel sends.
// Making is `bass.fromTrack` alone, changing `bass.write` alone, so the window never writes a note
// the agent could not.
import type { BassNote, BassSound } from '../../core/src/audio/parts-types.ts';
import type { AudioClip, Track } from '../../core/src/model/types.ts';
import { bassOpen, chooseLater, makePart } from './actions.ts';
import { ApiError, call } from './api/client.ts';
import { endJob, run, server, setUi, startJob, toast, toastDone, ui } from './api/store.ts';
import type { BassNotes, PartResult } from './api/types.ts';
import { bassAt, bassButton, bassesOver, withoutBass } from './interaction/bass-roll.ts';
import { counted } from './interaction/format.ts';
import { partToast } from './interaction/track-menu.ts';

/** Whether this written bass was read from that track. */
async function readFrom(clip: AudioClip, trackId: string): Promise<boolean> {
  try {
    const { result } = await call<BassNotes>('bass.notes', { clipId: clip.id });
    return result.source?.trackId === trackId;
  } catch (err) {
    // Its notes file is damaged or gone: that bass has nothing to show, another one may.
    if (!(err instanceof ApiError)) throw err;
    return false;
  }
}

/**
 * The BASS button of a track. On a guitar: a bass to what was recorded there and has none yet, or
 * else the notes of the bass it has. On the track of a written bass: its notes.
 */
export async function openBass(track: Track, at: { x: number; y: number }): Promise<void> {
  if (bassButton(track) === 'notes') {
    setUi(bassOpen(bassAt(track.clips, ui.get().cursor)!.id));
    return;
  }
  const { song, songDir } = server.get();
  if (!song) return;
  const choose = chooseLater();
  const over = bassesOver(song, track);
  const its = await Promise.all(over.map((clip) => readFrom(clip, track.id)));
  if (server.get().songDir !== songDir) return;
  const basses = over.filter((_, i) => its[i]);
  const bare = withoutBass(track, basses);
  if (bare) await makePart('bass', track, at, basses.length ? bare : {});
  else choose(bassOpen(bassAt(basses, ui.get().cursor)!.id));
}

export interface BassHow {
  style: string;
  sound: BassSound;
  transpose?: number;
  feel?: string;
}

/**
 * The same bass read from the guitar once more, another way: a new take of its clip, so the ways
 * can be compared with the take switch and none is lost. The rev the song has with it, or null.
 */
export async function readAgain(
  bass: { clip: AudioClip; trackId: string },
  source: Track,
  how: BassHow,
): Promise<number | null> {
  const job = startJob(source.id, 'bass');
  if (job === null) return null;
  const { clip, trackId } = bass;
  const res = await run<PartResult>('bass.fromTrack', {
    sourceTrackId: source.id,
    start: clip.start,
    end: clip.start + clip.length,
    targetTrackId: trackId,
    ...how,
  });
  endJob(job);
  if (res) toastDone(partToast(res.result.summary));
  return res?.rev ?? null;
}

/**
 * The notes as they are in the panel, or the same ones with another sound: a new take. `takeId` is
 * the take they were made from: when the agent has made another one meanwhile, nothing is written.
 */
export async function writeBass(
  clipId: string,
  takeId: string | undefined,
  notes: readonly BassNote[],
  sound: BassSound,
): Promise<{ rev: number } | null> {
  if (notes.length === 0) {
    toast('A bass needs a note: delete its clip instead');
    return null;
  }
  const res = await run<{ notes: number }>('bass.write', { clipId, takeId, notes, sound });
  const under = res ? notes.length - res.result.notes : 0;
  if (under > 0) toast(`${counted(under, 'note')} left out: a bass plays one note at a time`);
  return res;
}
