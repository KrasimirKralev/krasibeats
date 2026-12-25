// Mock core commands: export, earlier versions, demo song, app.info, agent model.
import type { Song } from '../../core/src/model/types.ts';
import { makeSong } from './fixture.ts';
import type { MockCore } from './mock-core.ts';
import type { MockHandlers, MockKit } from './mock-kit.ts';

/** What the core measures of a file: the mix as it is, or brought to streaming loudness. */
export const measured = (loudness?: string) =>
  loudness === 'streaming' ? { lufs: -14, peakDb: -1 } : { lufs: -9.3, peakDb: -0.4 };

/** Long enough for the window to show that it works. */
const render = () => new Promise((r) => setTimeout(r, 300));

interface Copy {
  id: string;
  at: string;
  seconds: number;
  song: Song;
}

/** Newest first, as `song.versions` lists them. */
const copies = new WeakMap<MockCore, Copy[]>();
/** The mock's clock for the copy it keeps itself (the real one when a test sets none). */
const clocks = new WeakMap<MockCore, string>();

/**
 * The copies the core has kept, newest first: the open song's first `tracks` tracks each. `now` is
 * the time of the copy it keeps when the player goes back to one.
 */
export function keepVersions(
  core: MockCore,
  kept: { at: string; tracks: number; seconds: number }[],
  now?: string,
): void {
  copies.set(
    core,
    kept.map(({ at, tracks, seconds }, i) => ({
      id: `v${kept.length - i}`,
      at,
      seconds,
      song: { ...structuredClone(core.song), tracks: core.song.tracks.slice(0, tracks) },
    })),
  );
  if (now) clocks.set(core, now);
}

interface MockAgent {
  available: boolean;
  model: 'sonnet' | 'opus';
  why?: string;
}
const agents = new WeakMap<MockCore, MockAgent>();
const agentOf = (core: MockCore): MockAgent =>
  agents.get(core) ?? { available: true, model: 'sonnet' };

/** What `app.info` says of the agent from now on. */
export function setAgent(core: MockCore, patch: Partial<MockAgent>): void {
  agents.set(core, { ...agentOf(core), ...patch });
}

export function songHandlers(kit: MockKit): MockHandlers {
  const { core, songDir, edit, switchTo, newId } = kit;
  const exported = () => `${songDir()}/exports/Guitar-Test-2026-01-15`;
  return {
    'export.wav': async (a) => {
      await render();
      return { file: `${exported()}.wav`, ...measured(a.loudness) };
    },
    'export.stems': async () => {
      await render();
      const folder = `${exported()}-stems`;
      const files = core.song.tracks
        .filter((t) => t.clips.length > 0)
        .map((t) => ({ trackId: t.id, name: t.name, file: `${folder}/${t.name}.wav` }));
      return { folder, files };
    },
    'app.info': () => ({
      version: '1.0.0',
      songsDir: '/home/test/Music/KrasiBeats',
      ffmpeg: true,
      agent: agentOf(core),
    }),
    'agent.setModel': (a) => {
      setAgent(core, { model: a.model });
      return {};
    },
    'song.demo': () => {
      const dir = '/home/test/Music/KrasiBeats/Demo Song';
      switchTo({ ...makeSong(), id: newId('song-'), name: 'Demo Song' }, dir);
      return { songDir: dir };
    },
    'song.versions': () => ({
      versions: (copies.get(core) ?? []).map(({ id, at, seconds, song }) => ({
        id,
        at,
        seconds,
        tracks: song.tracks.length,
        clips: song.tracks.reduce((n, t) => n + t.clips.length, 0),
      })),
    }),
    'song.restoreVersion': (a) => {
      const kept = copies.get(core) ?? [];
      const copy = kept.find((v) => v.id === a.id);
      if (!copy) throw new Error('That version is not there any more');
      // As the core: the state before is kept first, and the present state again is no step.
      if (JSON.stringify(copy.song.tracks) === JSON.stringify(core.song.tracks)) return {};
      const at = clocks.get(core) ?? new Date().toISOString();
      const before = structuredClone(core.song);
      copies.set(core, [{ id: `v${kept.length + 1}`, at, seconds: 72, song: before }, ...kept]);
      edit('Go back to an earlier version', (s) => {
        s.tracks = structuredClone(copy.song.tracks);
      });
      return {};
    },
  };
}
