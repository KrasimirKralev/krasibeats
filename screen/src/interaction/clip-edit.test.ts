import { describe, expect, it } from 'vitest';
import type { AudioClip, DrumClip, Track } from '../../../core/src/model/types.ts';
import {
  clipRows,
  draggedFade,
  fadeLevel,
  formatSeconds,
  maxFade,
  normalizeText,
  parseTyped,
} from './clip-edit.ts';
import type { ClipRef } from './selection.ts';

const audio = (id: string, over: Partial<AudioClip> = {}): AudioClip => ({
  id,
  kind: 'audio',
  name: `${id} name`,
  start: 0,
  length: 8,
  gain: 0,
  fadeIn: 0,
  fadeOut: 0,
  takes: [{ id: 'k', file: 'audio/a.wav', offset: 0 }],
  activeTake: 0,
  ...over,
});
const drums = (id: string): DrumClip => ({
  id,
  kind: 'drums',
  name: id,
  start: 0,
  length: 8,
  notes: [],
});
const ref = (clip: AudioClip | DrumClip): ClipRef => ({
  clip,
  track: { id: 't', name: 'T' } as Track,
  trackIndex: 0,
});

describe('the clip rows of the right-click menu', () => {
  it('nothing selected: no rows of a clip', () => {
    expect(clipRows([])).toBeNull();
  });

  it('one audio clip: its name, sound and takes', () => {
    const clip = audio('a');
    expect(clipRows([ref(clip)])).toEqual({
      clip,
      sound: true,
      audioIds: ['a'],
      takes: 0,
      why: null,
    });
    const three = audio('v', {
      takes: [1, 2, 3].map((n) => ({ id: `${n}`, file: `audio/${n}.wav`, offset: 0 })),
    });
    expect(clipRows([ref(three)])?.takes).toBe(3);
  });

  it('a drum clip has a name and nothing else of these: no gain, no fades, no takes', () => {
    const clip = drums('d');
    expect(clipRows([ref(clip)])).toEqual({
      clip,
      sound: false,
      audioIds: [],
      takes: 0,
      why: null,
    });
  });

  it('several clips: only NORMALIZE acts on them all, the rest says why it is off', () => {
    const rows = clipRows([ref(audio('a')), ref(drums('d')), ref(audio('b'))]);
    expect(rows).toMatchObject({ clip: null, sound: true, audioIds: ['a', 'b'], takes: 0 });
    expect(rows?.why).toBe('Name, gain and fades: one clip at a time');
    // Drum clips alone have no gain and fades to speak of.
    expect(clipRows([ref(drums('d')), ref(drums('e'))])).toMatchObject({
      clip: null,
      sound: false,
      why: 'One clip at a time',
    });
  });
});

describe('fades', () => {
  it('a fade reaches at most the other one, never past the clip', () => {
    // 8 beats at 120 BPM are 4 s.
    expect(maxFade(audio('a'), 'in', 120)).toBe(4);
    expect(maxFade(audio('a', { fadeOut: 1.5 }), 'in', 120)).toBe(2.5);
    expect(maxFade(audio('a', { fadeIn: 1 }), 'out', 120)).toBe(3);
    expect(maxFade(audio('a', { fadeIn: 5 }), 'out', 120)).toBe(0);
  });

  it('a handle follows the hand: right makes a fade-in longer, left a fade-out', () => {
    const at = { from: 1, pxPerSecond: 40, max: 4 };
    expect(draggedFade({ ...at, edge: 'in', dx: 20 })).toBe(1.5);
    expect(draggedFade({ ...at, edge: 'in', dx: -20 })).toBe(0.5);
    expect(draggedFade({ ...at, edge: 'out', dx: -20 })).toBe(1.5);
    expect(draggedFade({ ...at, edge: 'in', dx: -90 })).toBe(0);
    expect(draggedFade({ ...at, edge: 'in', dx: 900 })).toBe(4);
    // Hundredths of a second: what the field in the menu shows.
    expect(draggedFade({ ...at, edge: 'in', dx: 1.3 })).toBe(1.03);
  });

  it('draws straight lines, as the engine fades', () => {
    const f = { fadeIn: 1, fadeOut: 2 };
    expect(fadeLevel(f, 4, 0)).toBe(0);
    expect(fadeLevel(f, 4, 0.25)).toBe(0.25);
    expect(fadeLevel(f, 4, 1.5)).toBe(1);
    expect(fadeLevel(f, 4, 3)).toBe(0.5);
    expect(fadeLevel(f, 4, 4)).toBe(0);
    // Outside the clip (the canvas draws a pixel past its edge): silence, never a negative level.
    expect(fadeLevel(f, 4, -0.1)).toBe(0);
    expect(fadeLevel(f, 4, 4.1)).toBe(0);
    expect(fadeLevel({ fadeIn: 0, fadeOut: 0 }, 4, 4.1)).toBe(1);
  });
});

describe('typed and shown values', () => {
  it('takes a comma or a point, a sign and a unit', () => {
    expect(parseTyped('-3,5')).toBe(-3.5);
    expect(parseTyped(' +2 dB ')).toBe(2);
    expect(parseTyped('0.25 s')).toBe(0.25);
    expect(parseTyped('−6')).toBe(-6);
    expect(parseTyped('.5')).toBe(0.5);
  });

  it('is nothing when no number was typed', () => {
    for (const text of ['', '  ', '-', 'abc', '1.2.3', '1 2']) expect(parseTyped(text)).toBeNull();
  });

  it('shows seconds as short as they are', () => {
    expect([0, 0.5, 1.25, 12, 0.004].map(formatSeconds)).toEqual(['0', '0.5', '1.25', '12', '0']);
  });
});

describe('what NORMALIZE says', () => {
  const names = (id: string) => ({ a: 'LEAD TAKE 1', b: 'VOCALS' })[id] ?? id;

  it('one clip: its new gain, with the way back', () => {
    expect(normalizeText([{ clipId: 'a', db: 4.23 }], 1, names)).toBe(
      'LEAD TAKE 1: gain +4.2 dB · CTRL+Z undoes it',
    );
    expect(normalizeText([{ clipId: 'b', db: -2 }], 1, names)).toBe(
      'VOCALS: gain -2.0 dB · CTRL+Z undoes it',
    );
  });

  it('several: how many, and that silence was left alone', () => {
    const two = [
      { clipId: 'a', db: 1 },
      { clipId: 'b', db: 2 },
    ];
    expect(normalizeText(two, 2, names)).toBe('2 clips normalized · CTRL+Z undoes it');
    expect(normalizeText(two, 3, names)).toBe(
      '2 of 3 clips normalized, the rest is silent · CTRL+Z undoes it',
    );
  });

  it('what kept it from the level is said in the core’s words', () => {
    const quiet = 'HUM is very quiet: +12 dB is the most a clip can take, so its peak is now -9 dB';
    expect(normalizeText([{ clipId: 'a', db: 12 }], 1, names, quiet)).toBe(
      `${quiet} · CTRL+Z undoes it`,
    );
    // Nothing changed: there is nothing to undo.
    const silent = 'There is no sound in it, so nothing was changed';
    expect(normalizeText([], 2, names, silent)).toBe(silent);
  });
});
