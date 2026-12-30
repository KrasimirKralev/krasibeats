// Mock core commands: clips, markers, import, quantize, track copies. Each answers and refuses as
// docs/api.md says the core does, so a test on it says something about the real one.
import { basename, extname } from 'node:path';
import { quantizeDrums } from '../../core/src/model/drum-ops.ts';
import { addTrack, doubleTrack, duplicateTrack, freeName } from '../../core/src/model/track-ops.ts';
import type { AudioClip, Clip, Marker, Song, Track } from '../../core/src/model/types.ts';
import { amplitudeAt } from './fixture.ts';
import type { MockHandlers, MockKit } from './mock-kit.ts';

function findClip(song: Song, clipId: string): { clip: Clip; track: Track } {
  for (const track of song.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { clip, track };
  }
  throw new Error(`No clip ${clipId}`);
}

function findAudio(song: Song, clipId: string): { clip: AudioClip; track: Track } {
  const { clip, track } = findClip(song, clipId);
  if (clip.kind !== 'audio') throw new Error(`Clip ${clip.name} is not an audio clip`);
  return { clip, track };
}

function findMarker(song: Song, markerId: string): Marker {
  const marker = song.markers.find((m) => m.id === markerId);
  if (!marker) throw new Error(`No marker ${markerId}`);
  return marker;
}

const between = (v: number, min: number, max: number, what: string) => {
  if (!Number.isFinite(v) || v < min || v > max)
    throw new Error(`${what} must be from ${min} to ${max}`);
};

export function arrangeHandlers(kit: MockKit): MockHandlers {
  const { core, edit } = kit;
  const spb = () => 60 / core.song.tempo;
  /** The loudest point of what a clip plays, 0..1. */
  const peakOf = (clip: AudioClip, track: Track) => {
    let peak = 0;
    for (let b = clip.start; b < clip.start + clip.length; b += 0.1)
      peak = Math.max(peak, amplitudeAt(track.id, b));
    return peak;
  };

  const refuseWhileRecording = () => {
    if (kit.transport().recording) throw new Error('Stop recording first');
  };

  return {
    'clip.rename': (a) => {
      if (!a.name || a.name.length > 100) throw new Error('name must have 1 to 100 characters');
      edit('Rename clip', (s) => void (findClip(s, a.clipId).clip.name = a.name));
      return {};
    },
    'clip.setGain': (a) => {
      between(a.db, -60, 12, 'db');
      findAudio(core.song, a.clipId);
      edit('Change clip gain', (s) => void (findAudio(s, a.clipId).clip.gain = a.db));
      return {};
    },
    'clip.setFades': (a) => {
      for (const v of [a.fadeIn, a.fadeOut]) if (v !== undefined) between(v, 0, 600, 'A fade');
      findAudio(core.song, a.clipId);
      edit('Change fades', (s) => {
        const { clip } = findAudio(s, a.clipId);
        const total = clip.length * spb();
        if (a.fadeIn !== undefined) clip.fadeIn = Math.min(a.fadeIn, total);
        if (a.fadeOut !== undefined) clip.fadeOut = a.fadeOut;
        clip.fadeOut = Math.min(clip.fadeOut, total - clip.fadeIn);
      });
      return {};
    },
    'clip.normalize': (a) => {
      const goal = a.peakDb ?? -1;
      let quiet: string | undefined;
      const clips = (a.clipIds as string[]).flatMap((id) => {
        const { clip, track } = findAudio(core.song, id);
        const peak = 20 * Math.log10(peakOf(clip, track));
        // Silence stays as it is and is not in the answer.
        if (peak <= -60) return [];
        const wanted = Math.floor((goal - peak) * 100) / 100;
        const db = Math.min(12, wanted);
        if (db < wanted)
          quiet =
            `${clip.name} is very quiet: +12 dB is the most a clip can take, ` +
            `so its peak is now ${Math.round((peak + db) * 10) / 10} dB`;
        return [{ clipId: id, db }];
      });
      if (clips.length === 0)
        return { clips, note: 'There is no sound in it, so nothing was changed' };
      edit('Normalize', (s) => {
        for (const { clipId, db } of clips) findAudio(s, clipId).clip.gain = db;
      });
      return { clips, ...(quiet ? { note: quiet } : {}) };
    },
    // As mock-core's, and it says when the recording has nothing earlier to show.
    'clip.trim': (a) => {
      const { clip } = findClip(core.song, a.clipId);
      const end = clip.start + clip.length;
      let to: number = a.to;
      let note: string | undefined;
      if (a.edge === 'start' && clip.kind === 'audio') {
        const offset = clip.takes[clip.activeTake]!.offset / spb();
        if (to < clip.start - offset - 1e-9) {
          to = clip.start - offset;
          note = 'The recording starts here, so the clip cannot start earlier';
        }
      }
      if (Math.abs(to - (a.edge === 'start' ? clip.start : end)) > 1e-9)
        edit('Trim clip', (s) => {
          const c = findClip(s, a.clipId).clip;
          if (a.edge === 'end') c.length = to - c.start;
          else {
            if (c.kind === 'audio') for (const k of c.takes) k.offset += (to - c.start) * spb();
            c.length = end - to;
            c.start = to;
          }
        });
      const now = findClip(core.song, a.clipId).clip;
      return { start: now.start, length: now.length, ...(note ? { note } : {}) };
    },
    'clip.removeTake': (a) => {
      const { clip } = findAudio(core.song, a.clipId);
      if (!clip.takes[a.take]) throw new Error(`Clip ${clip.name} has no take ${a.take + 1}`);
      if (clip.takes.length < 2)
        throw new Error(`${clip.name} has only this take: delete the clip instead`);
      edit('Remove take', (s) => {
        const c = findAudio(s, a.clipId).clip;
        c.takes.splice(a.take, 1);
        if (a.take < c.activeTake) c.activeTake--;
        // The take that gets the place of the one that played.
        c.activeTake = Math.min(c.activeTake, c.takes.length - 1);
      });
      return {};
    },
    'marker.add': (a) => {
      const id = kit.newId('mark');
      edit('Add marker', (s) => {
        s.markers.push({ id, beat: a.beat, name: a.name });
        s.markers.sort((x, y) => x.beat - y.beat);
      });
      return { markerId: id };
    },
    'marker.move': (a) => {
      findMarker(core.song, a.markerId);
      edit('Move marker', (s) => {
        findMarker(s, a.markerId).beat = a.beat;
        s.markers.sort((x, y) => x.beat - y.beat);
      });
      return {};
    },
    'marker.rename': (a) => {
      findMarker(core.song, a.markerId);
      edit('Rename marker', (s) => void (findMarker(s, a.markerId).name = a.name));
      return {};
    },
    'marker.remove': (a) => {
      const gone = findMarker(core.song, a.markerId).id;
      edit('Remove marker', (s) => void (s.markers = s.markers.filter((m) => m.id !== gone)));
      return {};
    },
    'drums.quantize': (a) => {
      refuseWhileRecording();
      const to = (s: Song) => quantizeDrums(s, a.clipId, a.grid, a.strength, a.noteIds);
      const moved = to(structuredClone(core.song));
      // Nothing to move is no step to undo.
      if (moved > 0) edit('Quantize', (s) => void to(s));
      return { moved };
    },
    'track.duplicate': (a) => {
      refuseWhileRecording();
      let trackId = '';
      edit('Duplicate track', (s) => {
        trackId = duplicateTrack(s, a.trackId, a.clips ?? true);
      });
      return { trackId };
    },
    'track.double': (a) => {
      refuseWhileRecording();
      let trackId = '';
      edit('Double track', (s) => {
        trackId = doubleTrack(s, a.trackId);
      });
      return { trackId };
    },
    // Every file here is a sound of 4 s, except a .txt.
    'audio.import': (a) => {
      refuseWhileRecording();
      const why = 'it is not a sound file, or it is damaged';
      const paths = a.paths as string[];
      const good = paths.filter((p) => extname(p) !== '.txt');
      const skipped = paths.filter((p) => !good.includes(p)).map((path) => ({ path, why }));
      if (good.length === 0)
        throw new Error(`Could not import ${basename(paths[0] ?? '')}: ${why}`);
      const { tracks } = core.song;
      if (a.trackId !== undefined && a.groupId !== undefined)
        throw new Error('Give a trackId or a groupId, not both');
      const row = tracks.findIndex((t) => t.id === a.trackId);
      if (a.trackId !== undefined && row < 0) throw new Error(`No track ${a.trackId}`);
      // The new tracks are under that one, or at the end of the group.
      const above = a.groupId ? tracks.findLastIndex((t) => t.groupId === a.groupId) : row;
      if (a.groupId !== undefined && above < 0) throw new Error(`No group ${a.groupId}`);
      const groupId = tracks[above]?.groupId;
      const start: number = a.at ?? 0;
      const length = 4 / spb();
      const sounds = good.map((path) => ({
        clipId: kit.newId('clip'),
        name: basename(path, extname(path)),
        seconds: 4,
      }));
      const target = tracks[row];
      const taken = target?.clips.some(
        (c) => c.start < start + length && c.start + c.length > start,
      );
      let note: string | undefined;
      if (target && good.length > 1) note = 'Each file is on a new track of its own';
      else if (target?.kind === 'drums')
        note = `${target.name} is a drum track, so the file is on a new track`;
      else if (target && taken)
        note = `${target.name} already plays there, so the file is on a new track`;
      const clips: { clipId: string; trackId: string; name: string; seconds: number }[] = [];
      edit('Import audio', (s) => {
        sounds.forEach((sound, i) => {
          const index = above < 0 ? s.tracks.length : above + 1 + i;
          const place = { index, ...(groupId !== undefined && { groupId }) };
          const trackId =
            target && !note
              ? target.id
              : addTrack(s, { kind: 'audio', name: freeName(s, sound.name), ...place });
          const track = s.tracks.find((t) => t.id === trackId)!;
          track.clips.push({
            id: sound.clipId,
            kind: 'audio',
            name: sound.name,
            start,
            length,
            gain: 0,
            fadeIn: 0,
            fadeOut: 0,
            takes: [{ id: kit.newId('take'), file: `audio/${sound.name}.wav`, offset: 0 }],
            activeTake: 0,
          });
          track.clips.sort((x, y) => x.start - y.start);
          clips.push({ ...sound, trackId });
        });
      });
      return { clips, skipped, ...(note ? { note } : {}) };
    },
  };
}
