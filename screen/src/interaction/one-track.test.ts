import { describe, expect, it } from 'vitest';
import { audioClip, drumClip, songWith } from '../../../core/test/song-builders.ts';
import { createGroup } from '../../../core/src/model/group-ops.ts';
import { makeEffect, tidySong } from '../../../core/src/model/song-factory.ts';
import { addTrack } from '../../../core/src/model/track-ops.ts';
import type { AudioClip, Song, Track } from '../../../core/src/model/types.ts';
import { oneTrackOf } from './one-track.ts';

const named = (song: Song, name: string): Track => song.tracks.find((t) => t.name === name)!;
const session = (song: Song, name: string) => song.session.tracks[named(song, name).id]!;
/** GUITAR, GUITAR 2 and GUITAR 3 in the group GUITARS, one after the other, all of one sound. */
function guitars(): Song {
  const song = songWith(audioClip(0, 8));
  for (const [name, start] of [
    ['GUITAR 2', 8],
    ['GUITAR 3', 16],
  ] as const) {
    addTrack(song, { kind: 'audio', name });
    named(song, name).clips = [audioClip(start, 8)];
  }
  group(song, ['GUITAR', 'GUITAR 2', 'GUITAR 3']);
  return song;
}
function group(song: Song, names: string[], name = 'GUITARS') {
  song.groups = song.groups.filter((g) => g.name !== name);
  const ids = names.map((n) => named(song, n).id);
  createGroup(song, ids, name);
  tidySong(song);
}
const step = (song: Song) =>
  oneTrackOf(
    song,
    song.groups.find((g) => g.name === 'GUITARS')!,
  );
const text = (song: Song): string => {
  const s = step(song);
  return 'why' in s ? `no: ${s.why}` : s.ask.text;
};

describe('the question before MAKE ONE TRACK', () => {
  it('says that the clips move when the tracks sound the same', () => {
    const song = guitars();
    expect(step(song)).toEqual({
      trackIds: ['GUITAR', 'GUITAR 2', 'GUITAR 3'].map((name) => named(song, name).id),
      ask: {
        title: 'MAKE ONE TRACK OF GUITARS?',
        text:
          'The clips of 3 tracks go onto one track that sounds the same. ' + 'CTRL+Z undoes it.',
        yes: 'MAKE ONE TRACK',
        no: 'CANCEL',
      },
    });
  });

  it('names what a recording takes away, and only that', () => {
    const song = guitars();
    named(song, 'GUITAR').volume = -3;
    const same = '3 tracks become one recording that sounds the same. ';
    expect(text(song)).toBe(`${same}Their faders cannot be changed after that. CTRL+Z undoes it.`);
    named(song, 'GUITAR 2').effects = [{ ...makeEffect('eq'), on: false }];
    expect(text(song)).toContain('Their faders cannot be changed');
    named(song, 'GUITAR 2').effects = [makeEffect('eq')];
    (named(song, 'GUITAR 3').clips[0] as AudioClip).takes.push({ id: 't', file: 'b', offset: 0 });
    expect(text(song)).toBe(
      `${same}Their faders and effects cannot be changed after that, and 1 other take is left ` +
        'out. CTRL+Z undoes it.',
    );
    named(song, 'GUITAR').clips = [audioClip(0, 4, [{}, {}, {}])];
    named(song, 'DRUMS').clips = [drumClip(0, 4)];
    group(song, ['GUITAR', 'GUITAR 2', 'GUITAR 3', 'DRUMS']);
    expect(text(song)).toBe(
      '4 tracks become one recording that sounds the same. Their faders, effects and drum hits ' +
        'cannot be changed after that, and 3 other takes are left out. CTRL+Z undoes it.',
    );
  });

  it('says when the reverb is recorded with them', () => {
    const song = guitars();
    named(song, 'GUITAR').reverbSend = -10;
    expect(text(song)).toContain('that. The reverb goes into the recording. CTRL+Z');
  });

  it('leaves out what is muted, and says so', () => {
    const song = guitars();
    session(song, 'GUITAR 2').mute = true;
    expect(step(song)).toMatchObject({
      trackIds: [named(song, 'GUITAR').id, named(song, 'GUITAR 3').id],
    });
    expect(text(song)).toBe(
      'The clips of 2 tracks go onto one track that sounds the same. ' +
        'GUITAR 2 is muted and stays as it is. CTRL+Z undoes it.',
    );
    addTrack(song, { kind: 'audio', name: 'GUITAR 4' });
    named(song, 'GUITAR 4').clips = [audioClip(0, 2)];
    group(song, ['GUITAR', 'GUITAR 2', 'GUITAR 3', 'GUITAR 4']);
    session(song, 'GUITAR 4').mute = true;
    expect(text(song)).toContain('GUITAR 2 and GUITAR 4 are muted and stay as they are.');
  });

  it('takes empty tracks along, and says so', () => {
    const song = guitars();
    named(song, 'GUITAR 3').clips = [];
    // Muted or not: there is nothing on it to be heard.
    session(song, 'GUITAR 3').mute = true;
    expect(step(song)).toMatchObject({ trackIds: { length: 3 } });
    expect(text(song)).toBe(
      'The clips of 2 tracks go onto one track that sounds the same. ' +
        'GUITAR 3 has no clips and goes too. CTRL+Z undoes it.',
    );
    named(song, 'GUITAR').clips = [];
    expect(text(song)).toBe(
      'Only GUITAR 2 has clips: it stays, and the empty tracks go. CTRL+Z undoes it.',
    );
  });
});

describe('why MAKE ONE TRACK is greyed', () => {
  it('for one track, a muted group, and one with a single track that is heard', () => {
    const song = guitars();
    song.session.groups[song.groups[0]!.id]!.mute = true;
    expect(text(song)).toBe('no: GUITARS is muted: switch its M off first');
    song.session.groups[song.groups[0]!.id]!.mute = false;
    session(song, 'GUITAR').mute = true;
    session(song, 'GUITAR 2').mute = true;
    expect(text(song)).toBe(
      'no: Fewer than two of its tracks are heard: switch M off on the others first',
    );
    group(song, ['GUITAR']);
    expect(text(song)).toBe('no: It has only one track');
  });

  it('for whatever the core refuses, in its words', () => {
    const song = guitars();
    session(song, 'GUITAR').solo = true;
    expect(text(song)).toMatch(/^no: Some of these tracks are on solo and some are not/);
    session(song, 'GUITAR').solo = false;
    for (const track of song.tracks) track.clips = [];
    expect(text(song)).toMatch(/^no: There are no clips on these tracks/);
  });
});
