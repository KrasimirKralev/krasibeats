// Key: tonic and scale from what was played. Pass marks: the tonic and the scale name exactly; a
// riff that does not hold the notes telling scales apart must come back "unclear", because a wrong
// scale misleads the bass writer more than no scale. The distorted phrygian case is a trap of its
// own: the tonic's 5th harmonic is its major third and must not turn phrygian into phrygian
// dominant.
import { describe, expect, it } from 'vitest';
import { synthGuitar } from './listen-synth.ts';
import type { SynthNote } from './listen-synth.ts';
import { hear } from './listen-testkit.ts';

/** Up the scale and back, the tonic held longer at both ends (as a melody leans on its tonic). */
function melody(tonic: number, steps: number[]): SynthNote[] {
  const up = [...steps, 12].map((s) => tonic + s);
  const line = [tonic, ...up, ...up.slice(0, -1).reverse(), tonic];
  const notes: SynthNote[] = [];
  let beat = 0;
  line.forEach((midi, i) => {
    const len = i === 0 || i === line.length - 1 ? 2 : 1;
    notes.push({ beat, length: len - 0.1, midi });
    beat += len;
  });
  return notes;
}

async function keyOf(notes: SynthNote[], drive = 3) {
  const tempo = 110;
  const sound = synthGuitar({ tempo, notes, drive, cab: true, noiseDb: -70 });
  return (await hear(tempo, [{ sound, start: 0 }])).data.key;
}

describe('key', () => {
  it('C minor', async () => {
    const key = await keyOf(melody(48, [0, 2, 3, 5, 7, 8, 10]));
    expect([key.tonic, key.scale]).toEqual([0, 'minor']);
    expect(key.confidence).toBeGreaterThan(0.5);
  });

  it('G major', async () => {
    const key = await keyOf(melody(43, [0, 2, 4, 5, 7, 9, 11]));
    expect([key.tonic, key.scale]).toEqual([7, 'major']);
  });

  it('E phrygian dominant (hijaz)', async () => {
    const key = await keyOf(melody(40, [0, 1, 4, 5, 7, 8, 10]));
    expect([key.tonic, key.scale]).toEqual([4, 'phrygian dominant']);
  });

  it('A harmonic minor', async () => {
    const key = await keyOf(melody(45, [0, 2, 3, 5, 7, 8, 11]));
    expect([key.tonic, key.scale]).toEqual([9, 'harmonic minor']);
  });

  it('distorted C phrygian is not heard as phrygian dominant', async () => {
    const key = await keyOf(melody(36, [0, 1, 3, 5, 7, 8, 10]), 10);
    expect([key.tonic, key.scale]).toEqual([0, 'phrygian']);
    // E (the 5th harmonic of C) was never played.
    expect(key.pitchClasses).not.toContain(4);
  });

  it('a bass that sits on two notes about equally is unclear, not a mode of one of them', async () => {
    // A real riff at 105 BPM, made: D# and F held equally, C shorter, F# and A# passing. Read from
    // D# it is D# dorian, from F it is F phrygian: which note is home cannot be told from the notes.
    const cycle: [number, number][] = [
      [39, 2],
      [41, 2],
      [36, 1],
      [39, 1],
      [41, 1],
      [42, 0.5],
      [46, 0.5],
    ];
    const notes: SynthNote[] = [];
    let beat = 0;
    for (let rep = 0; rep < 4; rep++) {
      for (const [midi, len] of cycle) {
        notes.push({ beat, length: len - 0.1, midi });
        beat += len;
      }
    }
    const key = await keyOf(notes, 6);
    expect(key.pitchClasses).toEqual(expect.arrayContaining([3, 5, 0, 6, 10]));
    expect(key.scale).toBe('unclear');
    expect(key.confidence).toBeLessThanOrEqual(0.3);
  });

  it('a softly played tonic that the bass holds longest stays home', async () => {
    // C minor where the bass holds C longest but plays it softly and G hard (G is heard about 0.73
    // of C's time): the louder G does not take home or make it unclear.
    const line: [number, number][] = [];
    for (const passing of [38, 39, 41, 44, 46]) line.push([36, 2.5], [passing, 1.5], [43, 1.5]);
    line.push([36, 2.5], [43, 1.5]);
    const notes: SynthNote[] = [];
    let beat = 0;
    for (const [midi, len] of line) {
      notes.push({ beat, length: len - 0.1, midi, velocity: midi === 36 ? 0.5 : 1 });
      beat += len;
    }
    const key = await keyOf(notes, 1);
    expect([key.tonic, key.scale]).toEqual([0, 'minor']);
  });

  it('a power-chord riff without thirds is unclear, not a guessed scale', async () => {
    // C5 held for half of every two bars (so C is the centre), then F5, G5, A#5.
    const cycle = [
      [36, 43],
      [36, 43],
      [36, 43],
      [36, 43],
      [41, 48],
      [41, 48],
      [43, 50],
      [46, 53],
    ];
    const notes: SynthNote[] = [];
    for (let b = 0; b < 32; b++) notes.push({ beat: b, length: 0.9, midi: cycle[b % 8]! });
    const key = await keyOf(notes, 10);
    expect(key.scale).toBe('unclear');
    expect(key.confidence).toBeLessThanOrEqual(0.3);
    expect(key.tonic).toBe(0);
  });
});
