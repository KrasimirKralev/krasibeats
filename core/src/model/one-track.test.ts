// Several tracks into one, on paper: whether they can be one and how, and what the song is then.
// That it sounds the same is checked on the real engine (tests/acceptance/one-track.spec.ts).
import { describe, expect, it } from 'vitest';
import { audioClip, drumClip, songWith } from '../../test/song-builders.ts';
import { createGroup } from './group-ops.ts';
import { makeOneTrack } from './one-track-ops.ts';
import type { Recorded } from './one-track-ops.ts';
import { planOneTrack } from './one-track.ts';
import { makeEffect, tidySong } from './song-factory.ts';
import { addTrack } from './track-ops.ts';
import type { AudioClip, EffectType, Song, Track } from './types.ts';

const named = (song: Song, name: string): Track => song.tracks.find((t) => t.name === name)!;
const ids = (song: Song, names: string[]) => names.map((name) => named(song, name).id);
const session = (song: Song, name: string) => song.session.tracks[named(song, name).id]!;

/** GUITAR, VOCALS, DRUMS, GUITAR 2 and BASS; the guitars play one after the other. */
function band(): Song {
  const song = songWith(audioClip(0, 8, [{}], { name: 'verse' }));
  for (const name of ['GUITAR 2', 'BASS']) addTrack(song, { kind: 'audio', name });
  named(song, 'GUITAR 2').clips = [audioClip(8, 8, [{}, {}], { name: 'chorus', activeTake: 1 })];
  return song;
}
const GUITARS = ['GUITAR', 'GUITAR 2'];

const plan = (song: Song, names = GUITARS) => planOneTrack(song, ids(song, names));
const answer = (song: Song, names = GUITARS): string => {
  try {
    return plan(song, names).how;
  } catch (error) {
    return (error as Error).message;
  }
};

/** Makes one track, tidied up like after every command; returns it. */
function make(song: Song, names = GUITARS, more: { name?: string; recorded?: Recorded } = {}) {
  const id = makeOneTrack(song, plan(song, names), more);
  tidySong(song);
  return song.tracks.find((t) => t.id === id)!;
}
const list = (song: Song) =>
  song.tracks.map(({ name, groupId }) => {
    const group = song.groups.find((g) => g.id === groupId);
    return group ? `${group.name}/${name}` : name;
  });

describe('whether the clips go on one track as they are', () => {
  it('yes with one sound, one after the other', () => {
    expect(plan(band())).toMatchObject({
      how: 'clips',
      reverbInside: false,
      name: 'GUITAR',
      stretches: [{ from: 0, to: 16 }],
    });
  });

  it.each<[string, (track: Track) => void]>([
    ['the fader', (t) => (t.volume = -1)],
    ['the pan', (t) => (t.pan = 0.1)],
    ['the reverb send', (t) => (t.reverbSend = -20)],
    ['one more effect', (t) => t.effects.push(makeEffect('eq'))],
    ['one less', (t) => t.effects.pop()],
    ['a setting of an effect', (t) => (t.effects[0]!.params.mix = 31)],
    ['the order of the effects', (t) => t.effects.reverse()],
    ['an effect that is off', (t) => (t.effects[1]!.on = false)],
  ])('no when they differ in %s', (_what, change) => {
    const song = band();
    for (const name of GUITARS) {
      named(song, name).effects = [makeEffect('delay', { mix: 30 }), makeEffect('eq')];
    }
    expect(answer(song)).toBe('clips');
    change(named(song, 'GUITAR 2'));
    expect(answer(song)).toBe('recording');
  });

  it('what nobody hears makes no difference', () => {
    const song = band();
    const [first, second] = GUITARS.map((name) => named(song, name));
    // Off, a send that is off either way, and a setting that is the same without being written.
    first!.effects = [{ ...makeEffect('compressor'), on: false }, makeEffect('delay')];
    second!.effects = [{ ...makeEffect('delay'), params: {} }];
    second!.reverbSend = -90;
    first!.color = 'pink';
    session(song, 'GUITAR').armed = true;
    expect(answer(song)).toBe('clips');
  });

  it.each<[EffectType, string]>([
    ['gate', 'recording'],
    ['compressor', 'recording'],
    ['limiter', 'recording'],
    ['eq', 'clips'],
    ['delay', 'clips'],
    ['reverb', 'clips'],
  ])('with the same %s on both: %s', (type, how) => {
    const song = band();
    for (const name of GUITARS) named(song, name).effects = [makeEffect(type)];
    expect(answer(song)).toBe(how);
  });

  it('no with one clip over another; to touch is not to be over', () => {
    const song = band();
    const second = named(song, 'GUITAR 2').clips[0]!;
    second.start = 7.99;
    expect(answer(song)).toBe('recording');
    // A rounding error apart.
    second.start = 8 - 1e-7;
    expect(answer(song)).toBe('clips');
  });

  it('no for a guitar and drums, yes for two drum tracks', () => {
    const song = band();
    named(song, 'DRUMS').clips = [drumClip(20, 4, [[0, 'kick']])];
    expect(answer(song, ['GUITAR', 'DRUMS'])).toBe('recording');
    addTrack(song, { kind: 'drums', name: 'DRUMS 2' });
    named(song, 'DRUMS 2').clips = [drumClip(24, 4, [[0, 'snare']])];
    expect(answer(song, ['DRUMS', 'DRUMS 2'])).toBe('clips');
    named(song, 'DRUMS 2').clips[0]!.start = 23;
    expect(answer(song, ['DRUMS', 'DRUMS 2'])).toBe('recording');
  });

  it('a track without clips has no say, whatever its sound', () => {
    const song = band();
    Object.assign(named(song, 'BASS'), { volume: -60, reverbSend: -3 });
    named(song, 'GUITAR').effects = [makeEffect('compressor')];
    session(song, 'BASS').mute = true;
    const made = plan(song, ['BASS', 'GUITAR']);
    expect(made).toMatchObject({ how: 'clips', name: 'GUITAR' });
    // They go all the same.
    expect(made.tracks.map((t) => t.name)).toEqual(['GUITAR', 'BASS']);
    expect(made.playing.map((t) => t.name)).toEqual(['GUITAR']);
  });
});

describe('the reverb', () => {
  it('is in the recording when the tracks send different amounts to it', () => {
    const song = band();
    named(song, 'GUITAR').reverbSend = -12;
    expect(plan(song)).toMatchObject({ how: 'recording', reverbInside: true });
    Object.assign(named(song, 'GUITAR 2'), { reverbSend: -12, pan: 1 });
    expect(plan(song)).toMatchObject({ how: 'recording', reverbInside: false });
  });

  it.each<[EffectType, string]>([
    ['compressor', 'COMPRESSOR'],
    ['limiter', 'LIMITER'],
    ['gate', 'NOISE GATE'],
  ])('and never behind a %s that works on all of them together', (type, label) => {
    const song = band();
    song.reverb.effects.push(makeEffect(type));
    named(song, 'GUITAR').reverbSend = -12;
    expect(answer(song)).toBe(
      `These tracks send different amounts to the reverb, and the ${label} on REVERB works on all ` +
        `of them together: give them the same reverb send, or switch the ${label} off`,
    );
    song.reverb.effects.at(-1)!.on = false;
    expect(answer(song)).toBe('recording');
    song.reverb.effects.at(-1)!.on = true;
    Object.assign(named(song, 'GUITAR 2'), { reverbSend: -12, pan: 1 });
    expect(answer(song)).toBe('recording');
  });
});

describe('what is refused', () => {
  it('one track, a track that is not there, and tracks without clips', () => {
    const song = band();
    expect(answer(song, ['GUITAR'])).toBe('Choose at least two tracks to make one of them');
    expect(answer(song, ['GUITAR', 'GUITAR'])).toBe(
      'Choose at least two tracks to make one of them',
    );
    expect(() => planOneTrack(song, ['nope', named(song, 'GUITAR').id])).toThrow('No track nope');
    expect(answer(song, ['VOCALS', 'BASS'])).toBe(
      'There are no clips on these tracks: nothing to make one track of',
    );
  });

  it('a muted track, by its own M or by that of its group', () => {
    const song = band();
    session(song, 'GUITAR 2').mute = true;
    expect(answer(song)).toBe('GUITAR 2 is muted: switch its M off, or leave it out');
    session(song, 'GUITAR 2').mute = false;
    const group = createGroup(song, ids(song, ['GUITAR 2', 'BASS']), 'LOW');
    song.session.groups[group]!.mute = true;
    expect(answer(song)).toBe('LOW is muted: switch its M off, or leave its tracks out');
  });

  it('some on solo and some not: nobody could say what the one track is', () => {
    const song = band();
    session(song, 'GUITAR').solo = true;
    expect(answer(song)).toBe(
      'Some of these tracks are on solo and some are not: switch S on for all of them, or for none',
    );
    session(song, 'GUITAR 2').solo = true;
    expect(answer(song)).toBe('clips');
    // The solo of another track is not theirs.
    session(song, 'GUITAR').solo = false;
    session(song, 'GUITAR 2').solo = false;
    session(song, 'BASS').solo = true;
    expect(answer(song)).toBe('clips');
  });

  it('an empty one on solo: with it gone all the rest would be heard', () => {
    const song = band();
    named(song, 'GUITAR 2').clips = [];
    session(song, 'GUITAR 2').solo = true;
    expect(answer(song)).toMatch(/^Some of these tracks are on solo and some are not/);
    // The other way round the one track is on solo, as the one with the clips was.
    session(song, 'GUITAR').solo = true;
    session(song, 'GUITAR 2').solo = false;
    expect(answer(song)).toBe('clips');
  });

  it('a fader that is all the way down, unless the clips stay behind it', () => {
    const song = band();
    named(song, 'GUITAR 2').volume = -60;
    expect(answer(song)).toBe(
      'The fader of GUITAR 2 is all the way down, so nothing of it would be on the one track: ' +
        'move it up, or leave the track out',
    );
    named(song, 'GUITAR').volume = -60;
    expect(answer(song)).toBe('clips');
  });
});

describe('the stretches that a recording has clips for', () => {
  const stretches = (song: Song) => plan(song).stretches.map(({ from, to }) => [from, to]);

  it('a pause under a bar stays inside, a longer one is none of it', () => {
    const song = band();
    const [first, second] = GUITARS.map((name) => named(song, name));
    first!.clips = [audioClip(2, 6), audioClip(40, 4)];
    second!.clips = [audioClip(5, 1), audioClip(11.9, 3), audioClip(18.9, 1)];
    expect(stretches(song)).toEqual([
      [2, 14.9],
      [18.9, 19.9],
      [40, 44],
    ]);
  });

  it('a bar is as long as the song says', () => {
    const song = band();
    named(song, 'GUITAR 2').clips = [audioClip(11, 4)];
    expect(stretches(song)).toEqual([[0, 15]]);
    song.timeSig = [3, 4];
    expect(stretches(song)).toEqual([
      [0, 8],
      [11, 15],
    ]);
  });
});

describe('the text of the sound', () => {
  it('is another one with every change that is heard, and the same with any other', () => {
    const song = band();
    named(song, 'GUITAR').reverbSend = -12;
    const { sound } = plan(song);
    const changed = (change: (s: Song) => void) => {
      const copy = structuredClone(song);
      change(copy);
      return plan(copy).sound !== sound;
    };
    expect(changed((s) => (s.tempo = 121))).toBe(true);
    expect(changed((s) => (s.sampleRate = 44100))).toBe(true);
    expect(changed((s) => (named(s, 'GUITAR').volume = -1))).toBe(true);
    expect(changed((s) => (named(s, 'GUITAR').clips[0]!.start = 1))).toBe(true);
    expect(changed((s) => ((named(s, 'GUITAR 2').clips[0] as AudioClip).activeTake = 0))).toBe(
      true,
    );
    // The reverb is in this recording.
    expect(changed((s) => (s.reverb.volume = -1))).toBe(true);
    expect(changed((s) => (s.reverb.effects[0]!.params.size = 1))).toBe(true);

    expect(changed((s) => (s.master.volume = -1))).toBe(false);
    expect(changed((s) => (named(s, 'BASS').volume = -1))).toBe(false);
    expect(changed((s) => (named(s, 'GUITAR').color = 'pink'))).toBe(false);
    for (const name of GUITARS) named(song, name).reverbSend = -12;
    named(song, 'GUITAR').pan = 1;
    const dry = plan(song);
    song.reverb.volume = -1;
    expect(plan(song).sound).toBe(dry.sound);
  });
});

describe('the one track', () => {
  const recorded: Recorded = {
    file: 'audio/guitars-joined.wav',
    start: 0.25,
    stretches: [
      { from: 1, to: 9.5 },
      { from: 20, to: 24 },
    ],
  };

  it('is the first one with the clips of all, takes and all', () => {
    const song = band();
    const [first, second] = GUITARS.map((name) => named(song, name));
    first!.pan = second!.pan = -0.3;
    first!.clips.push(audioClip(20, 4));
    const clips = [first!.clips[0], second!.clips[0], first!.clips[1]];
    const before = structuredClone(first!);
    session(song, 'GUITAR').armed = true;
    const track = make(song);
    expect(track).toEqual({ ...before, clips });
    expect(list(song)).toEqual(['GUITAR', 'VOCALS', 'DRUMS', 'BASS']);
    expect(session(song, 'GUITAR')).toMatchObject({ armed: true, input: 'in1', solo: false });
    expect(Object.keys(song.session.tracks)).toHaveLength(4);
  });

  it('or a new one that plays the recording: every stretch a clip, all of one file', () => {
    const song = band();
    Object.assign(named(song, 'GUITAR'), { volume: -3, pan: 1, reverbSend: -12, color: 'pink' });
    named(song, 'GUITAR 2').reverbSend = -12;
    const was = ids(song, GUITARS);
    const track = make(song, GUITARS, { recorded });
    expect(was).not.toContain(track.id);
    expect(track).toMatchObject({
      ...{ name: 'GUITAR', kind: 'audio', color: 'pink' },
      ...{ volume: 0, pan: 0, reverbSend: -12, effects: [] },
    });
    // 120 beats a minute: beat 1 is at 0.5 s, and the file begins at 0.25 s.
    expect(track.clips).toEqual(
      [
        { start: 1, length: 8.5, offset: 0.25 },
        { start: 20, length: 4, offset: 9.75 },
      ].map(({ start, length, offset }) => ({
        ...{ id: expect.any(String) as string, kind: 'audio', name: 'GUITAR' },
        ...{ start, length, gain: 0, fadeIn: 0, fadeOut: 0, activeTake: 0 },
        takes: [{ id: expect.any(String) as string, file: recorded.file, offset }],
      })),
    );
    expect(new Set(track.clips.map((clip) => clip.id)).size).toBe(2);
    expect(list(song)).toEqual(['GUITAR', 'VOCALS', 'DRUMS', 'BASS']);
  });

  it('sends nothing to the reverb when that is in the recording', () => {
    const song = band();
    named(song, 'GUITAR').reverbSend = -12;
    expect(make(song, GUITARS, { recorded }).reverbSend).toBe(-60);
  });

  it('stands where the first one that plays stood', () => {
    const song = band();
    named(song, 'BASS').clips = [audioClip(16, 4)];
    make(song, ['GUITAR', 'VOCALS', 'GUITAR 2']);
    expect(list(song)).toEqual(['GUITAR', 'DRUMS', 'BASS']);
    const other = band();
    // VOCALS is empty: its place is not the one of the sound.
    make(other, ['VOCALS', 'GUITAR 2']);
    expect(list(other)).toEqual(['GUITAR', 'DRUMS', 'GUITAR 2', 'BASS']);
  });

  it('has the name that is given to it, on the track and on its clips', () => {
    const song = band();
    const track = make(song, GUITARS, { name: 'RIFF', recorded });
    expect([track.name, ...track.clips.map((c) => c.name)]).toEqual(['RIFF', 'RIFF', 'RIFF']);
    expect(make(band(), GUITARS, { name: 'RIFF' }).name).toBe('RIFF');
  });

  it('of a whole group has its name and its colour, and the group is gone', () => {
    for (const more of [{}, { recorded }]) {
      const song = band();
      const id = createGroup(song, ids(song, [...GUITARS, 'BASS']), 'GUITARS');
      song.groups[0]!.color = 'blue';
      const track = make(song, [...GUITARS, 'BASS'], more);
      expect(track).toMatchObject({ name: 'GUITARS', color: 'blue' });
      expect('groupId' in track).toBe(false);
      expect(list(song)).toEqual(['GUITARS', 'VOCALS', 'DRUMS']);
      expect(song.groups).toEqual([]);
      expect(song.session.groups[id]).toBeUndefined();
    }
  });

  it('of a part of a group stays in it', () => {
    for (const more of [{}, { recorded }]) {
      const song = band();
      createGroup(song, ids(song, [...GUITARS, 'BASS']), 'GUITARS');
      expect(make(song, GUITARS, more).name).toBe('GUITAR');
      expect(list(song)).toEqual(['GUITARS/GUITAR', 'GUITARS/BASS', 'VOCALS', 'DRUMS']);
    }
  });

  it('of two groups goes to the group of the first', () => {
    const song = band();
    named(song, 'BASS').clips = [audioClip(16, 4)];
    createGroup(song, ids(song, ['VOCALS', 'GUITAR']), 'A');
    createGroup(song, ids(song, ['GUITAR 2', 'BASS']), 'B');
    make(song, ['GUITAR', 'GUITAR 2', 'BASS']);
    expect(list(song)).toEqual(['A/GUITAR', 'A/VOCALS', 'DRUMS']);
    expect(song.groups.map((g) => g.name)).toEqual(['A']);
  });

  it('is on solo when they were, once', () => {
    for (const more of [{}, { recorded }]) {
      const own = band();
      for (const name of GUITARS) session(own, name).solo = true;
      make(own, GUITARS, more);
      expect(session(own, 'GUITAR').solo).toBe(true);

      // By the S of their group: with the group gone it is on the track.
      const whole = band();
      const all = createGroup(whole, ids(whole, GUITARS), 'GUITARS');
      whole.session.groups[all]!.solo = true;
      make(whole, GUITARS, more);
      expect(session(whole, 'GUITARS').solo).toBe(true);

      // The group stays: S on it goes on counting, and off again it must be off.
      const part = band();
      const some = createGroup(part, ids(part, [...GUITARS, 'BASS']), 'GUITARS');
      part.session.groups[some]!.solo = true;
      make(part, GUITARS, more);
      expect(session(part, 'GUITAR').solo).toBe(false);
      expect(part.session.groups[some]!.solo).toBe(true);
    }
  });

  it('two tracks of one name: the one that is left keeps it, the new one gets a number', () => {
    const song = band();
    named(song, 'BASS').name = 'GUITARS';
    createGroup(song, ids(song, GUITARS), 'GUITARS');
    expect(make(song).name).toBe('GUITARS 2');
  });
});
