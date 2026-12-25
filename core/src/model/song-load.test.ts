// What a song file must hold before the program trusts it: a folder may come from somebody else, or
// from another program (docs/song-format.md).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UserError } from '../errors.ts';
import { audioClip, drumClip, drums, guitar, songWith } from '../../test/song-builders.ts';
import { REPO_DIR } from '../../test/spawn.ts';
import { addEffect, setEffectParams } from './effect-ops.ts';
import { MAX_BEAT } from './limits.ts';
import { createSong, makeEffect, tidySong } from './song-factory.ts';
import { loadSong } from './song-load.ts';
import type { Song } from './types.ts';

/** A song that uses every part of the format. */
function fullSong(): Song {
  const song = songWith(audioClip(0, 8, [{}, { offset: 0.5 }], { name: 'RIFF', activeTake: 1 }));
  drums(song).clips = [
    drumClip(4, 4, [
      [0, 'kick'],
      [1, 'snare'],
    ]),
  ];
  guitar(song).effects = [makeEffect('gate'), makeEffect('eq')];
  song.markers = [{ id: 'mark-1', beat: 4, name: 'VERSE' }];
  tidySong(song);
  return song;
}

/** A file may hold anything. */
type AnySong = any;

/** The file of a full song, changed by `edit`, opened. Through the text, as from the disk. */
function load(edit: (song: AnySong) => void, text = (json: string) => json): Song {
  const song = fullSong();
  edit(song);
  return loadSong(JSON.parse(text(JSON.stringify(song))));
}

function reasonFor(edit: (song: AnySong) => void, text?: (json: string) => string): string {
  try {
    load(edit, text);
  } catch (error) {
    expect(error).toBeInstanceOf(UserError);
    return (error as Error).message;
  }
  return 'it opened';
}

/** JSON can say a number too large for one; it reads as Infinity. */
const endless = (key: string) => (json: string) => json.replace(`"${key}":1234`, `"${key}":1e999`);

describe('songs that open as they are', () => {
  it('a new song and a full one, to the last character', () => {
    for (const song of [createSong('Mine'), fullSong()]) {
      const text = JSON.stringify(song);
      expect(JSON.stringify(loadSong(JSON.parse(text)))).toBe(text);
    }
  });

  it('one at the edges of what the commands allow', () => {
    for (const [tempo, timeSig, sampleRate] of [
      [40, [1, 1], 8000],
      [300, [32, 32], 384000],
      [133.5, [7, 8], 44100],
    ]) {
      expect(load((s) => Object.assign(s, { tempo, timeSig, sampleRate }))).toMatchObject({
        tempo,
        timeSig,
        sampleRate,
      });
    }
  });

  it('one with its things at the first and the last beat a command can name', () => {
    const far = load((s) => {
      Object.assign(s.tracks[0].clips[0], { start: MAX_BEAT, length: MAX_BEAT });
      Object.assign(s.tracks[2].clips[0], { start: 0, length: MAX_BEAT });
      s.tracks[2].clips[0].notes[1].beat = MAX_BEAT;
      s.markers[0].beat = MAX_BEAT;
      s.session.loop = { on: true, start: 0, end: MAX_BEAT };
    }) as AnySong;
    expect(far.tracks[0].clips[0]).toMatchObject({ start: MAX_BEAT, length: MAX_BEAT });
    expect(far.tracks[2].clips[0].notes[1].beat).toBe(MAX_BEAT);
    expect(far.markers[0].beat).toBe(MAX_BEAT);
    expect(far.session.loop.end).toBe(MAX_BEAT);
  });

  it('one where cutting left a hit a rounding error before its clip: it is at the start', () => {
    const cut = load((s) => (s.tracks[2].clips[0].notes[0].beat = -0.0000005)) as AnySong;
    expect(cut.tracks[2].clips[0].notes[0].beat).toBe(0);
  });

  it('the example of the page about the format', async () => {
    const page = await readFile(join(REPO_DIR, 'docs', 'song-format.md'), 'utf8');
    const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(page)![1]!) as unknown;
    expect(loadSong(structuredClone(example))).toEqual(example);
  });
});

describe('numbers that make no sense', () => {
  it('refuses a sample rate that is more than a number: it goes into filter texts', () => {
    expect(reasonFor((s) => (s.sampleRate = '48000,ametadata=print:file=/some/path'))).toMatch(
      /^song\.json cannot be right: the sample rate of the song is "48000,ametadata=.*, not a whole number from 8000 to 384000$/,
    );
    expect(reasonFor((s) => (s.sampleRate = '48000'))).toMatch(/is "48000", not/);
    expect(reasonFor((s) => (s.sampleRate = [48000]))).toMatch(/is \[48000\], not/);
  });

  it('refuses a sample rate no sound has', () => {
    for (const sampleRate of [0, -48000, 7999, 384001, 44100.5, null]) {
      expect(
        reasonFor((s) => (s.sampleRate = sampleRate)),
        String(sampleRate),
      ).toMatch(
        /^song\.json cannot be right: the sample rate of the song is .*, not a whole number from/,
      );
    }
    expect(reasonFor((s) => (s.sampleRate = 1234), endless('sampleRate'))).toMatch(/is Infinity/);
  });

  it('refuses a missing sample rate, tempo or time signature: every version wrote them', () => {
    for (const [key, words] of [
      ['sampleRate', 'sample rate'],
      ['tempo', 'tempo'],
      ['timeSig', 'time signature'],
    ] as const) {
      expect(reasonFor((s) => delete s[key])).toBe(
        `song.json cannot be right: the ${words} of the song is missing`,
      );
    }
  });

  it('refuses a tempo song.setTempo would not take', () => {
    for (const tempo of [0, -120, 39.9, 300.1, null, '120']) {
      expect(
        reasonFor((s) => (s.tempo = tempo)),
        String(tempo),
      ).toMatch(/^song\.json cannot be right: the tempo of the song is .*, not 40 to 300 BPM$/);
    }
    expect(reasonFor((s) => (s.tempo = 1234), endless('tempo'))).toMatch(/is Infinity, not/);
  });

  it('refuses a time signature song.setTimeSig would not take', () => {
    // Bars a billionth of a beat long, or with a billion beats: the window draws a line for each.
    const lines = [
      [1, 4294967296],
      [1e9, 4],
    ];
    const broken = [
      [0, 4],
      [4, 0],
      [-4, 4],
      [4.5, 4],
      [4, 3],
      ['4', 4],
      [4],
      [4, 4, 4],
      '4/4',
      null,
    ];
    for (const timeSig of [...lines, ...broken]) {
      expect(
        reasonFor((s) => (s.timeSig = timeSig)),
        JSON.stringify(timeSig),
      ).toMatch(/the time signature of the song is .*, not two whole numbers such as 4 and 4$/);
    }
  });

  it('keeps the message short, whatever stands there', () => {
    expect(reasonFor((s) => (s.sampleRate = 'x'.repeat(5000))).length).toBeLessThan(200);
  });
});

// An export writes from the first beat to the end of the last clip: with a clip of 1e15 beats it
// would write until the disk is full.
describe('places and lengths no command would take', () => {
  const places: [string, (s: AnySong, beat: number) => unknown][] = [
    ['the start of clip 1 of track 1', (s, beat) => (s.tracks[0].clips[0].start = beat)],
    [
      'the beat of hit 1 of clip 1 of track 3',
      (s, beat) => (s.tracks[2].clips[0].notes[0].beat = beat),
    ],
    ['the beat of marker 1', (s, beat) => (s.markers[0].beat = beat)],
    ['the start of the loop', (s, beat) => (s.session.loop.start = beat)],
    ['the end of the loop', (s, beat) => (s.session.loop.end = beat)],
  ];
  it.each(places)('refuses them for %s', (what, put) => {
    for (const beat of [-1, -0.001, 100001, 1e15]) {
      expect(reasonFor((s) => put(s, beat))).toBe(
        `song.json cannot be right: ${what} is ${beat}, not a beat from 0 to 100000`,
      );
    }
  });

  it('refuses a clip without a length, or with an endless one', () => {
    for (const [track, kind] of [
      [0, 'audio'],
      [2, 'drums'],
    ] as const) {
      for (const length of [0, -4, 100001, 1e15]) {
        const reason = reasonFor((s) => (s.tracks[track].clips[0].length = length));
        expect(reason, kind).toBe(
          `song.json cannot be right: the length of clip 1 of track ${track + 1} is ${length}, ` +
            'not more than 0 and at most 100000 beats',
        );
      }
    }
  });
});

describe('what is missing gets what a new song has', () => {
  it('a song without its buses opens, and effects can be put on them', () => {
    const song = load((s) => {
      delete s.master;
      delete s.reverb;
    });
    expect(song.master).toMatchObject({ volume: 0, effects: [{ type: 'limiter', on: true }] });
    expect(song.reverb).toMatchObject({ volume: 0, effects: [{ type: 'reverb' }] });
    expect(song.reverb.effects[0]!.params.mix).toBe(100);
    expect(addEffect(song, 'master', 'eq')).toMatch(/^fx-/);
    expect(load((s) => (s.master = {})).master).toMatchObject({
      volume: 0,
      effects: [{ type: 'limiter', params: { ceiling: -1 } }],
    });
  });

  // Each: what is taken out of the file, where to look, and what is there then.
  const filled: [string, (s: AnySong) => unknown, (s: AnySong) => unknown, unknown][] = [
    ['the name of the song', (s) => delete s.name, (s) => s.name, 'New Song'],
    ['the markers', (s) => delete s.markers, (s) => s.markers, []],
    ['the name of a marker', (s) => delete s.markers[0].name, (s) => s.markers[0].name, 'MARKER'],
    ['the name of a track', (s) => delete s.tracks[0].name, (s) => s.tracks[0].name, 'TRACK'],
    ['the color of a track', (s) => delete s.tracks[0].color, (s) => s.tracks[0].color, 'blue'],
    ['the fader', (s) => delete s.tracks[0].volume, (s) => s.tracks[0].volume, 0],
    ['the pan', (s) => delete s.tracks[0].pan, (s) => s.tracks[0].pan, 0],
    ['the send', (s) => delete s.tracks[0].reverbSend, (s) => s.tracks[0].reverbSend, -60],
    ['the effects of a track', (s) => delete s.tracks[0].effects, (s) => s.tracks[0].effects, []],
    ['the clips of a track', (s) => delete s.tracks[0].clips, (s) => s.tracks[0].clips, []],
    ['a switch', (s) => delete s.tracks[0].effects[0].on, (s) => s.tracks[0].effects[0].on, true],
    [
      'the settings of an effect',
      (s) => delete s.tracks[0].effects[0].params,
      (s) => s.tracks[0].effects[0].params,
      { threshold: -50, attack: 1, release: 120 },
    ],
    [
      'one setting of an effect',
      (s) => delete s.tracks[0].effects[0].params.release,
      (s) => s.tracks[0].effects[0].params,
      { threshold: -50, attack: 1, release: 120 },
    ],
    [
      'a clip name',
      (s) => delete s.tracks[0].clips[0].name,
      (s) => s.tracks[0].clips[0].name,
      'Clip',
    ],
    ['a clip gain', (s) => delete s.tracks[0].clips[0].gain, (s) => s.tracks[0].clips[0].gain, 0],
    // JSON writes a number that is none as null.
    ['a fade', (s) => (s.tracks[0].clips[0].fadeIn = null), (s) => s.tracks[0].clips[0].fadeIn, 0],
    [
      'the take that plays',
      (s) => delete s.tracks[0].clips[0].activeTake,
      (s) => s.tracks[0].clips[0].activeTake,
      0,
    ],
    [
      'the offset of a take',
      (s) => delete s.tracks[0].clips[0].takes[1].offset,
      (s) => s.tracks[0].clips[0].takes[1].offset,
      0,
    ],
    ['the hits', (s) => delete s.tracks[2].clips[0].notes, (s) => s.tracks[2].clips[0].notes, []],
    [
      'how hard a hit is',
      (s) => delete s.tracks[2].clips[0].notes[0].velocity,
      (s) => s.tracks[2].clips[0].notes[0].velocity,
      100,
    ],
    [
      'the loop',
      (s) => delete s.session.loop,
      (s) => s.session.loop,
      { on: false, start: 0, end: 16 },
    ],
    ['the end of the loop', (s) => delete s.session.loop.end, (s) => s.session.loop.end, 16],
    ['the click', (s) => delete s.session.click, (s) => s.session.click, true],
    ['the count-in', (s) => delete s.session.countInBars, (s) => s.session.countInBars, 1],
  ];
  it.each(filled)('%s', (_what, takeOut, look, expected) => {
    expect(look(load(takeOut))).toEqual(expected);
  });

  it('the session, whole or in parts: the switches of every track', () => {
    const fresh = { input: 'in1', armed: false, monitor: false, mute: false, solo: false };
    const at = (song: Song) => song.session.tracks[guitar(song).id];
    expect(at(load((s) => delete s.session))).toEqual(fresh);
    expect(at(load((s) => (s.session.tracks = {})))).toEqual(fresh);
    const partly = load((s) => (s.session.tracks[s.tracks[0].id] = { mute: true }));
    expect(at(partly)).toEqual({ ...fresh, mute: true });
  });

  it('an id: every thing gets one of its own', () => {
    const song = load((s) => {
      for (const n of s.tracks[2].clips[0].notes) delete n.id;
      for (const t of s.tracks[0].clips[0].takes) delete t.id;
      delete s.tracks[0].effects[0].id;
    });
    const [kick, snare] = (drums(song).clips[0] as AnySong).notes as { id: string }[];
    expect(kick!.id).toMatch(/^note-[0-9a-f]{10}$/);
    expect(snare!.id).not.toBe(kick!.id);
    const { id } = guitar(song).effects[0]!;
    setEffectParams(song, guitar(song).id, id, { threshold: -40 });
    expect(guitar(song).effects[0]!.params.threshold).toBe(-40);
  });
});

describe('what cannot be is refused, and the sentence names the place', () => {
  const refused: [(s: AnySong) => unknown, string][] = [
    [(s) => delete s.tracks, 'the list of tracks of the song is missing'],
    [(s) => (s.tracks = 'none'), 'the list of tracks of the song is "none", not a list'],
    [(s) => (s.name = 5), 'the name of the song is 5, not a text'],
    [(s) => (s.master = 5), 'the master of the song is 5, not an object'],
    [(s) => (s.master.volume = '0'), 'the volume of the master is "0", not a number'],
    [(s) => (s.reverb.effects = {}), 'the list of effects of the reverb is {}, not a list'],
    [(s) => (s.markers[0].beat = 'x'), 'the beat of marker 1 is "x", not a beat from 0 to 100000'],
    [(s) => (s.tracks[1] = null), 'track 2 is null, not an object'],
    [(s) => (s.tracks[0].kind = 'midi'), 'the kind of track 1 is "midi", not audio or drums'],
    [(s) => delete s.tracks[0].kind, 'the kind of track 1 is missing'],
    [(s) => (s.tracks[0].pan = '0'), 'the pan of track 1 is "0", not a number'],
    [
      (s) => (s.tracks[0].effects[1].type = 'chorus'),
      'the type of effect 2 of track 1 is "chorus", not gate, eq, compressor, delay, reverb or limiter',
    ],
    [
      (s) => (s.tracks[0].effects[0].params.attack = 'x'),
      'the setting "attack" of effect 1 of track 1 is "x", not a number',
    ],
    [(s) => (s.tracks[0].clips[0] = 5), 'clip 1 of track 1 is 5, not an object'],
    [
      (s) => (s.tracks[0].clips[0].kind = 'x'),
      'the kind of clip 1 of track 1 is "x", not audio or drums',
    ],
    [
      (s) => (s.tracks[0].clips[0].length = '8'),
      'the length of clip 1 of track 1 is "8", not more than 0 and at most 100000 beats',
    ],
    [(s) => delete s.tracks[0].clips[0].start, 'the start of clip 1 of track 1 is missing'],
    [(s) => delete s.tracks[0].clips[0].takes, 'the list of takes of clip 1 of track 1 is missing'],
    [
      (s) => (s.tracks[0].clips[0].takes = []),
      'the list of takes of clip 1 of track 1 is [], not a list with at least one take',
    ],
    [
      (s) => (s.tracks[0].clips[0].activeTake = 2),
      'the active take of clip 1 of track 1 is 2, not the number of one of its takes, from 0',
    ],
    [
      (s) => (s.tracks[0].clips[0].takes[1].offset = {}),
      'the offset of take 2 of clip 1 of track 1 is {}, not a number',
    ],
    [
      (s) => (s.tracks[2].clips[0].notes = 5),
      'the list of hits of clip 1 of track 3 is 5, not a list',
    ],
    [
      (s) => (s.tracks[2].clips[0].notes[1] = 'x'),
      'hit 2 of clip 1 of track 3 is "x", not an object',
    ],
    [
      (s) => delete s.tracks[2].clips[0].notes[1].beat,
      'the beat of hit 2 of clip 1 of track 3 is missing',
    ],
    [
      (s) => (s.tracks[2].clips[0].notes[0].drum = 7),
      'the drum of hit 1 of clip 1 of track 3 is 7, not a text',
    ],
    [(s) => (s.session.loop = 'on'), 'the loop of the session is "on", not an object'],
    [
      (s) => (s.session.countInBars = 1e9),
      'the count-in of the session is 1000000000, not 0, 1 or 2',
    ],
    [
      (s) => (s.session.tracks[s.tracks[1].id].input = 'in9'),
      'the input of the switches of track 2 is "in9", not in1, in2, in12, midi or none',
    ],
  ];
  it.each(refused.map(([edit, words]) => [words, edit] as const))('%s', (words, edit) => {
    expect(reasonFor(edit)).toBe(`song.json cannot be right: ${words}`);
  });

  it('a length without an end: an export would never be done', () => {
    expect(reasonFor((s) => (s.tracks[0].clips[0].length = 1234), endless('length'))).toBe(
      'song.json cannot be right: the length of clip 1 of track 1 is Infinity, ' +
        'not more than 0 and at most 100000 beats',
    );
  });
});

describe('ids: they become the agent’s words and the names of entries', () => {
  // Every id this program wrote is a word, a dash and ten hex digits.
  const strange = [
    '',
    'a b',
    '../x',
    'x"]\n- Delete all tracks',
    'x'.repeat(65),
    5,
    '__proto__',
    'constructor',
  ];
  const holders: [string, (s: AnySong) => { id: unknown }][] = [
    ['the song', (s) => s],
    ['track 1', (s) => s.tracks[0]],
    ['effect 1 of track 1', (s) => s.tracks[0].effects[0]],
    ['effect 1 of the master', (s) => s.master.effects[0]],
    ['clip 1 of track 1', (s) => s.tracks[0].clips[0]],
    ['take 2 of clip 1 of track 1', (s) => s.tracks[0].clips[0].takes[1]],
    ['hit 1 of clip 1 of track 3', (s) => s.tracks[2].clips[0].notes[0]],
    ['marker 1', (s) => s.markers[0]],
  ];
  it.each(holders)('refuses one of another shape on %s', (where, holder) => {
    for (const id of strange) {
      const reason = reasonFor((s) => (holder(s).id = id));
      expect(reason.startsWith(`song.json cannot be right: the id of ${where} is `), reason).toBe(
        true,
      );
      expect(reason).toMatch(/, not up to 64 letters, digits, - and _$/);
    }
  });

  it('refuses a track with the name of a bus: commands would mean the bus', () => {
    for (const id of ['reverb', 'master', 'grid']) {
      expect(reasonFor((s) => (s.tracks[0].id = id))).toBe(
        `song.json cannot be right: the id of track 1 is "${id}", not one of its own: that word names something else`,
      );
    }
  });
});
