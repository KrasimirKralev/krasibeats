// Every command in docs/api.md: one happy path and one bad-args case, through Core.execute.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { waitFor } from '../../test/helpers.ts';
import type { AudioClip, DrumClip, Song } from '../model/types.ts';
import { COMMANDS } from './registry.ts';

let h: Harness;
let song: () => Song;
const ids = () => ({
  guitar: song().tracks[0]!.id,
  vocals: song().tracks[1]!.id,
  drums: song().tracks[2]!.id,
});
const clip = (id: string) =>
  song()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id) as AudioClip & Pick<DrumClip, 'notes'>;

const stubAgent = {
  sent: [] as string[],
  cancelled: [] as string[],
  send(text: string) {
    this.sent.push(text);
    return { conversationId: 'conv-1', turnId: 'turn-1' };
  },
  cancel(conversationId: string) {
    this.cancelled.push(conversationId);
  },
  interrupt: () => {},
  status: async () => ({ available: true }),
  close: async () => {},
};

beforeAll(async () => {
  h = await startHarness({ agent: () => stubAgent });
  song = () => h.core.song;
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Case' });
});

const bad = (name: string, args: unknown, message: RegExp) =>
  expect(h.run(name, args)).rejects.toThrow(message);

describe('command table', () => {
  it('has exactly the commands listed in docs/api.md', async () => {
    const doc = await readFile(join(import.meta.dirname, '../../../docs/api.md'), 'utf8');
    const names = new Set<string>();
    for (const line of doc.split('\n')) {
      if (!line.startsWith('| `')) continue;
      const cell = line.split('|')[1]!;
      for (const m of cell.matchAll(/`([a-zA-Z0-9.]+)`/g)) names.add(m[1]!);
      // "`marker.remove` / `marker.rename`" style rows list several names in one cell.
    }
    expect([...COMMANDS.keys()].sort()).toEqual([...names].sort());
  });

  it('refuses unknown commands and unknown arguments', async () => {
    await bad('clip.wiggle', {}, /Unknown command clip.wiggle/);
    await bad('song.rename', { name: 'x', nmae: 'y' }, /Unknown argument 'nmae'/);
    await bad('song.setTempo', { bpm: Number.POSITIVE_INFINITY }, /finite number/);
  });
});

describe('song commands', () => {
  it('song.get', async () => {
    const r = await h.run<{ song: Song; songDir: string }>('song.get');
    expect(r.song.name).toBe('Case');
    expect(r.songDir).toBe(h.core.songDir);
    await bad('song.get', { x: 1 }, /Unknown argument/);
  });

  it('song.new and song.list', async () => {
    const { songDir } = await h.run<{ songDir: string }>('song.new', { name: 'Fresh' });
    expect(songDir.endsWith('Fresh')).toBe(true);
    expect(h.core.undo.canUndo).toBe(false);
    const { songs } = await h.run<{ songs: { name: string; path: string }[] }>('song.list');
    expect(songs.map((s) => s.name)).toContain('Fresh');
    await bad('song.new', { name: '' }, /must not be empty/);
    await bad('song.list', { all: true }, /Unknown argument/);
  });

  it('song.open', async () => {
    const first = h.core.songDir;
    await h.run('song.new', { name: 'Other' });
    const { songDir } = await h.run<{ songDir: string }>('song.open', {
      path: join(first, 'song.json'),
    });
    expect(songDir).toBe(first);
    expect(song().name).toBe('Case');
    await bad('song.open', { path: join(first, 'nope') }, /No song in/);
  });

  it('song.rename / setTempo / setTimeSig', async () => {
    await h.run('song.rename', { name: 'Renamed' });
    await h.run('song.setTempo', { bpm: 90 });
    await h.run('song.setTimeSig', { num: 6, den: 8 });
    expect([song().name, song().tempo, song().timeSig]).toEqual(['Renamed', 90, [6, 8]]);
    await bad('song.rename', { name: 7 }, /must be a string/);
    await bad('song.setTempo', { bpm: 20 }, /between 40 and 300/);
    await bad('song.setTimeSig', { num: 4, den: 3 }, /one of 1, 2, 4, 8, 16, 32/);
  });
});

describe('track commands', () => {
  it('track.add / remove / rename / move / setColor', async () => {
    const { trackId } = await h.run<{ trackId: string }>('track.add', { kind: 'audio', index: 0 });
    expect(song().tracks[0]!).toMatchObject({ id: trackId, name: 'AUDIO', color: 'blue' });
    expect(song().session.tracks[trackId]).toMatchObject({ input: 'in1', armed: false });
    await h.run('track.rename', { trackId, name: 'BASS' });
    await h.run('track.move', { trackId, toIndex: 99 });
    await h.run('track.setColor', { trackId, color: 'pink' });
    expect(song().tracks.at(-1)).toMatchObject({ id: trackId, name: 'BASS', color: 'pink' });
    await h.run('track.remove', { trackId });
    expect(song().tracks.map((t) => t.id)).not.toContain(trackId);
    expect(song().session.tracks[trackId]).toBeUndefined();
    await bad('track.add', { kind: 'midi' }, /one of audio, drums/);
    await bad('track.add', { kind: 'drums', input: 'in1' }, /drums track takes input midi, none/);
    await bad('track.remove', { trackId: 'nope' }, /No track nope/);
    await bad('track.rename', { trackId: ids().guitar }, /name is required/);
    await bad('track.move', { trackId: ids().guitar, toIndex: -1 }, /at least 0/);
    await bad('track.setColor', { trackId: ids().guitar, color: 'mauve' }, /one of/);
  });

  it('track.setVolume / setPan / setSend', async () => {
    const { guitar } = ids();
    await h.run('track.setVolume', { trackId: guitar, db: -6 });
    await h.run('track.setPan', { trackId: guitar, pan: -0.5 });
    await h.run('track.setSend', { trackId: guitar, db: -12 });
    expect(song().tracks[0]).toMatchObject({ volume: -6, pan: -0.5, reverbSend: -12 });
    await bad('track.setVolume', { trackId: guitar, db: 7 }, /between -60 and 6/);
    await bad('track.setPan', { trackId: guitar, pan: 2 }, /between -1 and 1/);
    await bad('track.setSend', { trackId: guitar, db: '3' }, /finite number/);
  });

  it('session flags and input never enter undo', async () => {
    const { guitar } = ids();
    await h.run('track.setInput', { trackId: guitar, input: 'in2' });
    for (const name of ['track.arm', 'track.monitor', 'track.mute', 'track.solo']) {
      await h.run(name, { trackId: guitar, on: true });
    }
    expect(song().session.tracks[guitar]).toEqual({
      input: 'in2',
      armed: true,
      monitor: true,
      mute: true,
      solo: true,
    });
    expect(h.core.undo.canUndo).toBe(false);
    await bad('track.setInput', { trackId: guitar, input: 'midi' }, /audio track takes input/);
    for (const name of ['track.arm', 'track.monitor', 'track.mute', 'track.solo']) {
      await bad(name, { trackId: guitar, on: 'yes' }, /true or false/);
    }
  });
});

describe('the stereo input (not in v1)', () => {
  it('track.add and track.setInput refuse in12 and change nothing', async () => {
    const { guitar } = ids();
    const before = structuredClone(song());
    await bad('track.add', { kind: 'audio', input: 'in12' }, /IN 1\+2.*not available/);
    await bad('track.setInput', { trackId: guitar, input: 'in12' }, /IN 1\+2.*not available/);
    expect(song()).toEqual(before);
  });

  it('a song that already holds in12 still opens and keeps it', async () => {
    const dir = h.core.songDir;
    const file = join(dir, 'song.json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as Song;
    saved.session.tracks[saved.tracks[0]!.id]!.input = 'in12';
    await writeFile(file, JSON.stringify(saved));
    await h.run('song.new', { name: 'Other' });
    await h.run('song.open', { path: dir });
    expect(song().session.tracks[song().tracks[0]!.id]!.input).toBe('in12');
  });
});

describe('clip.move says what it really did', () => {
  it('the distance moved, and in plain words when the song start held it back', async () => {
    const file = await h.wav('m.wav', 4);
    const id = await addAudioClip(h, ids().guitar, 4, 4, file);
    expect(await h.run('clip.move', { clipIds: [id], delta: 1 })).toEqual({ moved: 1 });
    const stopped = await h.run<{ moved: number; note?: string }>('clip.move', {
      clipIds: [id],
      delta: -10,
    });
    expect(stopped.moved).toBe(-5);
    expect(stopped.note).toMatch(
      /Moved by -5 beats, not -10: a clip cannot start before the song start/,
    );
    expect(clip(id).start).toBe(0);
    const held = await h.run<{ moved: number; note?: string }>('clip.move', {
      clipIds: [id],
      delta: -3,
    });
    expect(held.moved).toBe(0);
    expect(held.note).toMatch(/^Nothing moved: /);
  });
});

describe('several clips at once', () => {
  const starts = (trackId: string) =>
    h.core.song.tracks.find((t) => t.id === trackId)!.clips.map((c) => c.start);
  const steps = () => h.core.undo.history().undo.map((u) => u.label);

  /** A clip on GUITAR and one on VOCALS, half a bar apart. */
  async function pair(): Promise<string[]> {
    const file = await h.wav('pair.wav', 4);
    return [
      await addAudioClip(h, ids().guitar, 0, 4, file),
      await addAudioClip(h, ids().vocals, 2, 4, file),
    ];
  }

  it('clip.move with copy answers what it made, as one step', async () => {
    const clipIds = await pair();
    const before = steps().length;
    const r = await h.run<{ moved: number; created: string[] }>('clip.move', {
      clipIds,
      delta: 8,
      copy: true,
    });
    expect(r).toEqual({ moved: 8, created: [expect.any(String), expect.any(String)] });
    expect([starts(ids().guitar), starts(ids().vocals)]).toEqual([
      [0, 8],
      [2, 10],
    ]);
    expect(steps().slice(before)).toEqual(['Copy clips']);
    // Without it the answer is as it always was.
    expect(await h.run('clip.move', { clipIds: r.created, delta: 1 })).toEqual({ moved: 1 });
    const held = await h.run<{ note?: string }>('clip.move', {
      clipIds: [clipIds[0]!],
      delta: -4,
      toTrackId: ids().vocals,
      copy: true,
    });
    expect(held.note).toMatch(/^Copied to beat 0: /);
  });

  it('clip.move with rows takes every clip as many tracks along, or none', async () => {
    const clipIds = await pair();
    const { trackId } = await h.run<{ trackId: string }>('track.add', { kind: 'audio', index: 2 });
    await h.run('clip.move', { clipIds, delta: 0, rows: 1 });
    expect([starts(ids().guitar), starts(ids().vocals), starts(trackId)]).toEqual([[], [0], [2]]);
    await bad('clip.move', { clipIds, delta: 0, rows: 1 }, /cannot go on drums track DRUMS/);
    await bad('clip.move', { clipIds, delta: 0, rows: 9 }, /the song has no track there/);
    await bad('clip.move', { clipIds, delta: 0, rows: 0.5 }, /whole number/);
  });

  it('range.paste puts what range.copy gave back on its tracks, in one step or not at all', async () => {
    await pair();
    const { guitar, vocals, drums } = ids();
    const { clips } = await h.run<{ clips: { trackId: string; clips: object[] }[] }>('range.copy', {
      trackIds: [guitar, vocals],
      start: 1,
      end: 5,
    });
    const before = steps().length;
    const { created } = await h.run<{ created: string[] }>('range.paste', { clips, at: 16 });
    expect(created).toHaveLength(2);
    expect([starts(guitar), starts(vocals)]).toEqual([
      [0, 16],
      [2, 17],
    ]);
    expect(steps().slice(before)).toEqual(['Paste']);
    const onDrums = clips.map((row, i) => (i === 1 ? { ...row, trackId: drums } : row));
    await bad('range.paste', { clips: onDrums, at: 32 }, /cannot go on drums track DRUMS/);
    expect(starts(guitar)).toEqual([0, 16]);
    await bad('range.paste', { clips: [], at: 0 }, /at least 1/);
    await h.run('undo');
    expect([starts(guitar), starts(vocals)]).toEqual([[0], [2]]);
  });

  it('range.paste takes a copy with nothing in it on one of the tracks', async () => {
    await pair();
    const { guitar, vocals } = ids();
    type Copied = { clips: { trackId: string; clips: object[] }[] };
    const copied = async (start: number, end: number) =>
      (await h.run<Copied>('range.copy', { trackIds: [guitar, vocals], start, end })).clips;
    const clips = await copied(0, 2);
    expect(clips.map((row) => row.clips.length)).toEqual([1, 0]);
    const { created } = await h.run<{ created: string[] }>('range.paste', { clips, at: 16 });
    expect(created).toHaveLength(1);
    expect([starts(guitar), starts(vocals)]).toEqual([[0, 16], [2]]);
    const before = steps().length;
    await bad('range.paste', { clips: await copied(100, 104), at: 32 }, /nothing in this copy/i);
    expect(steps()).toHaveLength(before);
  });
});

describe('clip commands', () => {
  it('clip.paste / move / trim / rename', async () => {
    const file = await h.wav('a.wav', 4);
    const id = await addAudioClip(h, ids().guitar, 4, 4, file, 0.5);
    await h.run('clip.move', { clipIds: [id], delta: 2 });
    await h.run('clip.trim', { clipId: id, edge: 'start', to: 7 });
    await h.run('clip.rename', { clipId: id, name: 'Riff' });
    expect(clip(id)).toMatchObject({ start: 7, length: 3, name: 'Riff' });
    expect(clip(id).takes[0]!.offset).toBe(1);
    await bad(
      'clip.paste',
      { trackId: ids().drums, at: 0, clips: [clip(id)] },
      /audio clip cannot go/,
    );
    await bad('clip.move', { clipIds: [], delta: 1 }, /at least 1/);
    await bad('clip.trim', { clipId: id, edge: 'middle', to: 1 }, /one of start, end/);
    await bad('clip.rename', { clipId: 'nope', name: 'x' }, /No clip nope/);
  });

  it('clip.split / duplicate / delete', async () => {
    const file = await h.wav('b.wav', 4);
    const id = await addAudioClip(h, ids().guitar, 0, 8, file);
    const { created } = await h.run<{ created: string[] }>('clip.split', { at: 2 });
    expect(created).toHaveLength(1);
    const dup = await h.run<{ created: string[] }>('clip.duplicate', { clipIds: [id] });
    expect(clip(dup.created[0]!)).toMatchObject({ start: 2, length: 2 });
    await h.run('clip.delete', { clipIds: [dup.created[0]!] });
    expect(clip(dup.created[0]!)).toBeUndefined();
    await bad('clip.split', { at: 100 }, /No clip at beat 100/);
    await bad('clip.duplicate', { clipIds: 'x' }, /must be a list/);
    await bad('clip.delete', { clipIds: ['nope'] }, /No clip nope/);
  });

  it('clip.duplicate count repeats in one undo step; count 1 is the plain duplicate', async () => {
    const file = await h.wav('loop.wav', 2);
    const id = await addAudioClip(h, ids().guitar, 0, 4, file);
    const one = await h.run<{ created: string[] }>('clip.duplicate', { clipIds: [id], count: 1 });
    expect(clip(one.created[0]!)).toMatchObject({ start: 4, length: 4 });
    expect(h.core.undo.undoLabel).toBe('Duplicate');
    await h.run('undo');
    const rep = await h.run<{ created: string[] }>('clip.duplicate', { clipIds: [id], count: 8 });
    expect(rep.created.map((c) => clip(c).start)).toEqual([4, 8, 12, 16, 20, 24, 28, 32]);
    expect(h.core.undo.undoLabel).toBe('Repeat clips ×8');
    await h.run('undo');
    expect(song().tracks[0]!.clips.map((c) => c.id)).toEqual([id]);
    await bad('clip.duplicate', { clipIds: [id], count: 0 }, /count/);
    await bad('clip.duplicate', { clipIds: [id], count: 65 }, /count/);
    await bad('clip.duplicate', { clipIds: [id], count: 2.5 }, /count/);
    expect(song().tracks[0]!.clips.map((c) => c.id)).toEqual([id]);
  });

  it('clip.join merges contiguous pieces and consolidates others into a new WAV', async () => {
    const a = await h.wav('j1.wav', 2, 0.5);
    const b = await h.wav('j2.wav', 2, 0.25);
    const whole = await addAudioClip(h, ids().guitar, 0, 4, a);
    const { created } = await h.run<{ created: string[] }>('clip.split', {
      at: 2,
      clipIds: [whole],
    });
    const merged = await h.run<{ clipId: string }>('clip.join', { clipIds: [whole, created[0]!] });
    expect(clip(merged.clipId)).toMatchObject({ start: 0, length: 4 });
    expect(clip(merged.clipId).takes.map((t) => t.file)).toEqual([a]);
    const other = await addAudioClip(h, ids().guitar, 5, 2, b);
    const joined = await h.run<{ clipId: string }>('clip.join', {
      clipIds: [merged.clipId, other],
    });
    const take = clip(joined.clipId).takes[0]!;
    expect(take.file).toMatch(/^audio\/guitar-joined-\d{8}-\d{6}\.wav$/);
    expect(clip(joined.clipId)).toMatchObject({ start: 0, length: 7, activeTake: 0 });
    await bad('clip.join', { clipIds: [other] }, /at least 2/);
  });

  it('clip.setTake / setGain / setFades', async () => {
    const file = await h.wav('t.wav', 4);
    const { created } = await h.run<{ created: string[] }>('clip.paste', {
      trackId: ids().guitar,
      at: 0,
      clips: [
        {
          kind: 'audio',
          name: 'Two takes',
          start: 0,
          length: 4,
          takes: [
            { file, offset: 0 },
            { file, offset: 1 },
          ],
        },
      ],
    });
    const id = created[0]!;
    await h.run('clip.setTake', { clipId: id, take: 1 });
    await h.run('clip.setGain', { clipId: id, db: -3 });
    await h.run('clip.setFades', { clipId: id, fadeIn: 0.25, fadeOut: 0.5 });
    expect(clip(id)).toMatchObject({ activeTake: 1, gain: -3, fadeIn: 0.25, fadeOut: 0.5 });
    await bad('clip.setTake', { clipId: id, take: 5 }, /has no take 6/);
    await bad('clip.setGain', { clipId: id, db: 40 }, /between -60 and 12/);
    await bad('clip.setFades', { clipId: id, fadeIn: -1 }, /between 0 and 600/);
  });
});

describe('range commands', () => {
  it('range.split / delete / duplicate / copy', async () => {
    const file = await h.wav('r.wav', 8);
    await addAudioClip(h, ids().guitar, 0, 8, file);
    const tracks = [ids().guitar];
    const split = await h.run<{ created: string[] }>('range.split', {
      trackIds: tracks,
      start: 2,
      end: 4,
    });
    expect(split.created).toHaveLength(2);
    await h.run('range.delete', { trackIds: tracks, start: 2, end: 4 });
    expect(song().tracks[0]!.clips.map((c) => [c.start, c.length])).toEqual([
      [0, 2],
      [4, 4],
    ]);
    const dup = await h.run<{ created: string[] }>('range.duplicate', {
      trackIds: tracks,
      start: 0,
      end: 2,
    });
    expect(clip(dup.created[0]!)).toMatchObject({ start: 2, length: 2 });
    const rev = h.core.rev;
    const copied = await h.run<{ clips: { trackId: string; clips: AudioClip[] }[] }>('range.copy', {
      trackIds: tracks,
      start: 1,
      end: 5,
    });
    expect(copied.clips[0]!.clips.map((c) => [c.start, c.length])).toEqual([
      [0, 1],
      [1, 2],
      [3, 1],
    ]);
    expect(h.core.rev).toBe(rev);
    await bad('range.split', { trackIds: tracks, start: 3 }, /end is required/);
    await bad('range.delete', { trackIds: tracks, start: 4, end: 4 }, /selection is empty/);
    await bad('range.duplicate', { trackIds: ['nope'], start: 0, end: 1 }, /No track nope/);
    await bad('range.copy', { trackIds: [], start: 0, end: 1 }, /at least 1/);
  });
});

describe('drum commands', () => {
  it('drums.addClip / addNote / setVelocity / removeNote', async () => {
    const { clipId } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: ids().drums,
      start: 0,
      length: 4,
    });
    const { noteId } = await h.run<{ noteId: string }>('drums.addNote', {
      clipId,
      beat: 1,
      drum: 'snare',
    });
    await h.run('drums.setVelocity', { clipId, noteId, velocity: 64 });
    expect(clip(clipId).notes).toEqual([{ id: noteId, beat: 1, drum: 'snare', velocity: 64 }]);
    await h.run('drums.removeNote', { clipId, noteId });
    expect(clip(clipId).notes).toEqual([]);
    await bad('drums.addClip', { trackId: ids().guitar, start: 0, length: 4 }, /not a drum track/);
    await bad('drums.addNote', { clipId, beat: 1, drum: 'cowbell' }, /one of kick/);
    await bad('drums.setVelocity', { clipId, noteId, velocity: 0 }, /between 1 and 127/);
    await bad('drums.removeNote', { clipId, noteId: 'nope' }, /No note nope/);
  });
});

describe('effect and bus commands', () => {
  it('effect.add / set / toggle / move / remove and bus.setVolume', async () => {
    const target = ids().vocals;
    const { effectId } = await h.run<{ effectId: string }>('effect.add', {
      target,
      type: 'compressor',
    });
    const gate = await h.run<{ effectId: string }>('effect.add', {
      target,
      type: 'gate',
      index: 0,
    });
    await h.run('effect.set', { target, effectId, params: { ratio: 99, threshold: -20 } });
    await h.run('effect.toggle', { target, effectId, on: false });
    await h.run('effect.move', { target, effectId, toIndex: 0 });
    const fx = song().tracks[1]!.effects;
    expect(fx.map((e) => e.id)).toEqual([effectId, gate.effectId]);
    expect(fx[0]).toMatchObject({ on: false, params: { ratio: 20, threshold: -20 } });
    await h.run('effect.remove', { target, effectId: gate.effectId });
    await h.run('bus.setVolume', { bus: 'master', db: -3 });
    expect(song().master.volume).toBe(-3);
    await bad('effect.add', { target: 'nowhere', type: 'eq' }, /No track or bus nowhere/);
    await bad('effect.set', { target, effectId, params: { wobble: 1 } }, /has no parameter wobble/);
    await bad('effect.toggle', { target, effectId: 'nope', on: true }, /No effect nope/);
    await bad('effect.move', { target, effectId, toIndex: 'x' }, /finite number/);
    await bad('effect.remove', { target: 'master', effectId }, /No effect/);
    await bad('bus.setVolume', { bus: 'aux', db: 0 }, /one of reverb, master/);
  });
});

describe('marker commands', () => {
  it('marker.add / rename / move / remove', async () => {
    const { markerId } = await h.run<{ markerId: string }>('marker.add', {
      beat: 32,
      name: 'CHORUS',
    });
    await h.run('marker.rename', { markerId, name: 'HOOK' });
    await h.run('marker.move', { markerId, beat: 16 });
    expect(song().markers).toEqual([{ id: markerId, beat: 16, name: 'HOOK' }]);
    await h.run('marker.remove', { markerId });
    expect(song().markers).toEqual([]);
    await bad('marker.add', { beat: -1, name: 'X' }, /between 0 and/);
    await bad('marker.rename', { markerId: 'nope', name: 'x' }, /No marker nope/);
    await bad('marker.move', { markerId }, /beat is required/);
    await bad('marker.remove', {}, /markerId is required/);
  });
});

describe('session commands', () => {
  it('loop.set / click.set / countIn.set', async () => {
    await h.run('loop.set', { on: true, start: 8, end: 24 });
    await h.run('click.set', { on: false });
    await h.run('countIn.set', { bars: 2 });
    expect(song().session).toMatchObject({
      loop: { on: true, start: 8, end: 24 },
      click: false,
      countInBars: 2,
    });
    expect(h.core.undo.canUndo).toBe(false);
    await bad('loop.set', { start: 30 }, /end must be after its start/);
    await bad('click.set', {}, /on is required/);
    await bad('countIn.set', { bars: 3 }, /one of 0, 1, 2/);
  });
});

describe('transport, undo and history', () => {
  it('transport.play / locate / stop', async () => {
    await h.run('transport.locate', { beat: 8 });
    await h.run('transport.play', {});
    await new Promise((r) => setTimeout(r, 80));
    const status = await h.engine.request<{ playing: boolean; beat: number }>({ type: 'status' });
    expect(status.playing).toBe(true);
    expect(status.beat).toBeGreaterThan(8);
    await h.run('transport.stop');
    await bad('transport.play', { from: -2 }, /between 0 and/);
    await bad('transport.locate', {}, /beat is required/);
    await bad('transport.stop', { now: true }, /Unknown argument/);
  });

  describe('stop while a long command has its turn', () => {
    const engineIs = () =>
      h.engine.request<{ playing: boolean; recording: boolean }>({ type: 'status' });
    /** Something that takes long, as drums being written do. */
    const long = () => {
      let end = () => {};
      const over = new Promise<void>((resolve) => (end = resolve));
      return { done: h.core.queue.run(() => over), end };
    };

    it('ends the sound at once', async () => {
      await h.run('transport.play', { from: 0 });
      await waitFor(() => h.core.transport.playing, { what: 'the song to play' });
      const job = long();
      const stopped = h.run('transport.stop');
      const silence = async () => !(await engineIs()).playing;
      await waitFor(silence, { what: 'silence' }).finally(job.end);
      await Promise.all([job.done, stopped]);
    });

    it('ends a PLAY as well that waited there before it', async () => {
      const job = long();
      const played = h.run('transport.play', { from: 0 });
      const stopped = h.run('transport.stop');
      job.end();
      await Promise.all([job.done, played, stopped]);
      expect((await engineIs()).playing).toBe(false);
    });

    it('leaves a take running until its turn comes, or it would land without one', async () => {
      await h.run('track.arm', { trackId: ids().guitar, on: true });
      await h.run('countIn.set', { bars: 0 });
      await h.run('transport.record', { from: 0 });
      const job = long();
      const stopped = h.run('transport.stop');
      await new Promise((r) => setTimeout(r, 100));
      expect((await engineIs()).recording).toBe(true);
      job.end();
      await Promise.all([job.done, stopped]);
      expect((await engineIs()).recording).toBe(false);
    });
  });

  it('transport.record lands a take as one undo step', async () => {
    await h.run('track.arm', { trackId: ids().guitar, on: true });
    await h.run('countIn.set', { bars: 0 });
    const { takeNumber } = await h.run<{ takeNumber: number }>('transport.record', { from: 4 });
    expect(takeNumber).toBe(1);
    await new Promise((r) => setTimeout(r, 150));
    await h.run('transport.stop');
    const landed = song().tracks[0]!.clips[0] as AudioClip;
    expect(landed.start).toBe(4);
    expect(h.core.undo.undoLabel).toBe('Record take 1');
    await bad('transport.record', { from: 'now' }, /finite number/);
  });

  it('undo / redo / history with labels', async () => {
    await h.run('marker.add', { beat: 4, name: 'A' });
    await h.run('song.setTempo', { bpm: 100 });
    expect(await h.run('history')).toEqual({
      undo: [{ label: 'Add marker' }, { label: 'Change tempo' }],
      redo: [],
    });
    expect(await h.run('undo')).toEqual({ label: 'Change tempo' });
    expect(song().tempo).toBe(120);
    expect(await h.run('redo')).toEqual({ label: 'Change tempo' });
    expect(song().tempo).toBe(100);
    await h.run('undo');
    await h.run('undo');
    await bad('undo', {}, /Nothing to undo/);
    await h.run('redo');
    await h.run('redo');
    await bad('redo', {}, /Nothing to redo/);
    await bad('history', { all: 1 }, /Unknown argument/);
  });
});

describe('export, analysis and agent', () => {
  it('export.mp3 refuses an empty song and bad spans', async () => {
    await bad('export.mp3', {}, /Nothing to export yet/);
    await bad('export.mp3', { start: 8, end: 4 }, /end must be after its start/);
  });

  it('analysis.noiseFloor', async () => {
    const file = await h.wav('n.wav', 1, 0.01);
    await addAudioClip(h, ids().guitar, 0, 2, file);
    const { db } = await h.run<{ db: number }>('analysis.noiseFloor', { trackId: ids().guitar });
    expect(db).toBeCloseTo(-40, 0);
    await bad('analysis.noiseFloor', { trackId: ids().vocals }, /has no audio clips/);
  });

  it('agent.send / agent.cancel', async () => {
    expect(await h.run('agent.send', { text: 'loop the chorus' })).toEqual({
      conversationId: 'conv-1',
      turnId: 'turn-1',
    });
    await h.run('agent.cancel', { conversationId: 'conv-1' });
    expect(stubAgent.sent).toContain('loop the chorus');
    expect(stubAgent.cancelled).toContain('conv-1');
    await bad('agent.send', { text: '' }, /must not be empty/);
    await bad('agent.cancel', {}, /conversationId is required/);
  });
});
