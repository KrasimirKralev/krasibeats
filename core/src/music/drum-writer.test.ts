// The drum writer on hand-made ListenData: beats, accents, pauses and sections.
import { describe, expect, it } from 'vitest';
import { buildListen, jittered, randomListen, RIFF, seeded } from '../../test/listen-builders.ts';
import type { BarSpec } from '../../test/listen-builders.ts';
import type { ListenData } from '../audio/listen-types.ts';
import { DRUM_IDS } from '../model/types.ts';
import { drumsFromListen } from './drum-writer.ts';
import type { DrumHit, DrumPart } from './drum-writer.ts';
import { inSpans, leanAt, timingOf } from './listen-time.ts';

// 120 bpm: 10 ms = 0.02 beats.
const MS10 = 0.02;
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const of = (part: DrumPart, ...drums: string[]) => part.hits.filter((h) => drums.includes(h.drum));
const within = (hits: DrumHit[], start: number, end: number) =>
  hits.filter((h) => h.beat >= start - 1e-9 && h.beat < end - 1e-9);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

/** Bars 1-8 medium riff (E, A, G, E→B), bars 9-10 a two-bar break, 11-14 loud, 15-16 quiet. */
function song(): ListenData {
  const specs: BarSpec[] = [
    ...Array.from({ length: 4 }, () => ({ level: 'medium' as const, root: 40 })),
    { level: 'medium', root: 45 },
    { level: 'medium', root: 45 },
    { level: 'medium', root: 43 },
    { level: 'medium', root: 40, changes: [[2, 47]] },
    { level: 'pause', root: null },
    { level: 'pause', root: null },
    { level: 'loud', root: 40 },
    { level: 'loud', root: 40 },
    { level: 'loud', root: 43 },
    { level: 'loud', root: 45 },
    { level: 'quiet', root: 40 },
    { level: 'quiet', root: 40 },
  ];
  return buildListen(specs, {
    sections: [
      { start: 0, end: 32, level: 'medium' },
      { start: 32, end: 40, level: 'silent' },
      { start: 40, end: 56, level: 'loud' },
      { start: 56, end: 64, level: 'quiet' },
    ],
  });
}

const strong = (data: ListenData) => data.onsets.filter((o) => o.strength >= 0.6);

describe('drum writer: breaks, pauses and sections', () => {
  it('writes nothing inside the two-bar break and comes back in with a crash and a kick', () => {
    const part = drumsFromListen(song());
    expect(part.hits.length).toBeGreaterThan(100);
    expect(within(part.hits, 32, 40)).toEqual([]);
    const back = part.hits.filter((h) => near(h.beat, 40));
    expect(back.map((h) => h.drum)).toEqual(expect.arrayContaining(['crash', 'kick']));
    // The very first hit played gets one too.
    expect(part.hits.filter((h) => near(h.beat, 0)).map((h) => h.drum)).toContain('crash');
  });

  it('stops cleanly into the break: no fill and no cymbal ringing over it in bar 8', () => {
    const part = drumsFromListen(song());
    const bar8 = within(part.hits, 28, 32);
    expect(bar8.filter((h) => h.drum.startsWith('tom'))).toEqual([]);
    expect(bar8.length).toBeGreaterThan(5);
  });

  it('a fill only in the bar before a section change, then a crash on its downbeat', () => {
    const part = drumsFromListen(song());
    const toms = of(part, 'tomHigh', 'tomMid', 'tomFloor');
    expect(toms.length).toBeGreaterThan(0);
    for (const t of toms) expect(t.beat >= 55 - 1e-9 && t.beat < 56).toBe(true);
    expect(part.fills).toEqual([55]);
    expect(of(part, 'crash').map((h) => h.beat)).toEqual([0, 40, 56]);
    const none = drumsFromListen(song(), { fills: false });
    expect(of(none, 'tomHigh', 'tomMid', 'tomFloor')).toEqual([]);
    expect(none.fills).toEqual([]);
    // The fill takes the hats' and the backbeat's place, not the kicks'.
    expect(within(of(part, 'hatClosed', 'ride'), 55, 56)).toEqual([]);
  });

  it('a loud bar with no onsets is a ringing chord: nothing in it, a crash when the playing returns', () => {
    const specs: BarSpec[] = [
      { level: 'loud', root: 40 },
      { level: 'loud', root: 40, onsets: [[0, 1]] },
      { level: 'loud', root: 40, onsets: [] },
      { level: 'loud', root: 43 },
    ];
    const part = drumsFromListen(buildListen(specs));
    expect(within(part.hits, 8, 12)).toEqual([]);
    expect(of(part, 'crash').map((h) => h.beat)).toEqual([0, 12]);
  });
});

describe('drum writer: what plays where', () => {
  it('follow: a kick within 10 ms of each strong onset, and none elsewhere', () => {
    const data = song();
    const part = drumsFromListen(data);
    const kicks = of(part, 'kick');
    const accents = strong(data);
    for (const o of accents) expect(kicks.some((k) => near(k.beat, o.beat, MS10))).toBe(true);
    for (const k of kicks) expect(accents.some((o) => near(k.beat, o.beat, MS10))).toBe(true);
  });

  it('the snare on the backbeat (beats 2 and 4 of every played bar)', () => {
    const part = drumsFromListen(song());
    const snares = of(part, 'snare').filter((h) => h.beat < 55 || h.beat >= 56);
    for (const s of snares) expect([1, 3]).toContain(s.beat % 4);
    for (const bar of [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 14, 15]) {
      expect(snares.filter((s) => s.beat >= bar * 4 && s.beat < bar * 4 + 4)).toHaveLength(2);
    }
  });

  it('quieter and sparser in the quiet section, fuller in the loud one', () => {
    const part = drumsFromListen(song());
    const quiet = within(part.hits, 56, 64);
    const loud = within(part.hits, 40, 52);
    const pulse = (hits: DrumHit[]) => of({ ...part, hits }, 'hatClosed', 'ride', 'hatOpen');
    expect(pulse(quiet).length / 2).toBeLessThan(pulse(loud).length / 3);
    expect(mean(quiet.map((h) => h.velocity))).toBeLessThan(mean(loud.map((h) => h.velocity)));
    expect(of({ ...part, hits: loud }, 'ride').length).toBeGreaterThan(0);
  });

  it('intensity 1..3 scales the whole part', () => {
    const parts = [1, 2, 3].map((intensity) => drumsFromListen(song(), { intensity }));
    const counts = parts.map((p) => p.hits.length);
    const loudness = parts.map((p) => mean(p.hits.map((h) => h.velocity)));
    expect(counts[0]).toBeLessThan(counts[1]!);
    expect(counts[1]).toBeLessThan(counts[2]!);
    expect(loudness[0]).toBeLessThan(loudness[1]!);
    expect(loudness[1]).toBeLessThan(loudness[2]!);
  });

  it('half-time puts the snare on beat 3 only; driving puts a kick on every beat', () => {
    const half = drumsFromListen(song(), { style: 'half-time', fills: false });
    for (const s of of(half, 'snare')) expect(s.beat % 4).toBe(2);
    const drive = drumsFromListen(song(), { style: 'driving', fills: false });
    const kicks = of(drive, 'kick');
    for (let b = 0; b < 64; b++) {
      if (b >= 32 && b < 40) continue;
      expect(kicks.some((k) => near(k.beat, b))).toBe(true);
    }
  });

  it('a span that does not start at the song start keeps its own beats', () => {
    const specs: BarSpec[] = [
      { level: 'medium', root: 40 },
      { level: 'medium', root: 40 },
    ];
    const at0 = drumsFromListen(buildListen(specs));
    const at16 = drumsFromListen(buildListen(specs, { firstBeat: 16 }));
    expect(at16.hits.map((h) => [h.beat - 16, h.drum, h.velocity])).toEqual(
      at0.hits.map((h) => [h.beat, h.drum, h.velocity]),
    );
    expect(at16.hits[0]!.beat).toBe(16);
  });
});

describe('drum writer: each region decides by itself (amendment 1)', () => {
  const riff = (n: number): BarSpec[] =>
    Array.from({ length: n }, () => ({ level: 'medium' as const, root: 40 }));

  it('shifted: the song beats, the accents read on the grid (not moved by the lean)', () => {
    // The player is 40 ms early: at 120 bpm that is 0.08 beats.
    const data = buildListen(riff(4), {
      regions: [{ start: 0, end: 16, grid: { verdict: 'shifted', offsetMs: -40 }, shift: -0.08 }],
    });
    const part = drumsFromListen(data);
    for (const s of of(part, 'snare')) expect([1, 3]).toContain(s.beat % 4);
    for (const h of of(part, 'hatClosed')) expect((h.beat * 2) % 1).toBe(0);
    for (const o of strong(data)) {
      expect(of(part, 'kick').some((k) => near(k.beat, o.beat + 0.08, MS10))).toBe(true);
    }
  });

  it('free with heard beats: the snare and hats on the heard beats, the kick on the accents', () => {
    // The player's own pulse: a beat every 1.1 song beats from 0.3 (about 109 bpm in a 120 song).
    const beats = Array.from({ length: 14 }, (_, i) => 0.3 + i * 1.1);
    const specs: BarSpec[] = riff(4).map((s, bar) => ({
      ...s,
      onsets: beats
        .filter((b) => b >= bar * 4 && b < bar * 4 + 4)
        .map((b): [number, number] => [b - bar * 4, beats.indexOf(b) % 4 === 0 ? 1 : 0.3]),
    }));
    const data = buildListen(specs, {
      regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: 109 }, beats }],
    });
    const part = drumsFromListen(data);
    const snares = of(part, 'snare');
    expect(snares.length).toBeGreaterThan(3);
    // The downbeats are the strong ones (beats 0, 4, 8, 12 of that count): snare on its 2 and 4.
    for (const s of snares) {
      const i = beats.findIndex((b) => near(b, s.beat));
      expect(i % 2).toBe(1);
    }
    // The "and" after the last heard beat is half a heard beat past it.
    const ext = [...beats, beats.at(-1)! + 1.1];
    const hats = of(part, 'hatClosed');
    expect(hats.length).toBeGreaterThan(10);
    for (const h of hats) {
      const onBeat = beats.some((b) => near(b, h.beat));
      const between = ext.some((b, i) => i > 0 && near((ext[i - 1]! + b) / 2, h.beat));
      expect(onBeat || between).toBe(true);
    }
    for (const k of of(part, 'kick')) {
      expect(strong(data).some((o) => near(k.beat, o.beat, MS10))).toBe(true);
    }
  });

  it('free with no pulse: only kicks and crashes on the strong onsets, nothing on a grid', () => {
    const data = buildListen(riff(4), {
      regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: null, fit: 0.05 } }],
    });
    data.beats = [];
    const part = drumsFromListen(data);
    expect(part.hits.length).toBeGreaterThan(0);
    for (const h of part.hits) {
      expect(['kick', 'crash']).toContain(h.drum);
      expect(strong(data).some((o) => near(h.beat, o.beat, MS10))).toBe(true);
    }
    expect(part.regions.map((r) => r.mode)).toEqual(['sparse']);
  });

  it('one span, two regions: the grid in the first, own beats in the second', () => {
    const beats = Array.from({ length: 14 }, (_, i) => 16.25 + i * 1.1);
    const specs: BarSpec[] = [
      ...riff(4),
      ...riff(4).map((s, bar) => ({
        ...s,
        onsets: beats
          .filter((b) => b >= 16 + bar * 4 && b < 20 + bar * 4)
          .map((b): [number, number] => [b - 16 - bar * 4, beats.indexOf(b) % 4 === 0 ? 1 : 0.3]),
      })),
    ];
    const data = buildListen(specs, {
      regions: [
        { start: 0, end: 16, grid: { verdict: 'on-grid' } },
        { start: 16, end: 32, grid: { verdict: 'free', heardTempo: 109 }, beats },
      ],
    });
    const part = drumsFromListen(data);
    expect(part.regions.map((r) => r.mode)).toEqual(['grid', 'own']);
    for (const s of within(of(part, 'snare'), 0, 16)) expect([1, 3]).toContain(s.beat % 4);
    const late = within(of(part, 'snare'), 16, 32);
    expect(late.length).toBeGreaterThan(2);
    for (const s of late) expect(beats.some((b) => near(b, s.beat))).toBe(true);
  });
});

describe('drum writer: timing is never exact (real readings)', () => {
  // Up to 0.12 beats either way: 60 ms at 120 bpm, as real takes measure. Less than half a
  // sixteenth, so the nearest sixteenth is the one meant.
  const sixteenth = (beat: number) => near(beat * 4, Math.round(beat * 4), 1e-9);

  for (const [verdict, shift] of [
    ['on-grid', 0],
    ['shifted', -0.08],
  ] as const) {
    it(`${verdict}: every hit on a sixteenth of the song's grid, accents to the nearest`, () => {
      const exact = buildListen(
        Array.from({ length: 8 }, () => ({ level: 'medium' as const, root: 40, onsets: RIFF })),
        { regions: [{ start: 0, end: 32, grid: { verdict, offsetMs: shift * 500 }, shift }] },
      );
      const data = jittered(exact, seeded(7), 0.12);
      const part = drumsFromListen(data);
      expect(part.hits.filter((h) => !sixteenth(h.beat))).toEqual([]);
      exact.onsets.forEach((o, i) => {
        if (o.strength < 0.6) return;
        const meant = o.beat - shift;
        expect(
          of(part, 'kick').some((k) => near(k.beat, meant)),
          `onset ${data.onsets[i]!.beat}`,
        ).toBe(true);
      });
    });
  }

  it('free with heard beats: hits on sixteenths of the heard beats, not of the song', () => {
    const beats = Array.from({ length: 28 }, (_, i) => 0.3 + i * 1.1);
    const specs: BarSpec[] = Array.from({ length: 8 }, (_, bar) => ({
      level: 'medium',
      root: 40,
      onsets: beats
        .filter((b) => b >= bar * 4 && b < bar * 4 + 4)
        .map((b): [number, number] => [b - bar * 4, beats.indexOf(b) % 4 === 0 ? 1 : 0.3]),
    }));
    const exact = buildListen(specs, {
      regions: [{ start: 0, end: 32, grid: { verdict: 'free', heardTempo: 109 }, beats }],
    });
    const part = drumsFromListen(jittered(exact, seeded(11), 0.12));
    const onHis = (beat: number) =>
      beats.some((b) => near((beat - b) / 0.275, Math.round((beat - b) / 0.275), 1e-6));
    expect(part.hits.filter((h) => !onHis(h.beat))).toEqual([]);
  });
});

describe('drum writer: invariants on 300 random hearings', () => {
  it('never a hit outside the span, in a pause or a bar with no onset; valid hits only', () => {
    const rand = seeded(20261221);
    for (let n = 0; n < 300; n++) {
      const data = randomListen(rand);
      const style = (['follow', 'half-time', 'driving'] as const)[n % 3];
      const part = drumsFromListen(data, { style, intensity: 1 + (n % 3), fills: n % 5 !== 0 });
      const rests = timingOf(data).rests;
      const seen = new Set<string>();
      let last = -Infinity;
      for (const h of part.hits) {
        expect(Number.isFinite(h.beat)).toBe(true);
        expect(h.beat).toBeGreaterThanOrEqual(data.start);
        expect(h.beat).toBeLessThan(data.end);
        expect(inSpans(h.beat, data.pauses)).toBe(false);
        expect(inSpans(h.beat, rests)).toBe(false);
        expect(DRUM_IDS).toContain(h.drum);
        expect(Number.isInteger(h.velocity) && h.velocity >= 1 && h.velocity <= 127).toBe(true);
        expect(h.beat).toBeGreaterThanOrEqual(last);
        last = h.beat;
        const key = `${h.drum}@${h.beat.toFixed(6)}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  });

  it('RIFF accents are what the fixtures call strong', () => {
    expect(RIFF.filter(([, s]) => s >= 0.6).map(([b]) => b)).toEqual([0, 1.5, 3]);
  });
});

describe('drum writer: feel player, the drums sit on the playing', () => {
  const MS = 120 / 60000; // beats per millisecond at 120 bpm
  /** A riff whose lean wanders: bar i is lean(i) ms from the grid (negative = early), 3 ms of jitter. */
  const wandering = (bars: number, lean: (bar: number) => number, verdict = 'on-grid') => {
    const rand = seeded(7);
    const specs: BarSpec[] = Array.from({ length: bars }, (_, bar) => ({
      level: 'medium' as const,
      root: 40,
      onsets: RIFF.map(([b, strength]): [number, number] => [
        b + (lean(bar) + (rand() - 0.5) * 6) * MS,
        strength,
      ]),
    }));
    return buildListen(specs, {
      regions: [
        { start: 0, end: bars * 4, grid: { verdict: verdict as 'on-grid', offsetMs: -30 } },
      ],
    });
  };
  const ramp = (bar: number) => -10 - (40 * bar) / 15; // -10 ms in bar 1, -50 ms in bar 16
  const gapMs = (beat: number, others: number[]) =>
    Math.min(...others.map((o) => Math.abs(o - beat))) / MS;

  it('grid (the default) leaves every kick on the song grid, a whole lean from the attack', () => {
    const data = wandering(16, ramp);
    const part = drumsFromListen(data);
    const accents = strong(data).map((o) => o.beat);
    const gaps = of(part, 'kick')
      .map((k) => gapMs(k.beat, accents))
      .sort((a, b) => a - b);
    expect(gaps[gaps.length >> 1]!).toBeGreaterThan(15);
    expect(drumsFromListen(data, { feel: 'grid' })).toEqual(part);
  });

  for (const verdict of ['on-grid', 'shifted']) {
    it(`player (${verdict}): a kick on each attack, the snare on the leaned backbeat`, () => {
      const data = wandering(16, ramp, verdict);
      const part = drumsFromListen(data, { feel: 'player' });
      const accents = strong(data).map((o) => o.beat);
      for (const a of accents) {
        expect(
          of(part, 'kick').some((k) => near(k.beat, a, 1e-9)),
          `accent at ${a}`,
        ).toBe(true);
      }
      // The backbeat (beats 2 and 4) lands where the player would put it: grid plus the lean there.
      const snares = of(part, 'snare').filter((h) => h.beat < 4 * 16);
      expect(snares.length).toBeGreaterThan(20);
      for (const s of snares) {
        const bar = Math.floor(s.beat / 4);
        const truth = Math.round(s.beat - ramp(bar) * MS);
        expect(Math.abs(s.beat - (truth + ramp(bar) * MS)) / MS, `snare ${s.beat}`).toBeLessThan(
          12,
        );
      }
      for (const h of of(part, 'hatClosed', 'ride')) {
        const bar = Math.floor(h.beat / 4);
        expect(gapMs(h.beat, [Math.round(h.beat * 2) / 2 + ramp(bar) * MS])).toBeLessThan(12);
      }
    });
  }

  it('player: the lean is the one played, so a bar that is late stays late', () => {
    const data = wandering(8, () => 25);
    const part = drumsFromListen(data, { feel: 'player' });
    for (const s of of(part, 'snare'))
      expect(gapMs(s.beat, [Math.round(s.beat) + 25 * MS])).toBeLessThan(8);
  });

  it('player writes where the own beats and bare accents already lead, as grid does', () => {
    const beats = Array.from({ length: 14 }, (_, i) => 0.3 + i * 1.1);
    const specs: BarSpec[] = Array.from({ length: 4 }, (_, bar) => ({
      level: 'medium' as const,
      root: 40,
      onsets: beats
        .filter((b) => b >= bar * 4 && b < bar * 4 + 4)
        .map((b): [number, number] => [b - bar * 4, beats.indexOf(b) % 4 === 0 ? 1 : 0.3]),
    }));
    const own = buildListen(specs, {
      regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: 109 }, beats }],
    });
    expect(drumsFromListen(own, { feel: 'player' })).toEqual(drumsFromListen(own));
    const sparse = buildListen(specs, {
      regions: [{ start: 0, end: 16, grid: { verdict: 'free', heardTempo: null }, beats: [] }],
    });
    expect(drumsFromListen(sparse, { feel: 'player' })).toEqual(drumsFromListen(sparse));
  });

  it('leanAt: the median lean of the onsets around a beat, 0 with too few, local part under 60 ms', () => {
    const data = wandering(16, () => -30);
    const timing = timingOf(data);
    expect(Math.abs(leanAt(timing, 32) / MS + 30)).toBeLessThan(2);
    const few = timingOf(
      buildListen([
        {
          level: 'medium',
          root: 40,
          onsets: [
            [0, 1],
            [2, 1],
          ],
        },
      ]),
    );
    expect(leanAt(few, 0)).toBe(0);
    const far = timingOf(wandering(16, () => -70));
    expect(Math.abs(leanAt(far, 32)) / MS).toBeLessThanOrEqual(60 + 1e-6);
  });

  it('every hit stays inside the span, out of the rests and in time order (300 hearings)', () => {
    const rand = seeded(20261222);
    for (let n = 0; n < 300; n++) {
      const data = randomListen(rand);
      const part = drumsFromListen(data, {
        feel: 'player',
        style: (['follow', 'half-time', 'driving'] as const)[n % 3],
      });
      const rests = timingOf(data).rests;
      let last = -Infinity;
      for (const h of part.hits) {
        expect(Number.isFinite(h.beat)).toBe(true);
        expect(h.beat).toBeGreaterThanOrEqual(data.start);
        expect(h.beat).toBeLessThan(data.end);
        expect(inSpans(h.beat, rests)).toBe(false);
        expect(h.beat).toBeGreaterThanOrEqual(last);
        last = h.beat;
      }
    }
  });
});
