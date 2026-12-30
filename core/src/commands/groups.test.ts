// group.*: tracks that stand together, with one hand on all their faders and an M and an S for all.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerOf, addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { onlyTracks } from '../export/only-tracks.ts';
import { loadSong } from '../model/song-load.ts';
import type { Song, Track, TrackGroup } from '../model/types.ts';

let h: Harness;
/** GUITAR, VOCALS, DRUMS, GUITAR 2, KEYS, GUITAR 3 */
beforeEach(async () => {
  h = await startHarness();
  for (const name of ['GUITAR 2', 'KEYS', 'GUITAR 3']) {
    await h.run('track.add', { kind: 'audio', name });
  }
});
afterEach(async () => {
  await h.close();
});

const track = (name: string) => h.core.song.tracks.find((t) => t.name === name) as Track;
const id = (name: string) => track(name).id;
const ids = (...names: string[]) => names.map(id);
const group = (name: string) => h.core.song.groups.find((g) => g.name === name) as TrackGroup;
const switches = (name: string) => h.core.song.session.groups[group(name).id]!;
const steps = () => h.core.undo.history().undo.length;
/** The list from the top: the tracks of a group stand in brackets behind its name. */
const list = (song: Song = h.core.song) => {
  let text = '';
  let open: string | undefined;
  for (const t of song.tracks) {
    if (open !== t.groupId && open) text += ']';
    if (open !== t.groupId && t.groupId) {
      text += ` ${song.groups.find((g) => g.id === t.groupId)!.name}[`;
    }
    text += open === t.groupId || !t.groupId ? ` ${t.name}` : t.name;
    open = t.groupId;
  }
  return (open ? `${text}]` : text).trim().replaceAll('GUITAR', 'GTR');
};
const make = async (names: string[], name?: string) =>
  (await h.run<{ groupId: string }>('group.create', { trackIds: ids(...names), name })).groupId;
const faders = (...names: string[]) => names.map((name) => track(name).volume);

describe('group.create', () => {
  it('brings the tracks together where the first of them stands, in one undo step', async () => {
    const before = h.core.song;
    const at = steps();
    const groupId = await make(['GUITAR 3', 'GUITAR', 'GUITAR 2'], 'GUITARS');
    expect(list()).toBe('GTRS[GTR GTR 2 GTR 3] VOCALS DRUMS KEYS');
    expect(h.core.song.groups).toEqual([
      { id: groupId, name: 'GUITARS', color: before.tracks[0]!.color },
    ]);
    expect(switches('GUITARS')).toEqual({ open: true, mute: false, solo: false });
    expect(steps()).toBe(at + 1);
    expect(h.core.undo.undoLabel).toBe('Group tracks');
    await h.run('undo');
    expect(h.core.song).toEqual(before);
    await h.run('redo');
    expect(list()).toBe('GTRS[GTR GTR 2 GTR 3] VOCALS DRUMS KEYS');
    expect(group('GUITARS').id).toBe(groupId);
  });

  it('is called by the words that the names of its tracks begin with, else GROUP', async () => {
    await make(['GUITAR', 'GUITAR 2']);
    await make(['VOCALS', 'KEYS']);
    await make(['DRUMS', 'GUITAR 3']);
    expect(list()).toBe('GTR[GTR GTR 2] GROUP[VOCALS KEYS] GROUP 2[DRUMS GTR 3]');
    await h.run('track.rename', { trackId: id('KEYS'), name: 'Lead Vocals Low' });
    await h.run('track.rename', { trackId: id('DRUMS'), name: 'lead vocals High' });
    await make(['Lead Vocals Low', 'lead vocals High']);
    expect(list()).toBe(
      'GTR[GTR GTR 2] GROUP[VOCALS] Lead Vocals[Lead Vocals Low lead vocals High] GROUP 2[GTR 3]',
    );
  });

  it('takes a track out of its group, and a group without tracks is gone', async () => {
    await make(['GUITAR', 'GUITAR 2', 'GUITAR 3'], 'A');
    await make(['GUITAR 2'], 'B');
    expect(list()).toBe('A[GTR GTR 3] B[GTR 2] VOCALS DRUMS KEYS');
    await make(['GUITAR', 'GUITAR 3'], 'C');
    expect(list()).toBe('C[GTR GTR 3] B[GTR 2] VOCALS DRUMS KEYS');
    expect(Object.keys(h.core.song.session.groups)).toHaveLength(2);
    expect(h.core.song.groups.map((g) => g.name)).toEqual(['C', 'B']);
  });

  it('refuses a track that is not there', async () => {
    expect(await answerOf(h.run('group.create', { trackIds: ['nope'] }))).toBe('No track nope');
    expect(await answerOf(h.run('group.create', { trackIds: [] }))).toMatch(/at least 1/);
    expect(await answerOf(h.run('group.set', { groupId: 'nope', name: 'X' }))).toBe(
      'No group nope',
    );
    expect(h.core.song.groups).toEqual([]);
  });
});

describe('group.set, group.remove and group.move', () => {
  it('gives it another name, another colour and other tracks', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.set', { groupId, name: 'RHYTHM', color: 'pink' });
    expect(h.core.song.groups).toEqual([{ id: groupId, name: 'RHYTHM', color: 'pink' }]);
    expect(h.core.undo.undoLabel).toBe('Change group');
    // It stays where it is; who is new to it goes to its end, whoever leaves stands under it.
    await h.run('group.set', { groupId, trackIds: ids('KEYS', 'VOCALS', 'GUITAR 2') });
    expect(list()).toBe('GTR RHYTHM[GTR 2 VOCALS KEYS] DRUMS GTR 3');
    await h.run('group.set', { groupId, trackIds: ids('GUITAR', 'GUITAR 3') });
    expect(list()).toBe('GTR 2 VOCALS KEYS RHYTHM[GTR GTR 3] DRUMS');
    expect(await answerOf(h.run('group.set', { groupId }))).toMatch(/Nothing to change/);
  });

  it('takes the group away and leaves its tracks where they are', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2', 'GUITAR 3'], 'A');
    await h.run('group.remove', { groupId });
    expect(list()).toBe('GTR GTR 2 GTR 3 VOCALS DRUMS KEYS');
    expect(h.core.song.groups).toEqual([]);
    expect(h.core.song.session.groups).toEqual({});
    expect(h.core.undo.undoLabel).toBe('Ungroup tracks');
  });

  it('moves all of it, and never into the middle of another group', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await make(['VOCALS', 'DRUMS'], 'B');
    await h.run('group.move', { groupId, toIndex: 4 });
    expect(list()).toBe('B[VOCALS DRUMS] KEYS GTR 3 A[GTR GTR 2]');
    await h.run('group.move', { groupId, toIndex: 1 });
    expect(list()).toBe('B[VOCALS DRUMS] A[GTR GTR 2] KEYS GTR 3');
    await h.run('group.move', { groupId, toIndex: 0 });
    expect(list()).toBe('A[GTR GTR 2] B[VOCALS DRUMS] KEYS GTR 3');
  });
});

describe('tracks that come and go', () => {
  const move = (name: string, toIndex: number, groupId?: string | null) =>
    h.run('track.move', {
      trackId: id(name),
      toIndex,
      ...(groupId === undefined ? {} : { groupId }),
    });

  it('joins the group it is put into the middle of, and leaves the one it is taken out of', async () => {
    const a = await make(['GUITAR', 'GUITAR 2', 'GUITAR 3'], 'A');
    expect(list()).toBe('A[GTR GTR 2 GTR 3] VOCALS DRUMS KEYS');
    await move('KEYS', 1);
    expect(list()).toBe('A[GTR KEYS GTR 2 GTR 3] VOCALS DRUMS');
    // At the edge of its own group it stays in it; one that comes from elsewhere stands beside it.
    await move('KEYS', 3);
    expect(list()).toBe('A[GTR GTR 2 GTR 3 KEYS] VOCALS DRUMS');
    await move('DRUMS', 4);
    expect(list()).toBe('A[GTR GTR 2 GTR 3 KEYS] DRUMS VOCALS');
    await move('GUITAR', 5);
    expect(list()).toBe('A[GTR 2 GTR 3 KEYS] DRUMS VOCALS GTR');
    // Said in so many words: into it at its edge, or out of it at the same place.
    await move('GUITAR', 3, a);
    expect(list()).toBe('A[GTR 2 GTR 3 KEYS GTR] DRUMS VOCALS');
    await move('GUITAR', 3, null);
    expect(list()).toBe('A[GTR 2 GTR 3 KEYS] GTR DRUMS VOCALS');
    expect(await answerOf(move('GUITAR', 0, 'nope'))).toBe('No group nope');
  });

  it('a group of one moves with its track', async () => {
    await make(['GUITAR'], 'A');
    await move('GUITAR', 2);
    expect(list()).toBe('VOCALS DRUMS A[GTR] GTR 2 KEYS GTR 3');
  });

  it('a copy, a double and a stretch with an effect stay with their track', async () => {
    await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('track.duplicate', { trackId: id('GUITAR 2') });
    await h.run('track.double', { trackId: id('GUITAR') });
    expect(list()).toBe('A[GTR GTR 5 GTR 2 GTR 4] VOCALS DRUMS KEYS GTR 3');
    await addAudioClip(h, id('GUITAR 2'), 0, 8, await h.wav('riff.wav', 4));
    await h.run('range.effect', {
      ...{ trackIds: ids('GUITAR 2'), start: 0, end: 4, style: 'radio' },
    });
    expect(list()).toBe('A[GTR GTR 5 GTR 2 GTR 2 RADIO GTR 4] VOCALS DRUMS KEYS GTR 3');
  });

  it('a new track between two of a group is one of it, at the end of it is not', async () => {
    await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('track.add', { kind: 'audio', name: 'X', index: 1 });
    await h.run('track.add', { kind: 'audio', name: 'Y', index: 3 });
    expect(list()).toBe('A[GTR X GTR 2] Y VOCALS DRUMS KEYS GTR 3');
  });

  it('files dropped on a track of a group go into the group', async () => {
    await make(['GUITAR', 'GUITAR 2'], 'A');
    const files = [await h.wav('one.wav', 1), await h.wav('two.wav', 1)];
    await h.run('audio.import', {
      paths: files.map((f) => `${h.core.songDir}/${f}`),
      trackId: id('GUITAR 2'),
    });
    expect(list()).toBe('A[GTR GTR 2 one two] VOCALS DRUMS KEYS GTR 3');
  });

  it('the last track that is removed takes the group with it, and undo brings both back', async () => {
    const groupId = await make(['GUITAR'], 'A');
    await h.run('group.mute', { groupId, on: true });
    await h.run('track.remove', { trackId: id('GUITAR') });
    expect(h.core.song.groups).toEqual([]);
    await h.run('undo');
    expect(list()).toBe('A[GTR] VOCALS DRUMS GTR 2 KEYS GTR 3');
    expect(switches('A')).toEqual({ open: true, mute: true, solo: false });
  });
});

describe('group.setVolume', () => {
  const start = async (...dbs: number[]) => {
    const names = ['GUITAR', 'GUITAR 2', 'GUITAR 3'];
    for (const [i, db] of dbs.entries()) {
      await h.run('track.setVolume', { trackId: id(names[i]!), db });
    }
    return make(names, 'A');
  };
  const set = (groupId: string, db: number) =>
    h.run<{ db: number }>('group.setVolume', { groupId, db });

  it('puts the loudest fader there, and the others keep their distance', async () => {
    const groupId = await start(-3, -7.5, 0.4);
    const at = steps();
    expect(await set(groupId, -6)).toEqual({ db: -6 });
    expect(faders('GUITAR', 'GUITAR 2', 'GUITAR 3')).toEqual([-9.4, -13.9, -6]);
    expect(faders('VOCALS')).toEqual([0]);
    expect(steps()).toBe(at + 1);
    expect(h.core.undo.undoLabel).toBe('Change group volume');
    await set(groupId, 0.4);
    expect(faders('GUITAR', 'GUITAR 2', 'GUITAR 3')).toEqual([-3, -7.5, 0.4]);
  });

  it('leaves a silent one silent, and stops before another one gets there', async () => {
    const groupId = await start(0, -40, -60);
    expect(await set(groupId, -50)).toEqual({ db: -19.9 });
    expect(faders('GUITAR', 'GUITAR 2', 'GUITAR 3')).toEqual([-19.9, -59.9, -60]);
    await set(groupId, 6);
    expect(faders('GUITAR', 'GUITAR 2', 'GUITAR 3')).toEqual([6, -34, -60]);
  });

  it('brings all of them up when all are silent', async () => {
    const groupId = await start(-60, -60, -60);
    expect(await set(groupId, -12)).toEqual({ db: -12 });
    expect(faders('GUITAR', 'GUITAR 2', 'GUITAR 3')).toEqual([-12, -12, -12]);
  });

  it('is heard while the hand still holds it, and changes the song only when it lets go', async () => {
    const groupId = await start(-3, -7, 0);
    const { rev } = h.core;
    await h.run('mix.preview', { target: groupId, volume: -10 });
    const heard = () => h.engine.song!.tracks.slice(0, 3).map((t) => t.volume);
    expect(heard()).toEqual([-13, -17, -10]);
    expect(h.core.rev).toBe(rev);
    await h.run('mix.preview', { target: groupId, clear: true });
    expect(heard()).toEqual([-3, -7, 0]);
    await h.run('mix.preview', { target: groupId, volume: -10 });
    await h.run('group.setVolume', { groupId, db: -8 });
    expect(heard()).toEqual([-11, -15, -8]);
    // Another one's fader is no reason to let go of it.
    await h.run('mix.preview', { target: groupId, volume: -20 });
    await h.run('track.setVolume', { trackId: id('VOCALS'), db: -1 });
    expect(heard()).toEqual([-23, -27, -20]);
    expect(await answerOf(h.run('mix.preview', { target: groupId, pan: 0.5 }))).toMatch(
      /only a track has a pan/i,
    );
  });

  it('is still heard when another hand puts its tracks in another order', async () => {
    const groupId = await start(-3, -7, 0);
    await h.run('mix.preview', { target: groupId, volume: -10 });
    await h.run('track.move', { trackId: id('GUITAR'), toIndex: 1 });
    expect(list()).toMatch(/^A\[GTR 2 GTR GTR 3\]/);
    const heard = () => h.engine.song!.tracks.slice(0, 3).map((t) => t.volume);
    expect(heard()).toEqual([-17, -13, -10]);
    // One that leaves it is not in that hand any more: the hand has to take hold again.
    await h.run('track.move', { trackId: id('GUITAR'), toIndex: 5 });
    expect(faders('GUITAR 2', 'GUITAR 3')).toEqual([-7, 0]);
    expect(heard().slice(0, 2)).toEqual([-7, 0]);
  });
});

describe('M and S of a group', () => {
  /** What the engine is told, which knows tracks only. */
  const told = (flag: 'mute' | 'solo') =>
    h.engine
      .song!.tracks.filter((t) => h.engine.song!.session.tracks[t.id]![flag])
      .map((t) => t.name);
  const own = (flag: 'mute' | 'solo') =>
    h.core.song.tracks.filter((t) => h.core.song.session.tracks[t.id]![flag]).map((t) => t.name);

  it('silences all its tracks and leaves their own switches alone', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('track.mute', { trackId: id('GUITAR 2'), on: true });
    const at = steps();
    await h.run('group.mute', { groupId, on: true });
    expect(told('mute')).toEqual(['GUITAR', 'GUITAR 2']);
    expect(own('mute')).toEqual(['GUITAR 2']);
    expect(switches('A').mute).toBe(true);
    await h.run('group.mute', { groupId, on: false });
    expect(told('mute')).toEqual(['GUITAR 2']);
    expect(steps(), 'a switch is no undo step').toBe(at);
  });

  it('lets only its tracks be heard, and those with an S of their own', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('track.solo', { trackId: id('DRUMS'), on: true });
    await h.run('group.solo', { groupId, on: true });
    expect(told('solo')).toEqual(['GUITAR', 'GUITAR 2', 'DRUMS']);
    expect(own('solo')).toEqual(['DRUMS']);
  });

  it('a track that joins or leaves the group is silent or heard as the group says', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.mute', { groupId, on: true });
    await h.run('track.move', { trackId: id('KEYS'), toIndex: 1 });
    expect(told('mute')).toEqual(['GUITAR', 'KEYS', 'GUITAR 2']);
    // Nothing begins to sound because a group was taken apart: its M stays on each of them.
    await h.run('track.move', { trackId: id('KEYS'), toIndex: 5 });
    expect(told('mute')).toEqual(['GUITAR', 'GUITAR 2', 'KEYS']);
    expect(own('mute')).toEqual(['KEYS']);
    await h.run('group.remove', { groupId });
    expect(told('mute')).toEqual(['GUITAR', 'GUITAR 2', 'KEYS']);
    expect(own('mute')).toEqual(['GUITAR', 'GUITAR 2', 'KEYS']);
  });

  it('a track that leaves a group with its S on is still heard', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.solo', { groupId, on: true });
    await h.run('group.set', { groupId, trackIds: ids('GUITAR') });
    expect(told('solo')).toEqual(['GUITAR', 'GUITAR 2']);
    expect(own('solo')).toEqual(['GUITAR 2']);
  });

  it('undo takes back what a group left on its tracks, and redo leaves it there again', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2', 'KEYS'], 'A');
    await h.run('track.mute', { trackId: id('KEYS'), on: true });
    await h.run('group.mute', { groupId, on: true });
    await h.run('group.remove', { groupId });
    expect(own('mute')).toEqual(['GUITAR', 'GUITAR 2', 'KEYS']);
    await h.run('undo');
    expect(switches('A').mute).toBe(true);
    expect(own('mute'), 'KEYS had one before').toEqual(['KEYS']);
    await h.run('redo');
    expect(own('mute')).toEqual(['GUITAR', 'GUITAR 2', 'KEYS']);
    await h.run('undo');
    // So the M of the group is all there is to press: its tracks are heard again.
    await h.run('group.mute', { groupId, on: false });
    expect(told('mute')).toEqual(['KEYS']);
    // It was off when they left it now, and nothing falls silent.
    await h.run('redo');
    expect(told('mute')).toEqual(['KEYS']);
  });

  it('undo goes by the M that is on, not by who pressed it', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.mute', { groupId, on: true });
    await h.run('group.remove', { groupId });
    for (const on of [false, true]) await h.run('track.mute', { trackId: id('GUITAR'), on });
    await h.run('undo');
    expect(told('mute')).toEqual(['GUITAR', 'GUITAR 2']);
    // Both had the same red M a moment ago, so they do the same now.
    await h.run('group.mute', { groupId, on: false });
    expect(told('mute')).toEqual([]);
  });

  it('a track that undo takes back into its group has no S of its own', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.solo', { groupId, on: true });
    await h.run('track.move', { trackId: id('GUITAR 2'), toIndex: 5 });
    expect(own('solo')).toEqual(['GUITAR 2']);
    await h.run('undo');
    expect(told('solo')).toEqual(['GUITAR', 'GUITAR 2']);
    expect(own('solo')).toEqual([]);
  });

  it('undo lets no track sound whose group is not silent any more', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.mute', { groupId, on: true });
    await h.run('track.move', { trackId: id('GUITAR 2'), toIndex: 5 });
    await h.run('group.mute', { groupId, on: false });
    expect(told('mute')).toEqual(['GUITAR 2']);
    await h.run('undo');
    expect(list()).toMatch(/^A\[GTR GTR 2\]/);
    expect(told('mute')).toEqual(['GUITAR 2']);
  });

  it('nothing begins to sound because undo takes a group apart', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.mute', { groupId, on: true });
    const before = h.core.song.session;
    await h.run('undo');
    expect(own('mute')).toEqual(['GUITAR', 'GUITAR 2']);
    await h.run('redo');
    expect(h.core.song.session).toEqual(before);
  });

  it('neither does an earlier version of the song, and its groups have their M as it was', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.mute', { groupId, on: true });
    await h.core.saveNow();
    const [version] = await readdir(join(h.core.songDir, 'versions'));
    const back = { id: version!.slice('song-'.length, -'.json'.length) };
    await h.run('group.remove', { groupId });
    expect(own('mute')).toEqual(['GUITAR', 'GUITAR 2']);
    await h.run('song.restoreVersion', back);
    expect(switches('A').mute).toBe(true);
    expect(own('mute')).toEqual([]);
  });

  it('an earlier version takes back the S that a track got from its group', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('track.solo', { trackId: id('GUITAR'), on: true });
    await h.run('group.solo', { groupId, on: true });
    await h.core.saveNow();
    const [version] = await readdir(join(h.core.songDir, 'versions'));
    const back = { id: version!.slice('song-'.length, -'.json'.length) };
    await h.run('group.set', { groupId, trackIds: ids('GUITAR') });
    expect(own('solo')).toEqual(['GUITAR', 'GUITAR 2']);
    await h.run('song.restoreVersion', back);
    expect(told('solo')).toEqual(['GUITAR', 'GUITAR 2']);
    expect(own('solo'), 'GUITAR had one before').toEqual(['GUITAR']);
    // A group that comes back from the version is not on solo: its tracks keep what they have.
    await h.run('group.remove', { groupId });
    await h.run('song.restoreVersion', back);
    expect(switches('A').solo).toBe(false);
    expect(told('solo')).toEqual(['GUITAR', 'GUITAR 2']);
  });

  it('does not silence the files of export.stems', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.mute', { groupId, on: true });
    const stem = onlyTracks(h.core.song, [id('GUITAR')]);
    expect(stem.session.groups).toEqual({ [groupId]: { open: true, mute: false, solo: false } });
    expect(stem.session.tracks[id('GUITAR')]!.mute).toBe(false);
  });

  it('are saved with the song, and so is whether it is open', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    await h.run('group.open', { groupId, on: false });
    await h.run('group.solo', { groupId, on: true });
    const { songDir } = h.core;
    const before = h.core.song;
    await h.run('song.new', { name: 'Other' });
    await h.run('song.open', { path: songDir });
    expect(h.core.song).toEqual(before);
    expect(switches('A')).toEqual({ open: false, mute: false, solo: true });
  });
});

describe('a song file', () => {
  const file = (change: (song: Song) => void): Song => {
    const raw = structuredClone(h.core.song);
    change(raw);
    return loadSong(JSON.parse(JSON.stringify(raw)));
  };

  it('from before there were groups has none', () => {
    const song = file((s) => {
      delete (s as Partial<Song>).groups;
      delete (s.session as Partial<Song['session']>).groups;
    });
    expect(song).toEqual(h.core.song);
    expect(song.groups).toEqual([]);
    expect(song.session.groups).toEqual({});
  });

  it('says no word of groups when it has none, so an older version reads what it wrote itself', async () => {
    const written = async (...path: string[]) => {
      await h.core.saveNow();
      return readFile(join(h.core.songDir, ...path), 'utf8');
    };
    expect(await written('song.json')).not.toMatch(/group/i);
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    const song = JSON.parse(await written('song.json')) as Song;
    expect(song).toEqual(h.core.song);
    expect(song.tracks.map((t) => t.groupId)).toEqual([groupId, groupId, ...Array(4)]);
    await h.run('group.remove', { groupId });
    expect(await written('song.json')).not.toMatch(/group/i);
    // The state before going back to a version is a file of its own.
    const [version] = await readdir(join(h.core.songDir, 'versions'));
    await h.run('song.restoreVersion', { id: version!.slice('song-'.length, -'.json'.length) });
    const files = await readdir(join(h.core.songDir, 'versions'));
    expect(files.length).toBeGreaterThan(1);
    for (const file of files) expect(await written('versions', file)).not.toMatch(/group/i);
  });

  it('with tracks that stand apart, and with groups that nobody is in, is put right', async () => {
    const groupId = await make(['GUITAR', 'GUITAR 2'], 'A');
    const song = file((s) => {
      s.tracks.push(...s.tracks.splice(1, 1));
      s.groups.push({ id: 'grp-empty', name: 'EMPTY', color: 'pink' });
      s.tracks[1]!.groupId = 'grp-unknown';
      s.session.groups['grp-empty'] = { open: true, mute: true, solo: true };
    });
    expect(list(song)).toBe('A[GTR GTR 2] VOCALS DRUMS KEYS GTR 3');
    expect(Object.keys(song.session.groups)).toEqual([groupId]);
  });

  it('gives a group what it lacks, and refuses what cannot be', async () => {
    const groupId = await make(['GUITAR'], 'A');
    const bare = file((s) => {
      s.groups = [{ id: groupId }] as unknown as TrackGroup[];
      s.session.groups = { [groupId]: {} } as unknown as Song['session']['groups'];
    });
    expect(bare.groups).toEqual([{ id: groupId, name: 'GROUP', color: 'blue' }]);
    expect(bare.session.groups[groupId]).toEqual({ open: true, mute: false, solo: false });
    expect(() => file((s) => (s.groups[0]!.color = 'red' as 'pink'))).toThrow(
      /the color of group 1 is "red"/,
    );
    expect(() => file((s) => (s.groups = 'x' as unknown as TrackGroup[]))).toThrow(
      /the list of groups of the song/,
    );
    // Those are the names of the buses: a fader for one would move the other too.
    for (const bus of ['master', 'reverb'])
      expect(() => file((s) => (s.groups[0]!.id = bus))).toThrow(
        new RegExp(`the id of group 1 is "${bus}"`),
      );
    for (const other of [42, true, {}])
      expect(() => file((s) => (s.tracks[0]!.groupId = other as unknown as string))).toThrow(
        /the group of track 1 is/,
      );
  });
});
