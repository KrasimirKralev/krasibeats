// export.mp3 and export.wav: the engine renders the song, ffmpeg writes the file and
// measures how loud it is.
import { randomBytes } from 'node:crypto';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { FfmpegError, runFfmpeg } from '../audio/ffmpeg.ts';
import { fileExists } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { resolveInside } from '../model/paths.ts';
import { fileStamp } from '../model/time.ts';
import { folderName } from '../store/song-store.ts';
import { measureLoudness, writeForStreaming } from './loudness.ts';
import type { Loudness } from './loudness.ts';
import { exportSpan, renderWav } from './render.ts';
import type { ExportJob } from './render.ts';

export const LOUDNESS = ['mix', 'streaming'] as const;

export interface SongFileArgs {
  start?: number;
  end?: number;
  /** mix = the sound as it is (default); streaming = -14 LUFS, no true peak above -1 dB. */
  loudness?: (typeof LOUDNESS)[number];
}

const FORMATS = {
  mp3: { codec: ['-c:a', 'libmp3lame', '-b:a', '320k'], failed: 'MP3 encoding failed' },
  wav: { codec: ['-c:a', 'pcm_s24le'], failed: 'Writing the WAV failed' },
};

/** Writes exports/<song>-<time>.<format> and says how loud that file is. */
export async function exportSongFile(
  job: ExportJob,
  ffmpeg: string,
  format: keyof typeof FORMATS,
  args: SongFileArgs,
): Promise<{ file: string } & Loudness> {
  const { engine, song, songDir } = job;
  const { codec, failed } = FORMATS[format];
  const span = exportSpan(song, args.start, args.end);
  if (!engine.connected) throw new UserError('The sound engine is not running');
  const dir = join(songDir, 'exports');
  await mkdir(dir, { recursive: true });
  const stamp = fileStamp(new Date(job.now));
  // Hidden until it is finished: a half-written file must not look like an export.
  const hidden = `.render-${stamp}-${randomBytes(3).toString('hex')}`;
  const render = resolveInside(dir, `${hidden}.wav`);
  const temp = resolveInside(dir, `${hidden}-out.${format}`);
  const write = async (filter?: string): Promise<Loudness> => {
    await runFfmpeg(ffmpeg, [
      ...['-v', 'error', '-y', '-i', render, ...(filter ? ['-af', filter] : [])],
      ...[...codec, '-metadata', `title=${song.name}`, temp],
    ]);
    return measureLoudness(ffmpeg, temp);
  };
  try {
    await renderWav(job, span, render);
    const loudness =
      args.loudness === 'streaming'
        ? await writeForStreaming(await measureLoudness(ffmpeg, render), song.sampleRate, write)
        : await write();
    const base = `${folderName(song.name)}-${stamp}`;
    let file = resolveInside(dir, `${base}.${format}`);
    for (let n = 2; await fileExists(file); n++) {
      file = resolveInside(dir, `${base}-${n}.${format}`);
    }
    await rename(temp, file);
    return { file, ...loudness };
  } catch (error) {
    if (!(error instanceof FfmpegError)) throw error;
    log.error(`Export: ${failed}`, error.stderr || error.message);
    throw new UserError(`${failed}: ${error.message}`);
  } finally {
    for (const path of [render, temp]) await unlink(path).catch(() => {});
  }
}
