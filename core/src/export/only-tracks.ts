// The song that the engine is given when it has to render some of its tracks and nothing else.
import { cloneSong } from '../model/song-factory.ts';
import { SILENT_DB } from '../model/types.ts';
import type { Song } from '../model/types.ts';

/**
 * The song with these tracks alone, as they leave their faders and before the master; with `reverb`
 * also what the reverb bus makes of them. Only settings change, never the tracks, clips or effects
 * themselves: the engine then rebuilds nothing.
 */
export function onlyTracks(song: Song, trackIds: readonly string[], { reverb = false } = {}): Song {
  const copy = cloneSong(song);
  for (const track of copy.tracks) {
    const heard = trackIds.includes(track.id);
    if (!heard || !reverb) track.reverbSend = SILENT_DB;
    Object.assign(copy.session.tracks[track.id]!, { mute: !heard, solo: false });
  }
  for (const group of Object.values(copy.session.groups)) {
    Object.assign(group, { mute: false, solo: false });
  }
  if (!reverb) copy.reverb.volume = SILENT_DB;
  copy.master.volume = 0;
  for (const effect of copy.master.effects) effect.on = false;
  return copy;
}
