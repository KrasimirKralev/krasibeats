// The disk half of audio.import: any sound file ffmpeg reads becomes a WAV in the song's audio/
// folder, at the song's rate, mono or stereo as it was. The file itself is only read.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { FfmpegError, runFfmpeg } from '../audio/ffmpeg.ts';
import { readWavInfo } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { resolveInside, takePath } from '../model/paths.ts';
import { slugify } from '../model/recording.ts';
import { fileStamp } from '../model/time.ts';

/** Two hours, or what fits into a WAV (4 GB) as stereo floats at a high rate. */
const maxSeconds = (sampleRate: number) =>
  Math.min(2 * 60 * 60, Math.floor(4e9 / (sampleRate * 8)));

const NOT_SOUND = 'it is not a sound file, or it is damaged';
const DISK_ERROR = 'the disk reported an error';
const DISK_FULL = 'the disk is full';
const READ_REASONS: Record<string, string> = {
  ENOENT: 'there is no such file',
  ENOTDIR: 'there is no such file',
  EACCES: 'it may not be read',
  EPERM: 'it may not be read',
};

export interface AudioFile {
  /** `audio/<name>.wav` in the song. */
  file: string;
  /** The file's own name, for its clip and track. */
  name: string;
  seconds: number;
}

export interface DecodeOptions {
  ffmpeg: string;
  songDir: string;
  sampleRate: number;
  now: number;
}

/** The file's name without its ending, fit for a clip and a track. */
export function soundName(path: string): string {
  const name = basename(path, extname(path))
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    // Never half a character at the cut.
    .replace(/[\ud800-\udbff]$/, '');
  return name || 'AUDIO';
}

/** Why `path` cannot even be opened, before ffmpeg sees it; a pipe or a device never ends. */
export async function whyNotReadable(path: string): Promise<string | null> {
  if (!isAbsolute(path)) return 'its full path is needed';
  try {
    const info = await stat(path);
    if (info.isDirectory()) return 'it is a folder, not a file';
    if (!info.isFile()) return 'it is not a file';
    if (info.size === 0) return 'the file is empty';
    await access(path, constants.R_OK);
    return null;
  } catch (error) {
    return READ_REASONS[(error as NodeJS.ErrnoException).code ?? ''] ?? DISK_ERROR;
  }
}

/** Why ffmpeg made nothing of a file. */
export function whyNotDecoded(error: unknown): string {
  if (error instanceof FfmpegError) {
    if (/matches no streams/i.test(error.stderr)) return 'there is no sound in it';
    return /no space left on device/i.test(error.stderr) ? DISK_FULL : NOT_SOUND;
  }
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ENOSPC') return DISK_FULL;
  return code ? DISK_ERROR : NOT_SOUND;
}

/** An empty hidden file in audio/ for ffmpeg to write into: a folder that takes none says so here. */
async function newTemp(songDir: string): Promise<string> {
  const dir = join(songDir, 'audio');
  const temp = resolveInside(dir, `.import-${randomBytes(4).toString('hex')}.wav`);
  try {
    await mkdir(dir, { recursive: true });
    await (await open(temp, 'wx')).close();
    return temp;
  } catch (error) {
    log.error('Import: the song folder takes no new file', error);
    throw new UserError(
      "Could not write into the song's folder, so nothing was imported. " +
        'Free disk space and try again',
    );
  }
}

/** Takes a name nobody has in audio/ (an empty file until the sound is moved onto it). */
async function takeName(songDir: string, path: string, now: number): Promise<string> {
  // Not `…-take-9-…`: a name like that would raise the number of the next recorded take.
  const slug = slugify(soundName(path)).replaceAll('-take-', '-take');
  const base = `audio/${slug}-import-${fileStamp(new Date(now))}`;
  for (let n = 1; ; n += 1) {
    const file = n === 1 ? `${base}.wav` : `${base}-${n}.wav`;
    try {
      await (await open(takePath(songDir, file), 'wx')).close();
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/** Reads one file into the song's audio/, or says in plain words why that is not possible. */
export async function decodeAudioFile(
  path: string,
  opts: DecodeOptions,
): Promise<AudioFile | { why: string }> {
  const why = await whyNotReadable(path);
  if (why) return { why };
  const max = maxSeconds(opts.sampleRate);
  const temp = await newTemp(opts.songDir);
  try {
    await runFfmpeg(opts.ffmpeg, [
      ...['-v', 'error', '-y'],
      // A playlist dressed as a sound file must not make it fetch anything from the network.
      ...['-protocol_whitelist', 'file', '-i', `file:${path}`],
      // The first sound of a video, or of a file with a cover picture.
      ...['-map', '0:a:0', '-map_metadata', '-1'],
      '-af',
      `aformat=sample_fmts=flt:sample_rates=${opts.sampleRate}:channel_layouts=mono|stereo`,
      ...['-t', String(max + 1), '-c:a', 'pcm_f32le', '-f', 'wav', temp],
    ]);
    const { frames, sampleRate } = await readWavInfo(temp);
    if (frames === 0) return { why: NOT_SOUND };
    if (frames > max * sampleRate) {
      return { why: `it is longer than ${Math.floor(max / 60)} minutes: cut it into parts first` };
    }
    await syncFile(temp);
    const file = await takeName(opts.songDir, path, opts.now);
    await rename(temp, takePath(opts.songDir, file));
    return { file, name: soundName(path), seconds: frames / sampleRate };
  } catch (error) {
    if (error instanceof FfmpegError && error.stopped) {
      throw new UserError(`Could not import ${basename(path)}: the program is closing`);
    }
    log.warn(`Import: ${path} could not be decoded`, String((error as Error).message));
    return { why: whyNotDecoded(error) };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

/** On disk before the song names it: song.json is synced too, and must not outlive its sound. */
async function syncFile(path: string): Promise<void> {
  const fh = await open(path, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}
