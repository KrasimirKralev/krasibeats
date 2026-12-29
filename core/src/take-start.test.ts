// Where a take begins to change its track, on real files. Tempo 120: one beat = 0.5 s.
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../test/helpers.ts';
import { audioClip, guitar, songWith } from '../test/song-builders.ts';
import { writeFloatWav } from './audio/wav.ts';
import { setLogSink } from './log.ts';
import type { LandingTake } from './model/recording.ts';
import type { AudioClip } from './model/types.ts';
import { playedFrom } from './take-start.ts';

const RATE = 8000;
const COUNT_IN = 4.5;

let dir = '';
beforeAll(async () => {
  dir = await makeTempDir('take-start');
  await mkdir(join(dir, 'audio'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** A take of `beats` after a bar of count-in, silent but for the beats [from, to) given. */
async function recording(name: string, beats: number, ...plays: [number, number][]) {
  const samples = new Float32Array(Math.round((COUNT_IN + beats) * 0.5 * RATE));
  for (const [from, to] of plays) {
    const last = Math.min(samples.length, Math.round((COUNT_IN + to) * 0.5 * RATE));
    for (let i = Math.round((COUNT_IN + from) * 0.5 * RATE); i < last; i++) {
      samples[i] = 0.3 * Math.sin((2 * Math.PI * 196 * i) / RATE);
    }
  }
  await writeFloatWav(join(dir, 'audio', name), [samples], RATE);
  return `audio/${name}`;
}

/** The clip such a take became: its beat 0 is where REC was pressed. */
const clipOf = (file: string, start: number, length: number): AudioClip =>
  audioClip(start, length, [{ file, offset: COUNT_IN * 0.5 }]);

/** The beat a take from beat 88 begins at, over these clips. */
function begins(file: string, beats: number, clips: AudioClip[], extra: Partial<LandingTake> = {}) {
  const song = songWith(...clips);
  return playedFrom(dir, song, {
    trackId: guitar(song).id,
    file,
    start: 88 - COUNT_IN,
    seconds: (COUNT_IN + beats) * 0.5,
    from: 88,
    takeNumber: 2,
    ...extra,
  });
}

describe('playedFrom', () => {
  it('four bars of waiting over an older recording that plays there: from the first note', async () => {
    const old = clipOf(await recording('verse.wav', 60, [0, 60]), 88, 60);
    // The first note comes 16.1 beats in: the take begins on the sixteenth before it.
    expect(await begins(await recording('late.wav', 80, [16.1, 80]), 80, [old])).toBe(104);
    // A note right on the line begins there, with its attack.
    expect(await begins(await recording('on.wav', 80, [16, 80]), 80, [old])).toBe(103.75);
  });

  it('played from the start, or as good as: where REC was pressed', async () => {
    const old = clipOf(await recording('verse2.wav', 60, [0, 60]), 88, 60);
    expect(await begins(await recording('now.wav', 20, [0, 20]), 20, [old])).toBeUndefined();
    expect(await begins(await recording('soon.wav', 20, [0.2, 20]), 20, [old])).toBeUndefined();
  });

  it('a rest of half a bar or less at the start belongs to the take', async () => {
    const old = clipOf(await recording('verse3.wav', 60, [0, 60]), 88, 60);
    expect(await begins(await recording('rest.wav', 20, [2.1, 20]), 20, [old])).toBeUndefined();
    expect(await begins(await recording('rest2.wav', 20, [2.6, 20]), 20, [old])).toBe(90.5);
  });

  it('also over a clip of one bar, and when REC was pressed a bar before that clip', async () => {
    const riff = await recording('riff.wav', 4, [0, 4]);
    const rest = await recording('rest3.wav', 4, [1.6, 4]);
    expect(await begins(rest, 4, [clipOf(riff, 88, 4)])).toBeUndefined();
    const early = await recording('rest4.wav', 8, [5.6, 8]);
    expect(await begins(early, 8, [clipOf(riff, 92, 4)])).toBe(92);
  });

  it('a clip that is as good as over in that rest is no try of the same place: it stays', async () => {
    const file = await recording('verse8.wav', 60, [0, 60]);
    const rest = await recording('rest5.wav', 20, [1.6, 20]);
    // The end of the part before, and a pick-up of two beats.
    const end = audioClip(78, 11.6, [{ file, offset: COUNT_IN * 0.5 }]);
    expect(await begins(rest, 20, [end])).toBe(89.5);
    expect(await begins(rest, 20, [clipOf(file, 88, 2)])).toBe(89.5);
  });

  it('nothing there before: the clip begins where REC was pressed, as it always did', async () => {
    const late = await recording('late2.wav', 40, [16.1, 40]);
    expect(await begins(late, 40, [])).toBeUndefined();
    const file = await recording('elsewhere.wav', 60, [0, 60]);
    expect(await begins(late, 40, [clipOf(file, 20, 60), clipOf(file, 130, 20)])).toBeUndefined();
    expect(await begins(late, 40, [clipOf(file, 104, 24)])).toBeUndefined();
  });

  it('an older try that waited as well is one more try of the same place', async () => {
    const old = clipOf(await recording('try.wav', 80, [16.1, 80]), 88, 80);
    expect(await begins(await recording('same.wav', 60, [16.1, 60]), 60, [old])).toBeUndefined();
    // It began a beat earlier or later: no scrap of it is left in front of the new one.
    expect(await begins(await recording('later.wav', 60, [17.1, 60]), 60, [old])).toBeUndefined();
    expect(await begins(await recording('sooner.wav', 60, [15.1, 60]), 60, [old])).toBeUndefined();
    // Nobody played in it at all.
    const silent = clipOf(await recording('silent.wav', 80), 88, 80);
    expect(await begins(await recording('any.wav', 60, [16.1, 60]), 60, [silent])).toBeUndefined();
  });

  it('nor in front of a try that a take cut out before: the new one begins with that clip', async () => {
    const verse = clipOf(await recording('verse4.wav', 60, [0, 60]), 88, 15.75);
    const file = await recording('piece.wav', 60, [15.8, 60]);
    const piece = audioClip(103.75, 44.25, [{ file, offset: (COUNT_IN + 15.75) * 0.5 }]);
    const late = await recording('late3.wav', 70, [16.6, 70]);
    expect(await begins(late, 70, [verse, piece])).toBe(103.75);
  });

  it('an older recording that is over before the first note stays', async () => {
    const old = clipOf(await recording('short.wav', 10, [0, 10]), 88, 10);
    expect(await begins(await recording('late4.wav', 40, [16.1, 40]), 40, [old])).toBe(104);
  });

  it('a take nobody can be heard in lands as before: it may only be very quiet', async () => {
    const old = clipOf(await recording('verse5.wav', 60, [0, 60]), 88, 60);
    expect(await begins(await recording('mute.wav', 20), 20, [old])).toBeUndefined();
  });

  it('the rounds of a loop stay whole', async () => {
    const old = clipOf(await recording('verse6.wav', 60, [0, 60]), 88, 60);
    const late = await recording('rounds.wav', 40, [16.1, 40]);
    const loop = { start: 88, end: 108 };
    expect(await begins(late, 40, [old], { loop })).toBeUndefined();
  });

  it('a file that cannot be read keeps nobody from the take', async () => {
    const lines: string[] = [];
    setLogSink((_level, message) => lines.push(message));
    try {
      const old = clipOf(await recording('verse7.wav', 60, [0, 60]), 88, 60);
      expect(await begins('audio/gone.wav', 40, [old])).toBeUndefined();
      expect(lines.join()).toContain('Take audio/gone.wav begins where REC was pressed');
      // An old file that is gone plays nothing; the one beside it still does.
      const late = await recording('late5.wav', 40, [16.1, 40]);
      const gone = clipOf('audio/gone.wav', 88, 8);
      expect(await begins(late, 40, [gone])).toBeUndefined();
      expect(await begins(late, 40, [gone, { ...old, start: 96 }])).toBe(104);
    } finally {
      setLogSink(null);
    }
  });
});
