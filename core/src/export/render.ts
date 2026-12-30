// What every export starts with: the stretch to export, and the engine rendering it to a WAV.
import type { Engine } from '../engine/engine.ts';
import { UserError } from '../errors.ts';
import { clipEnd } from '../model/lookup.ts';
import type { Beats, Song } from '../model/types.ts';

/** The song as it was when the export was asked for. */
export interface ExportJob {
  engine: Engine;
  song: Song;
  songDir: string;
  now: number;
}

export interface Span {
  from: Beats;
  to: Beats;
}

/** Default span: from 0 to the end of the last clip plus a 2 s tail (in beats). */
export function exportSpan(song: Song, start?: Beats, end?: Beats): Span {
  const from = start ?? 0;
  let to = end;
  if (to === undefined) {
    const last = Math.max(0, ...song.tracks.flatMap((t) => t.clips.map(clipEnd)));
    if (last === 0) throw new UserError('Nothing to export yet: the song has no clips');
    to = last + (2 * song.tempo) / 60;
  }
  if (to - from <= 0) throw new UserError('The export end must be after its start');
  return { from, to };
}

/**
 * The engine writes the span of the song it holds into `file`: a WAV at the song's rate, of 24 bits
 * or, with `float`, one that is not cut off at full scale.
 */
export async function renderWav(
  { engine, song }: ExportJob,
  span: Span,
  file: string,
  { float = false } = {},
) {
  // It would render the song it has instead: a stem with the sound of the track before.
  if (!(await engine.songSynced())) {
    throw new UserError(
      'The sound engine did not take the song, so nothing was exported (details are in the core log)',
    );
  }
  try {
    await engine.request({
      type: 'render',
      ...span,
      file,
      sampleRate: song.sampleRate,
      ...(float ? { float } : {}),
    });
  } catch (error) {
    throw new UserError(`The sound engine could not render: ${(error as Error).message}`);
  }
}
