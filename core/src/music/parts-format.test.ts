// No format change: a song with written drums and bass saves a song.json whose every object has
// exactly the keys a build from before the written parts knows (its types.ts, unchanged since).
// loadSong does not refuse unknown keys, so this test is the only thing that would notice one:
// the lists below are written out by hand on purpose, not taken from the types.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { buildListen } from '../../test/listen-builders.ts';
import type { BassNote } from '../audio/parts-types.ts';
import { isSafeTakeFile } from '../model/paths.ts';
import { loadSong } from '../model/song-load.ts';
import { useHearing } from './hearing.ts';

const KEYS = {
  song: [
    'format',
    'version',
    'id',
    'name',
    'tempo',
    'timeSig',
    'sampleRate',
    'tracks',
    'reverb',
    'master',
    'markers',
    'session',
  ],
  track: ['id', 'name', 'kind', 'color', 'volume', 'pan', 'reverbSend', 'effects', 'clips'],
  audioClip: [
    'id',
    'kind',
    'name',
    'start',
    'length',
    'gain',
    'fadeIn',
    'fadeOut',
    'takes',
    'activeTake',
  ],
  drumClip: ['id', 'kind', 'name', 'start', 'length', 'notes'],
  drumNote: ['id', 'beat', 'drum', 'velocity'],
  take: ['id', 'file', 'offset'],
  effect: ['id', 'type', 'on', 'params'],
  bus: ['volume', 'effects'],
  marker: ['id', 'beat', 'name'],
  session: ['loop', 'click', 'countInBars', 'tracks'],
  loop: ['on', 'start', 'end'],
  trackSession: ['input', 'armed', 'monitor', 'mute', 'solo'],
};
const DRUMS = [
  'kick',
  'snare',
  'hatClosed',
  'hatOpen',
  'tomHigh',
  'tomMid',
  'tomFloor',
  'crash',
  'ride',
];
const EFFECTS = ['gate', 'eq', 'compressor', 'delay', 'reverb', 'limiter'];

type Json = Record<string, unknown>;

/** Every place where song.json differs from what the build before knows, as "path: problem". */
function unknownToOldBuild(song: Json): string[] {
  const problems: string[] = [];
  const keys = (value: unknown, expected: string[], path: string) => {
    const got = Object.keys(value as Json).sort();
    const want = [...expected].sort();
    for (const k of got) if (!want.includes(k)) problems.push(`${path}.${k}: unknown key`);
    for (const k of want) if (!got.includes(k)) problems.push(`${path}.${k}: missing`);
  };
  const oneOf = (value: unknown, allowed: unknown[], path: string) => {
    if (!allowed.includes(value)) problems.push(`${path}: unknown value ${JSON.stringify(value)}`);
  };
  const effects = (list: Json[], path: string) =>
    list.forEach((e, i) => {
      keys(e, KEYS.effect, `${path}[${i}]`);
      oneOf(e.type, EFFECTS, `${path}[${i}].type`);
    });
  keys(song, KEYS.song, 'song');
  oneOf(song.format, ['krasibeats-song'], 'song.format');
  oneOf(song.version, [1], 'song.version');
  (song.tracks as Json[]).forEach((track, t) => {
    const at = `tracks[${t}]`;
    keys(track, KEYS.track, at);
    oneOf(track.kind, ['audio', 'drums'], `${at}.kind`);
    effects(track.effects as Json[], `${at}.effects`);
    (track.clips as Json[]).forEach((clip, c) => {
      const cat = `${at}.clips[${c}]`;
      oneOf(clip.kind, ['audio', 'drums'], `${cat}.kind`);
      if (clip.kind === 'drums') {
        keys(clip, KEYS.drumClip, cat);
        (clip.notes as Json[]).forEach((n, i) => {
          keys(n, KEYS.drumNote, `${cat}.notes[${i}]`);
          oneOf(n.drum, DRUMS, `${cat}.notes[${i}].drum`);
        });
      } else {
        keys(clip, KEYS.audioClip, cat);
        (clip.takes as Json[]).forEach((take, i) => {
          keys(take, KEYS.take, `${cat}.takes[${i}]`);
          if (!isSafeTakeFile(take.file)) problems.push(`${cat}.takes[${i}].file: not a take file`);
        });
      }
    });
  });
  for (const bus of ['reverb', 'master']) {
    keys(song[bus], KEYS.bus, `song.${bus}`);
    effects((song[bus] as Json).effects as Json[], `song.${bus}.effects`);
  }
  (song.markers as Json[]).forEach((m, i) => keys(m, KEYS.marker, `markers[${i}]`));
  const session = song.session as Json;
  keys(session, KEYS.session, 'session');
  keys(session.loop, KEYS.loop, 'session.loop');
  for (const [id, s] of Object.entries(session.tracks as Json)) {
    keys(s, KEYS.trackSession, `session.tracks.${id}`);
  }
  return problems;
}

let h: Harness;
let saved: Json;

beforeAll(async () => {
  let clock = new Date(2026, 11, 21, 4, 0, 0).getTime();
  h = await startHarness({ now: () => (clock += 1000) });
  const specs = Array.from({ length: 8 }, (_, i) =>
    i === 4 ? { level: 'pause' as const, root: null } : { level: 'medium' as const, root: 40 },
  );
  useHearing(async () => ({ text: 'made', data: buildListen(specs, { tuningCents: -33 }) }));
  await h.run('song.new', { name: 'Format' });
  const guitar = h.core.song.tracks.find((t) => t.name === 'GUITAR')!;
  await addAudioClip(h, guitar.id, 0, 32, await h.wav('guitar.wav', 16));
  await h.run('marker.add', { beat: 16, name: 'BREAK' });
  // Everything the parts commands can leave in a song: written drums (then changed in bulk),
  // a written bass, a rewritten take of it, and a bass clip written from scratch.
  const { clipId: drums } = await h.run<{ clipId: string }>('drums.fromTrack', {
    sourceTrackId: guitar.id,
    style: 'driving',
    fills: true,
  });
  await h.run('drums.addNotes', {
    clipId: drums,
    notes: [
      { beat: 0.25, drum: 'hatOpen', velocity: 70 },
      { beat: 1.75, drum: 'tomMid' },
    ],
  });
  const { clipId: bass } = await h.run<{ clipId: string }>('bass.fromTrack', {
    sourceTrackId: guitar.id,
    sound: 'fuzz',
  });
  const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: bass });
  await h.run('bass.write', { clipId: bass, notes: notes.slice(1) });
  await h.run('clip.trim', { clipId: bass, edge: 'end', to: 24 });
  await h.run('bass.write', { start: 24, notes: [{ beat: 0, length: 4, midi: 28 }] });
  await h.core.saveNow();
  saved = JSON.parse(await readFile(join(h.core.songDir, 'song.json'), 'utf8')) as Json;
});

afterAll(async () => {
  useHearing(null);
  await h.close();
});

describe('song.json with written drums and bass', () => {
  it('holds the written parts (so the check below has something to check)', () => {
    const tracks = saved.tracks as Json[];
    const clips = tracks.flatMap((t) => t.clips as Json[]);
    const drums = clips.find((c) => c.kind === 'drums')!;
    expect((drums.notes as Json[]).length).toBeGreaterThan(32);
    const bass = tracks.find((t) => t.name === 'BASS')!;
    const takes = (bass.clips as Json[]).flatMap((c) => c.takes as Json[]);
    expect(takes.map((t) => t.file)).toEqual([
      expect.stringMatching(/^audio\/bass-\d{8}-\d{6}\.wav$/),
      expect.stringMatching(/^audio\/bass-\d{8}-\d{6}\.wav$/),
      expect.stringMatching(/^audio\/bass-\d{8}-\d{6}\.wav$/),
    ]);
  });

  it('has no key or value an older build does not know, and lacks none', () => {
    expect(unknownToOldBuild(saved)).toEqual([]);
    // The notes and the tuning of a written bass live beside its WAV, never in song.json.
    // (As keys: the drum track's input is the value "midi".)
    expect(JSON.stringify(saved)).not.toMatch(/"(tuningCents|midi|sound|source)":/);
  });

  it('loads in the unchanged song loader', () => {
    expect(() => loadSong(structuredClone(saved))).not.toThrow();
  });

  it('the check catches what the loader lets through: an extra key anywhere', () => {
    const changed = structuredClone(saved) as Json;
    const tracks = changed.tracks as Json[];
    const bassClip = (tracks.find((t) => t.name === 'BASS')!.clips as Json[])[0]!;
    bassClip.tuningCents = -33;
    ((bassClip.takes as Json[])[0] as Json).notes = [];
    const drumClip = tracks.flatMap((t) => t.clips as Json[]).find((c) => c.kind === 'drums')!;
    ((drumClip.notes as Json[])[0] as Json).drum = 'cowbell';
    // The loader takes it without a word: that is why the lists above exist.
    expect(() => loadSong(structuredClone(changed))).not.toThrow();
    const problems = unknownToOldBuild(changed);
    expect(problems).toHaveLength(3);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/\.clips\[0\]\.tuningCents: unknown key$/),
        expect.stringMatching(/\.clips\[0\]\.takes\[0\]\.notes: unknown key$/),
        expect.stringMatching(/\.notes\[0\]\.drum: unknown value "cowbell"$/),
      ]),
    );
  });
});
