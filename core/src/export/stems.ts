// export.stems: every track as a file of its own. The engine renders the song it is given, so it
// is given a copy per track in which only that track is heard.
import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileExists } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { resolveInside } from '../model/paths.ts';
import { cloneSong } from '../model/song-factory.ts';
import { fileStamp } from '../model/time.ts';
import { SILENT_DB } from '../model/types.ts';
import type { Beats, Song } from '../model/types.ts';
import { folderName } from '../store/song-store.ts';
import { exportSpan, renderWav } from './render.ts';
import type { ExportJob } from './render.ts';

export interface StemsResult {
  folder: string;
  files: { trackId: string; name: string; file: string }[];
}

/**
 * The song with one track alone, as it leaves its fader. Only settings change, never the tracks,
 * clips or effects themselves: the engine then rebuilds nothing.
 */
export function stemSong(song: Song, trackId: string): Song {
  const copy = cloneSong(song);
  for (const track of copy.tracks) {
    track.reverbSend = SILENT_DB;
    Object.assign(copy.session.tracks[track.id]!, { mute: track.id !== trackId, solo: false });
  }
  for (const group of Object.values(copy.session.groups)) {
    Object.assign(group, { mute: false, solo: false });
  }
  copy.reverb.volume = SILENT_DB;
  copy.master.volume = 0;
  for (const effect of copy.master.effects) effect.on = false;
  return copy;
}

/**
 * Writes exports/<song>-<time>-stems/ with a 24-bit WAV per track that has clips, all over the
 * same span. `give` hands the engine a song; the caller gives it the open one back.
 */
export async function exportStems(
  job: ExportJob,
  give: (song: Song) => void,
  args: { start?: Beats; end?: Beats },
): Promise<StemsResult> {
  const { engine, song, songDir } = job;
  const tracks = song.tracks.filter((t) => t.clips.length > 0);
  if (tracks.length === 0) throw new UserError('Nothing to export yet: the song has no clips');
  const span = exportSpan(song, args.start, args.end);
  if (!engine.connected) throw new UserError('The sound engine is not running');
  const dir = join(songDir, 'exports');
  const stamp = fileStamp(new Date(job.now));
  // Hidden until every track is in it: a half-filled folder must not look like an export.
  const temp = resolveInside(dir, `.render-${stamp}-${randomBytes(3).toString('hex')}`);
  await mkdir(temp, { recursive: true });
  try {
    const files = tracks.map((track, i) => ({
      trackId: track.id,
      name: track.name,
      // The number keeps the order of the song, and two tracks of one name apart.
      file: `${String(i + 1).padStart(2, '0')} ${folderName(track.name, 'TRACK')}.wav`,
    }));
    for (const { trackId, file } of files) {
      give(stemSong(song, trackId));
      await renderWav(job, span, join(temp, file));
    }
    const base = `${folderName(song.name)}-${stamp}-stems`;
    let folder = resolveInside(dir, base);
    for (let n = 2; await fileExists(folder); n++) folder = resolveInside(dir, `${base}-${n}`);
    await rename(temp, folder);
    return { folder, files: files.map((f) => ({ ...f, file: join(folder, f.file) })) };
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}
