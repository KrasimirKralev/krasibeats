// clip.normalize: measures the loudest sample a clip plays and sets its gain to bring that to a
// level. The recording is only read.
import { UserError } from '../errors.ts';
import { findClips } from '../model/lookup.ts';
import { takePath } from '../model/paths.ts';
import { secondsPerBeat } from '../model/time.ts';
import type { AudioClip, Song } from '../model/types.ts';
import { readWavFrames, readWavInfo } from './wav.ts';

/** Frames read per pass, so long takes never load whole. */
const BLOCK_FRAMES = 65536;
/** The range of `clip.setGain`. */
const MIN_GAIN_DB = -60;
const MAX_GAIN_DB = 12;
/** Below this a clip counts as silent, like a fader at its lowest: its hiss is not worth raising. */
const SILENT_DB = -60;

const toDb = (level: number) => (level > 0 ? 20 * Math.log10(level) : -Infinity);

/** Loudest sample of what a clip plays before its gain: the playing take, its edges and fades. */
async function clipPeak(songDir: string, clip: AudioClip, tempo: number): Promise<number> {
  const take = clip.takes[clip.activeTake] ?? clip.takes[0];
  if (!take) return 0;
  const path = takePath(songDir, take.file);
  const info = await readWavInfo(path).catch(() => {
    throw new UserError(
      `The recording ${take.file} of clip ${clip.name} is missing or cannot be read. ` +
        'Nothing was changed: bring the file back, or leave that clip out',
    );
  });
  const rate = info.sampleRate;
  const first = take.offset * rate;
  const length = clip.length * secondsPerBeat(tempo) * rate;
  const fadeIn = clip.fadeIn * rate;
  const fadeOut = clip.fadeOut * rate;
  const end = Math.min(info.frames, Math.ceil(first + length));
  let peak = 0;
  for (let from = Math.max(0, Math.ceil(first)); from < end; from += BLOCK_FRAMES) {
    const count = Math.min(BLOCK_FRAMES, end - from);
    // The engine plays at most two channels.
    const channels = (await readWavFrames(path, info, from, count)).slice(0, 2);
    for (let i = 0; i < count; i++) {
      const at = from + i - first;
      let level = 0;
      for (const channel of channels) {
        const sample = Math.abs(channel[i]!);
        if (sample > level) level = sample;
      }
      if (at < fadeIn) level *= at / fadeIn;
      if (length - at < fadeOut) level *= (length - at) / fadeOut;
      if (level > peak) peak = level;
    }
  }
  return peak;
}

export interface NormalizeResult {
  /** The clips that got a gain (`db`); silent and drum clips are not in it. */
  clips: { clipId: string; db: number }[];
  note?: string;
}

export async function normalizeClips(
  song: Song,
  songDir: string,
  clipIds: string[],
  peakDb: number,
): Promise<NormalizeResult> {
  const chosen = findClips(song, clipIds).map((ref) => ref.clip);
  const audio = chosen.filter((clip): clip is AudioClip => clip.kind === 'audio');
  if (audio.length === 0) {
    throw new UserError(
      `Only audio clips can be normalized: ${chosen[0]?.name ?? 'this'} is a drum clip`,
    );
  }
  const clips: NormalizeResult['clips'] = [];
  const quiet: { name: string; peak: number }[] = [];
  for (const clip of audio) {
    const peak = toDb(await clipPeak(songDir, clip, song.tempo));
    if (peak <= SILENT_DB) continue;
    // Rounded down, so that the peak never ends above the level asked for.
    const wanted = Math.floor((peakDb - peak) * 100) / 100;
    clip.gain = Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, wanted));
    if (clip.gain < wanted) quiet.push({ name: clip.name, peak: peak + clip.gain });
    clips.push({ clipId: clip.id, db: clip.gain });
  }
  if (clips.length === 0) {
    return { clips, note: 'There is no sound in it, so nothing was changed' };
  }
  const [first] = quiet;
  if (!first) return { clips };
  const most = `+${MAX_GAIN_DB} dB is the most a clip can take`;
  const note =
    quiet.length === 1
      ? `${first.name} is very quiet: ${most}, so its peak is now ${Math.round(first.peak * 10) / 10} dB`
      : `${quiet.length} clips are very quiet: ${most}, so their peaks stay below ${peakDb} dB`;
  return { clips, note };
}
