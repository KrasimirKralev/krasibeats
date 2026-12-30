// Random command sequences: a failed command changes nothing, the song stays valid after every
// command, undo all = the start, redo all = the end, save → load = the same song.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { isUserError } from '../errors.ts';
import { clipEnd } from '../model/lookup.ts';
import { MAX_BEAT } from '../model/limits.ts';
import { loadSong } from '../model/song-load.ts';
import { EPS } from '../model/time.ts';
import { DRUM_IDS, EFFECT_TYPES, TRACK_COLORS } from '../model/types.ts';
import type { Clip, Song } from '../model/types.ts';
import { STRETCH_STYLES } from '../music/range-effect.ts';
import { readSong, writeSong } from '../store/song-store.ts';

const SEQUENCES = 220;
const MAX_LENGTH = 30;
const BASE_SEED = Number(process.env.KB_PROPERTY_SEED ?? 20261215);

/** mulberry32: small, seedable, good enough for test data. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Gen = (s: Song) => [string, Record<string, unknown>];

function generators(rand: () => number, files: string[]): [number, Gen][] {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
  const chance = (p: number) => rand() < p;
  const beat = () => {
    // Out where a song ends: from there a move, a copy or a faster tempo would leave it.
    if (chance(0.02)) return MAX_BEAT - Math.round(rand() * 8) / 4;
    return chance(0.7) ? Math.round(rand() * 64 * 4) / 4 : rand() * 64;
  };
  const bogus = (id: string) => (chance(0.04) ? 'nope' : id);
  const tracks = (s: Song, kind?: 'audio' | 'drums') =>
    s.tracks.filter((t) => !kind || t.kind === kind);
  const trackId = (s: Song, kind?: 'audio' | 'drums') => bogus(pick(tracks(s, kind))?.id ?? 'none');
  const clips = (s: Song, kind?: Clip['kind']) =>
    s.tracks.flatMap((t) => t.clips).filter((c) => !kind || c.kind === kind);
  const clipId = (s: Song, kind?: Clip['kind']) => bogus(pick(clips(s, kind))?.id ?? 'none');
  const someClipIds = (s: Song) => {
    const all = clips(s);
    const n = 1 + Math.floor(rand() * Math.min(3, all.length));
    return all.length ? [...new Set(Array.from({ length: n }, () => pick(all).id))] : ['none'];
  };
  const effectTarget = (s: Song) => (chance(0.3) ? pick(['reverb', 'master']) : trackId(s));
  const effectOf = (s: Song, target: string) => {
    const chain =
      target === 'reverb'
        ? s.reverb.effects
        : target === 'master'
          ? s.master.effects
          : s.tracks.find((t) => t.id === target)?.effects;
    return bogus(pick(chain ?? [])?.id ?? 'none');
  };
  const markerId = (s: Song) => bogus(pick(s.markers)?.id ?? 'none');
  const groupId = (s: Song) => bogus(pick(s.groups)?.id ?? 'none');
  const someTrackIds = (s: Song) => [
    ...new Set(Array.from({ length: 1 + Math.floor(rand() * 4) }, () => trackId(s))),
  ];
  const range = (s: Song) => {
    const start = beat();
    return { trackIds: [trackId(s)], start, end: start + 0.25 + rand() * 8 };
  };
  const audioClipJson = () => {
    const nTakes = 1 + Math.floor(rand() * 2);
    return {
      kind: 'audio',
      name: 'Rand',
      start: 0,
      length: 0.5 + Math.round(rand() * 32) / 4,
      gain: chance(0.2) ? -6 : 0,
      takes: Array.from({ length: nTakes }, () => ({
        file: pick(files),
        offset: Math.round(rand() * 8) / 4,
      })),
      activeTake: 0,
    };
  };
  const adjacentPair = (s: Song): string[] => {
    for (const t of tracks(s)) {
      for (let i = 1; i < t.clips.length; i++) {
        if (chance(0.5)) return [t.clips[i - 1]!.id, t.clips[i]!.id];
      }
    }
    return someClipIds(s);
  };
  return [
    [
      4,
      (s) => ['clip.paste', { trackId: trackId(s, 'audio'), at: beat(), clips: [audioClipJson()] }],
    ],
    [
      2,
      (s) => [
        'drums.addClip',
        { trackId: trackId(s, 'drums'), start: beat(), length: pick([1, 2, 4, 8]) },
      ],
    ],
    [
      3,
      (s) => [
        'drums.addNote',
        { clipId: clipId(s, 'drums'), beat: Math.round(rand() * 16) / 4, drum: pick(DRUM_IDS) },
      ],
    ],
    [
      1,
      (s) => {
        const c = clips(s, 'drums').find((x) => x.kind === 'drums' && x.notes.length);
        const note = c && c.kind === 'drums' ? pick(c.notes) : undefined;
        return ['drums.removeNote', { clipId: c?.id ?? 'none', noteId: note?.id ?? 'none' }];
      },
    ],
    [
      1,
      (s) => {
        const c = clips(s, 'drums').find((x) => x.kind === 'drums' && x.notes.length);
        const note = c && c.kind === 'drums' ? pick(c.notes) : undefined;
        return [
          'drums.setVelocity',
          {
            clipId: c?.id ?? 'none',
            noteId: note?.id ?? 'none',
            velocity: 1 + Math.floor(rand() * 127),
          },
        ];
      },
    ],
    [
      1,
      (s) => {
        const c = pick(clips(s, 'drums'));
        const notes = c?.kind === 'drums' ? c.notes.filter(() => chance(0.5)) : [];
        return [
          'drums.quantize',
          {
            clipId: c?.id ?? 'none',
            grid: pick(['1/4', '1/8', '1/8T', '1/16', '1/16T', '1/32']),
            ...(chance(0.5) ? { strength: rand() } : {}),
            ...(notes.length ? { noteIds: notes.map((n) => n.id) } : {}),
          },
        ];
      },
    ],
    [
      4,
      (s) => [
        'clip.move',
        {
          clipIds: someClipIds(s),
          delta: Math.round((rand() - 0.5) * 64) / 4,
          ...(chance(0.3) ? { toTrackId: trackId(s) } : {}),
        },
      ],
    ],
    [3, (s) => ['clip.trim', { clipId: clipId(s), edge: pick(['start', 'end']), to: beat() }]],
    [
      3,
      (s) => {
        const c = pick(clips(s));
        const at = c && chance(0.8) ? c.start + rand() * c.length : beat();
        return ['clip.split', chance(0.5) ? { at } : { at, trackIds: [trackId(s)] }];
      },
    ],
    [2, (s) => ['clip.duplicate', { clipIds: someClipIds(s) }]],
    [1, (s) => ['clip.delete', { clipIds: someClipIds(s) }]],
    [2, (s) => ['clip.join', { clipIds: adjacentPair(s) }]],
    [1, (s) => ['clip.setTake', { clipId: clipId(s, 'audio'), take: Math.floor(rand() * 2) }]],
    [1, (s) => ['clip.removeTake', { clipId: clipId(s, 'audio'), take: Math.floor(rand() * 2) }]],
    [1, (s) => ['clip.normalize', { clipIds: someClipIds(s), peakDb: -Math.floor(rand() * 24) }]],
    [1, (s) => ['clip.setGain', { clipId: clipId(s, 'audio'), db: Math.round(rand() * 72 - 60) }]],
    [
      1,
      (s) => [
        'clip.setFades',
        { clipId: clipId(s, 'audio'), fadeIn: rand() * 2, fadeOut: rand() * 2 },
      ],
    ],
    [1, (s) => ['clip.rename', { clipId: clipId(s), name: `C${Math.floor(rand() * 100)}` }]],
    [1, (s) => ['range.split', range(s)]],
    [2, (s) => ['range.delete', range(s)]],
    [1, (s) => ['range.duplicate', range(s)]],
    [2, (s) => ['range.effect', { ...range(s), style: pick(STRETCH_STYLES) }]],
    [1, (s) => ['sync.lean', { clipIds: someClipIds(s), ms: Math.round((rand() - 0.5) * 120) }]],
    [
      1,
      () => [
        'track.add',
        {
          kind: pick(['audio', 'drums']),
          ...(chance(0.5) ? { index: Math.floor(rand() * 5) } : {}),
        },
      ],
    ],
    [1, (s) => ['track.duplicate', { trackId: trackId(s), clips: chance(0.7) }]],
    [1, (s) => ['track.double', { trackId: trackId(s, 'audio') }]],
    [1, (s) => ['track.remove', { trackId: trackId(s) }]],
    [
      2,
      (s) => [
        'track.move',
        {
          trackId: trackId(s),
          toIndex: Math.floor(rand() * 5),
          ...(chance(0.4) ? { groupId: chance(0.3) ? null : groupId(s) } : {}),
        },
      ],
    ],
    [1, (s) => ['track.rename', { trackId: trackId(s), name: `T${Math.floor(rand() * 9)}` }]],
    [1, (s) => ['track.setColor', { trackId: trackId(s), color: pick(TRACK_COLORS) }]],
    [1, (s) => ['track.setVolume', { trackId: trackId(s), db: Math.round(rand() * 66 - 60) }]],
    [1, (s) => ['track.setPan', { trackId: trackId(s), pan: Math.round(rand() * 20 - 10) / 10 }]],
    [1, (s) => ['track.setSend', { trackId: trackId(s), db: Math.round(rand() * 66 - 60) }]],
    [
      1,
      (s) => [
        pick(['track.arm', 'track.mute', 'track.solo', 'track.monitor']),
        { trackId: trackId(s), on: chance(0.5) },
      ],
    ],
    [
      1,
      (s) => {
        const t = pick(s.tracks);
        const input =
          t?.kind === 'drums' ? pick(['midi', 'none']) : pick(['in1', 'in2', 'in12', 'none']);
        return ['track.setInput', { trackId: t?.id ?? 'none', input }];
      },
    ],
    [3, (s) => ['group.create', { trackIds: someTrackIds(s) }]],
    [
      2,
      (s) => [
        'group.set',
        {
          groupId: groupId(s),
          ...(chance(0.7) ? { trackIds: someTrackIds(s) } : {}),
          ...(chance(0.4) ? { name: `G${Math.floor(rand() * 9)}`, color: pick(TRACK_COLORS) } : {}),
        },
      ],
    ],
    [1, (s) => ['group.remove', { groupId: groupId(s) }]],
    [1, (s) => ['group.move', { groupId: groupId(s), toIndex: Math.floor(rand() * 6) }]],
    [1, (s) => ['group.setVolume', { groupId: groupId(s), db: Math.round(rand() * 66 - 60) }]],
    [
      2,
      (s) => [
        pick(['group.mute', 'group.solo', 'group.open']),
        { groupId: groupId(s), on: chance(0.5) },
      ],
    ],
    [
      6,
      (s) => {
        // A recording is as long as the song up to there: not of a clip that is hours away.
        const near = clips(s).every((clip) => clipEnd(clip) < 100);
        const playing = tracks(s).filter((t) => t.clips.length > 0);
        const several = playing.length > 1 ? playing.map((t) => t.id) : someTrackIds(s);
        return ['track.consolidate', { trackIds: near ? several : ['none', 'nope'] }];
      },
    ],
    [2, (s) => ['effect.add', { target: effectTarget(s), type: pick(EFFECT_TYPES) }]],
    [
      1,
      (s) => {
        const target = effectTarget(s);
        return [
          'effect.set',
          {
            target,
            effectId: effectOf(s, target),
            params: chance(0.5) ? { mix: rand() * 200 } : { threshold: -rand() * 90 },
          },
        ];
      },
    ],
    [
      1,
      (s) => {
        const target = effectTarget(s);
        return ['effect.toggle', { target, effectId: effectOf(s, target), on: chance(0.5) }];
      },
    ],
    [
      1,
      (s) => {
        const target = effectTarget(s);
        return [
          'effect.move',
          { target, effectId: effectOf(s, target), toIndex: Math.floor(rand() * 3) },
        ];
      },
    ],
    [
      1,
      (s) => {
        const target = effectTarget(s);
        return ['effect.remove', { target, effectId: effectOf(s, target) }];
      },
    ],
    [
      1,
      () => [
        'bus.setVolume',
        { bus: pick(['reverb', 'master']), db: Math.round(rand() * 66 - 60) },
      ],
    ],
    [2, () => ['marker.add', { beat: beat(), name: pick(['VERSE', 'CHORUS', 'BRIDGE']) }]],
    [1, (s) => ['marker.move', { markerId: markerId(s), beat: beat() }]],
    [1, (s) => ['marker.rename', { markerId: markerId(s), name: 'OUTRO' }]],
    [1, (s) => ['marker.remove', { markerId: markerId(s) }]],
    [
      1,
      () => [
        'loop.set',
        { on: chance(0.5), start: Math.floor(rand() * 8) * 4, end: 4 + Math.floor(rand() * 8) * 4 },
      ],
    ],
    [1, () => ['click.set', { on: chance(0.5) }]],
    [1, () => ['countIn.set', { bars: pick([0, 1, 2]) }]],
    [1, () => ['song.rename', { name: pick(['A', 'B', 'Song']) }]],
    [1, () => ['song.setTempo', { bpm: pick([60, 90, 120, 133.5, 180]) }]],
    [1, () => ['song.setTimeSig', { num: pick([3, 4, 6, 7]), den: pick([4, 8]) }]],
  ];
}

function checkInvariants(song: Song): void {
  expect(Object.keys(song.session.tracks).sort()).toEqual(song.tracks.map((t) => t.id).sort());
  // The tracks of a group stand together, none is empty, and they are listed as they come.
  const inARow = song.tracks.filter((t, i, all) => t.groupId !== all[i - 1]?.groupId);
  const groups = inARow.flatMap((t) => (t.groupId === undefined ? [] : [t.groupId]));
  expect(song.groups.map((g) => g.id)).toEqual(groups);
  expect(Object.keys(song.session.groups).sort()).toEqual(groups.sort());
  for (const track of song.tracks) {
    let lastEnd = -Infinity;
    for (const clip of track.clips) {
      expect(clip.kind).toBe(track.kind);
      // Edits keep one tick; a tempo change may scale a sliver below it (seconds stay).
      expect(clip.length).toBeGreaterThan(0);
      expect(clip.start).toBeGreaterThanOrEqual(0);
      // A track never holds overlapping clips.
      expect(clip.start).toBeGreaterThanOrEqual(lastEnd - EPS);
      lastEnd = clipEnd(clip);
      if (clip.kind === 'drums') {
        for (const n of clip.notes) {
          expect(n.beat).toBeGreaterThanOrEqual(0);
          expect(n.beat).toBeLessThan(clip.length);
        }
      } else {
        expect(clip.takes[clip.activeTake]).toBeDefined();
      }
    }
  }
  // What the commands made opens again as it was.
  expect(loadSong(JSON.parse(JSON.stringify(song)))).toEqual(song);
}

const withoutSession = (song: Song) => {
  const { session: _s, ...rest } = song;
  return rest;
};

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ autosave: { debounceMs: 60_000, maxDelayMs: 60_000 } });
});
afterAll(async () => {
  await h.close();
});

describe('random command sequences', () => {
  it(`${SEQUENCES} random command sequences keep undo, redo and save exact`, async () => {
    let applied = 0;
    let refused = 0;
    for (let n = 0; n < SEQUENCES; n++) {
      const seed = BASE_SEED + n;
      const rand = prng(seed);
      await h.run('song.new', { name: `Prop ${n}` });
      const files = [await h.wav('p1.wav', 0.5, 0.5), await h.wav('p2.wav', 0.25, -0.25)];
      const gens = generators(rand, files);
      const total = gens.reduce((sum, [w]) => sum + w, 0);
      const initial = h.core.song;
      const log: string[] = [];
      try {
        const length = 1 + Math.floor(rand() * MAX_LENGTH);
        for (let i = 0; i < length; i++) {
          let roll = rand() * total;
          const gen = gens.find(([w]) => (roll -= w) < 0)?.[1] ?? gens[0]![1];
          const [name, args] = gen(h.core.song);
          log.push(`${name} ${JSON.stringify(args)}`);
          const before = h.core.song;
          const rev = h.core.rev;
          try {
            await h.core.execute(name, args);
            applied++;
          } catch (error) {
            if (!isUserError(error)) throw error;
            refused++;
            // A refused command leaves no trace.
            expect(h.core.song).toBe(before);
            expect(h.core.rev).toBe(rev);
          }
          checkInvariants(h.core.song);
        }
        const final = h.core.song;
        while (h.core.undo.canUndo) await h.run('undo');
        expect(withoutSession(h.core.song)).toEqual(withoutSession(initial));
        while (h.core.undo.canRedo) await h.run('redo');
        expect(withoutSession(h.core.song)).toEqual(withoutSession(final));
        await writeSong(h.core.songDir, h.core.song);
        expect(await readSong(h.core.songDir)).toEqual(h.core.song);
      } catch (error) {
        throw new Error(
          `Property failed for seed ${seed} (KB_PROPERTY_SEED=${seed}):\n` +
            `${log.join('\n')}\n${String(error)}`,
          { cause: error },
        );
      }
    }
    // Most generated commands should do something, so the property is not vacuous.
    expect(applied).toBeGreaterThan(refused);
  }, 300_000);
});
