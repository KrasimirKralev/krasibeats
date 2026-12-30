// Argument pieces shared by the command definitions.
import { MAX_BEAT } from '../model/limits.ts';
import { MIN_CLIP_BEATS } from '../model/time.ts';
import { arr, num, str } from './validate.ts';

export const trackId = str({ description: 'Track id (see song_summary)' });
export const groupId = str({ description: 'Group id (see song_summary)' });
export const clipId = str({ description: 'Clip id (see song_summary)' });
export const clipIds = arr(str(), { minItems: 1, maxItems: 2000, description: 'Clip ids' });
export const trackIds = arr(str(), { minItems: 1, maxItems: 1000, description: 'Track ids' });
export const beat = (
  description = 'Beats (quarter notes) from the song start; bar n starts at (n-1)*beatsPerBar',
) => num({ min: 0, max: MAX_BEAT, description });
export const length = num({ min: MIN_CLIP_BEATS, max: MAX_BEAT, description: 'Length in beats' });
export const name = str({ maxLength: 100, description: 'Name' });
export const db = (description = 'dB, -60 (silent) to +6') =>
  num({ min: -60, max: 6, description });
export const target = str({ description: "Track id, 'reverb' or 'master'" });
export const effectId = str({ description: 'Effect id' });
export const markerId = str({ description: 'Marker id' });
