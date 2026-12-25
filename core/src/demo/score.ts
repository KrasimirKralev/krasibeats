// The demo song as a score: sixteen bars in E minor, a verse and a chorus of eight, written for
// this program. Every part is a row per bar, so that it can be read and changed here. Beats are
// quarter notes from the song start.
import type { BassNote } from '../audio/parts-types.ts';
import type { DrumId } from '../model/types.ts';

export const TEMPO = 110;
export const VERSE = 0;
export const CHORUS = 32;
export const END = 64;

/** Beats of an eighth note, and how many are in a bar. */
const EIGHTH = 0.5;
const IN_BAR = 8;

/** Root, fifth and octave: one string each. */
const POWER = { E: [40, 47, 52], G: [43, 50, 55], C: [48, 55, 60], D: [50, 57, 62] };

/** Eighths: X strikes and rings until the next letter, m is muted with the palm. */
const RIFF: [chord: keyof typeof POWER, eighths: string][] = [
  ['E', 'XmmXmmXm'],
  ['E', 'XmmXmmXm'],
  ['C', 'XmmXmmXm'],
  ['D', 'XmmXmmXm'],
  ['E', 'XmmXmmXm'],
  ['E', 'XmmXmmXm'],
  ['C', 'XmmXmmXm'],
  ['D', 'XmmX----'],
  ['C', 'X-XX-XX-'],
  ['G', 'X-XX-XX-'],
  ['D', 'X-XX-XX-'],
  ['E', 'X-XX-XX-'],
  ['C', 'X-XX-XX-'],
  ['G', 'X-XX-XX-'],
  ['D', 'X-XX-XX-'],
  ['E', 'X-------'],
];

/** Four strings of each chord, and which of them each eighth picks. */
const PICKED = { E: [52, 59, 64, 67], C: [48, 55, 64, 67], D: [50, 57, 62, 66] };
const PICKING: [chord: keyof typeof PICKED, eighths: string][] = [
  ['E', '01232123'],
  ['E', '01232123'],
  ['C', '01232123'],
  ['D', '01232123'],
  ['E', '01232123'],
  ['E', '01232123'],
  ['C', '01232123'],
  ['D', '0123----'],
];

/** The tune over the chorus: note and beats, a bar per row. */
const TUNE: [midi: number, beats: number][] = [
  ...bar([76, 1.5], [74, 0.5], [72, 1], [67, 1]),
  ...bar([71, 1.5], [69, 0.5], [71, 1], [74, 1]),
  ...bar([69, 1.5], [71, 0.5], [69, 1], [66, 1]),
  ...bar([67, 1.5], [69, 0.5], [71, 2]),
  ...bar([76, 1.5], [74, 0.5], [76, 1], [79, 1]),
  ...bar([74, 1.5], [72, 0.5], [71, 1], [74, 1]),
  ...bar([78, 1.5], [76, 0.5], [74, 1], [78, 1]),
  ...bar([76, 4]),
];

const [E, G, A, B, C, Cs, D] = [28, 31, 33, 35, 36, 37, 38];
/** The bass in eighths; 0 lets the note before it ring. */
const BASS: number[][] = [
  [E, E, E, E, E, E, E, E],
  [E, E, E, E, E, E, G, A],
  [C, C, C, C, C, C, C, Cs],
  [D, D, D, D, D, D, A, B],
  [E, E, E, E, E, E, E, E],
  [E, E, E, E, E, E, G, A],
  [C, C, C, C, C, C, C, Cs],
  [D, D, D, D, 0, 0, 0, 0],
  [C, C, C, C, C, C, B, A],
  [G, G, G, G, G, G, A, C],
  [D, D, D, D, D, D, A, G],
  [E, E, E, E, E, E, A, B],
  [C, C, C, C, C, C, B, A],
  [G, G, G, G, G, G, A, C],
  [D, D, D, D, D, D, A, G],
  [E, 0, 0, 0, 0, 0, 0, 0],
];

type Beat = Partial<Record<DrumId, string>>;
/** Sixteenths: X is an accent, x a hit, o a soft one. */
const BEAT: Beat = {
  hatClosed: 'X-x-X-x-X-x-X-x-',
  snare: '----X-------X---',
  kick: 'X-----X---X-----',
};
const TURN: Beat = {
  ...BEAT,
  hatClosed: 'X-x-X-x-X-x-X---',
  hatOpen: '--------------X-',
  snare: '----X-------X--o',
};
const FILL: Beat = {
  hatClosed: 'X-x-X-x---------',
  snare: '----X---xoxX----',
  tomHigh: '------------Xx--',
  tomFloor: '--------------XX',
  kick: 'X-----X---------',
};
const LOUD: Beat = {
  ride: 'X-x-X-x-X-x-X-x-',
  snare: '----X-------X---',
  kick: 'X-----X-X-----x-',
};
const LOUD_TURN: Beat = { ...LOUD, snare: '----X-------X-xX', kick: 'X-----X-X-------' };
const withCrash = (beat: Beat): Beat => ({
  crash: 'X---------------',
  ...beat,
  // One hand plays both.
  ...(beat.hatClosed ? { hatClosed: `-${beat.hatClosed.slice(1)}` } : {}),
  ...(beat.ride ? { ride: `-${beat.ride.slice(1)}` } : {}),
});
const LAST: Beat = { crash: 'X---------------', kick: 'X---------------' };
const DRUMS: Beat[] = [
  ...[withCrash(BEAT), BEAT, BEAT, TURN, BEAT, BEAT, BEAT, FILL],
  ...[withCrash(LOUD), LOUD, LOUD, LOUD_TURN, withCrash(LOUD), LOUD, LOUD, LAST],
];
const VELOCITY: Record<string, number> = { X: 112, x: 84, o: 58 };

function bar(...notes: [number, number][]): [number, number][] {
  return notes;
}

/** What each eighth of a part strikes, and until when it rings: the next strike. */
function strikes(rows: [string, string][]) {
  const all = rows.flatMap(([chord, eighths]) => [...eighths].map((letter) => ({ chord, letter })));
  return all.flatMap(({ chord, letter }, i) => {
    if (letter === '-') return [];
    const next = all.findIndex((other, k) => k > i && other.letter !== '-');
    const eighths = (next < 0 ? all.length : next) - i;
    return [{ chord, letter, beat: i * EIGHTH, length: eighths * EIGHTH, onBeat: i % 2 === 0 }];
  });
}

/** The strings of the riff: those that ring, and those under the palm. */
export function riff(): { ringing: BassNote[][]; muted: BassNote[][] } {
  const played = strikes(RIFF);
  const string = (letter: string, n: number, longest: number) =>
    played
      .filter((s) => s.letter === letter)
      .map((s) => ({
        beat: s.beat,
        length: Math.min(s.length, longest),
        midi: POWER[s.chord as keyof typeof POWER][n]!,
        velocity: letter === 'X' ? 115 : s.onBeat ? 95 : 82,
      }));
  return {
    ringing: [0, 1, 2].map((n) => string('X', n, Infinity)),
    muted: [0, 1].map((n) => string('m', n, 0.3)),
  };
}

/** The picked chords of the verse, a list per string: each rings until it is picked again. */
export function picking(): BassNote[][] {
  return [0, 1, 2, 3].map((string) =>
    PICKING.flatMap(([chord, eighths], barIndex) => {
      const at = [...eighths].flatMap((letter, i) => (letter === String(string) ? [i] : []));
      return at.map((i, k) => ({
        beat: VERSE + (barIndex * IN_BAR + i) * EIGHTH,
        length: ((at[k + 1] ?? IN_BAR) - i) * EIGHTH,
        midi: PICKED[chord][string]!,
        velocity: i === 0 ? 112 : 92,
      }));
    }),
  );
}

export function tune(): BassNote[] {
  let beat = CHORUS;
  return TUNE.map(([midi, beats]) => {
    const note = { beat, length: beats, midi, velocity: beats > 1 ? 115 : 100 };
    beat += beats;
    return note;
  });
}

export function bass(): BassNote[] {
  const eighths = BASS.flat();
  return eighths.flatMap((midi, i) => {
    if (midi === 0) return [];
    let held = 1;
    while (eighths[i + held] === 0) held += 1;
    // A breath before the next note, as a hand leaves the string.
    const length = held * EIGHTH - 0.06;
    return [{ beat: i * EIGHTH, length, midi, velocity: i % 2 === 0 ? 108 : 92 }];
  });
}

export function drums(): { beat: number; drum: DrumId; velocity: number }[] {
  return DRUMS.flatMap((row, barIndex) =>
    Object.entries(row).flatMap(([drum, sixteenths]) =>
      [...sixteenths].flatMap((letter, i) =>
        letter === '-'
          ? []
          : [
              {
                beat: barIndex * 4 + i / 4,
                drum: drum as DrumId,
                velocity: VELOCITY[letter]!,
              },
            ],
      ),
    ),
  );
}
