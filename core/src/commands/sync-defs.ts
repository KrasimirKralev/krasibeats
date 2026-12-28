// Sync (contract: docs/api.md): measure how far the recordings sit from the song's grid or from
// another track, move the ones that are off, and lean whole parts back or ahead on purpose. The
// measuring lives in audio/sync.ts.
import { checkSync, measureSync, pickTargets } from '../audio/sync.ts';
import { leanClips } from '../audio/sync-lean.ts';
import { shiftClipSound } from '../audio/sync-move.ts';
import { UserError } from '../errors.ts';
import { findClips, findTrack } from '../model/lookup.ts';
import type { AudioClip } from '../model/types.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { clipIds, trackIds } from './specs.ts';
import { num, obj, opt, str } from './validate.ts';

const reference = str({
  description:
    "'grid' (default: the song's beats) or a track id: that track's audio, or its notes when it " +
    'is a drum track',
});

/**
 * Why sync.fix moves nothing against the grid or drum notes (the window prints it after the
 * clip's name). Both read the take by its note starts, which take a chord's ripple for more note
 * starts: made chord takes on the beats read 29 ms late against the grid and up to 14.6 ms late
 * against drum notes. Against another recording both sides are read alike and stay within 5 ms
 * (sync-timbre.test.ts; docs/design-decisions.md).
 */
export const GRID_FIX_WHY =
  'a reading against the grid is rough, chords can read up to 30 ms late: fix it against ' +
  'another recording';
export const DRUM_FIX_WHY =
  'a reading against drum notes is rough, chords can read up to 15 ms late: fix it against ' +
  'another recording';

export const SYNC_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'sync.check',
    description:
      'Measure how many ms each recording plays early or late, from its note starts. Pass ' +
      "another audio track's id as reference (one the player names, or their best take): " +
      'exact within 5 ms. The drum track or the grid (default) give only a rough reading. ' +
      'Changes nothing. Default: every audio clip. "cannot tell" means the measurement is not ' +
      'sure, so leave that clip alone.',
    args: obj({ trackIds: opt(trackIds), clipIds: opt(clipIds), reference: opt(reference) }),
    undo: 'none',
    label: 'Check sync',
    unqueued: true,
    run: async ({ song, songDir, core }, a) => {
      // A take is landing on this disk; the check reads every recording.
      if (core.recorder.isRecording) throw new UserError('Stop recording first, then check sync');
      return checkSync({
        song,
        songDir,
        ...(a.clipIds ? { clipIds: a.clipIds } : {}),
        ...(a.trackIds ? { trackIds: a.trackIds } : {}),
        ...(a.reference ? { reference: a.reference } : {}),
      });
    },
  }),
  defineCommand({
    name: 'sync.fix',
    description:
      'Move recordings by the ms sync_check measures, only against another audio track (pass ' +
      'its id as reference); it skips grid and drum-track readings. Only moves the clip: no ' +
      'file is changed, nothing is stretched. Skips, and says why, a clip that is in sync, ' +
      'that it cannot tell about, that drifts, or that is on the reference track. One undo step.',
    args: obj({ clipIds, reference: opt(reference) }),
    undo: 'yes',
    label: (a) => (a.clipIds.length === 1 ? 'Sync clip' : 'Sync clips'),
    run: async ({ song, songDir, core }, a) => {
      // The measuring holds the queue the landing take needs, and a take's clips are not final.
      if (core.recorder.isRecording) throw new UserError('Stop recording first, then fix sync');
      const refs = findClips(song, a.clipIds);
      for (const { clip } of refs) {
        if (clip.kind !== 'audio') {
          throw new UserError(
            `Clip ${clip.name} is a drum clip: sync moves recordings (audio clips)`,
          );
        }
      }
      const reference = a.reference ?? 'grid';
      const rough =
        reference === 'grid'
          ? GRID_FIX_WHY
          : findTrack(song, reference).kind === 'drums'
            ? DRUM_FIX_WHY
            : null;
      if (rough)
        return { moved: [], skipped: refs.map(({ clip }) => ({ clipId: clip.id, why: rough })) };
      const skipped: { clipId: string; why: string }[] = [];
      const measurable: string[] = [];
      for (const { track, clip } of refs) {
        if (track.id === reference) {
          skipped.push({ clipId: clip.id, why: `it is on the reference track ${track.name}` });
        } else {
          measurable.push(clip.id);
        }
      }
      const moved: { clipId: string; ms: number }[] = [];
      if (measurable.length > 0) {
        // Measured again here, on the song as it is now: never on numbers the caller saw earlier.
        const { measured } = await measureSync({ song, songDir, clipIds: measurable, reference });
        for (const { reading, hold } of measured) {
          if (hold !== undefined) {
            skipped.push({ clipId: reading.clipId, why: hold });
            continue;
          }
          const ref = refs.find((r) => r.clip.id === reading.clipId)!;
          const ms = -reading.offsetMs;
          if (shiftClipSound(ref.track, ref.clip as AudioClip, ms, song.tempo)) {
            moved.push({ clipId: reading.clipId, ms });
          } else {
            skipped.push({ clipId: reading.clipId, why: 'no room to move it on its track' });
          }
        }
      }
      return { moved, skipped };
    },
  }),
  defineCommand({
    name: 'sync.lean',
    description:
      '"Laid back", "in the pocket": move recordings a little later (ms above 0). "Pushing", ' +
      '"more urgent": earlier (below 0). From the beat 20 is laid back, 30 a lot; many play a ' +
      'little early: add what sync_check says. Name all the parts in one call, their intro ' +
      'tracks too: they move together and stay tight. They move by ms from where they are; ' +
      'with reference, another audio track (recorded drums, a guitar), they end up ms behind ' +
      'that one. Say what text says, no more.',
    args: obj({
      trackIds: opt(trackIds),
      clipIds: opt(clipIds),
      ms: num({ min: -60, max: 60, description: 'Above 0 later, below 0 earlier' }),
      reference: opt(str({ description: 'An audio track id: that recording stays where it is' })),
    }),
    undo: 'yes',
    label: (a) => (a.ms < 0 ? 'Push ahead' : 'Lean back'),
    run: async ({ song, songDir, core }, a) => {
      // As for sync.fix: a take is landing on this disk, and its clips are not final.
      if (core.recorder.isRecording) throw new UserError('Stop recording first, then move them');
      if (!a.trackIds && !a.clipIds) {
        throw new UserError('Name what to move: trackIds or clipIds');
      }
      // 'grid' is what the other two call no track at all.
      const byTrack = a.reference !== undefined && a.reference !== 'grid';
      const reference = byTrack ? findTrack(song, a.reference!) : null;
      if (reference?.kind === 'drums') {
        throw new UserError(`${reference.name} is a drum track: ${DRUM_FIX_WHY}`);
      }
      if (!reference && a.ms === 0) {
        throw new UserError(
          'Say how far: ms above 0 is later (laid back), below 0 is earlier (pushing)',
        );
      }
      const named = pickTargets(song, a);
      if (named.length === 0) {
        const names = (a.trackIds ?? []).map((id) => findTrack(song, id).name);
        throw new UserError(`There is no recording to move on ${names.join(', ')}`);
      }
      const targets = named.filter((t) => t.track !== reference);
      if (reference && targets.length === 0) {
        throw new UserError(
          `${reference.name} cannot lean on itself: give another recording as the reference, ` +
            'or none',
        );
      }
      const { moved, text } = await leanClips({ song, songDir, targets, ms: a.ms, reference });
      const stays = targets.length < named.length ? ` ${reference!.name} itself stays.` : '';
      return { moved, text: text + stays };
    },
  }),
];
