// The grid verdict from onset times alone, over many seeded performances, so the pass marks are
// rates and not one lucky draw. Real clips showed the three ways this goes
// wrong: a short loose clip on the song tempo read "free" (too strict), a long loose take read "on
// the grid" while naming another tempo (a contradiction), and a pulse search over many tempos finds
// one by chance in random onsets (look-elsewhere). Pass marks: >= 90% right on loose playing,
// <= 5% invented pulses in random onsets, and the tight off-tempo part always free.
import { describe, expect, it } from 'vitest';
import { seeded } from './listen-synth.ts';
import { judgeGrid } from './dsp/tempo.ts';
import type { TimedOnset } from './dsp/tempo.ts';

function gauss(rnd: () => number): number {
  return Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
}

/** Onsets on the given eighths of `tempo`, moved by `offsetMs` and a Gaussian `sigmaMs` jitter. */
function played(
  tempo: number,
  eighthsAt: number[],
  offsetMs: number,
  sigmaMs: number,
  seed: number,
): TimedOnset[] {
  const rnd = seeded(seed);
  const eighth = 30 / tempo;
  return eighthsAt.map((e, i) => ({
    t: e * eighth + offsetMs / 1000 + (gauss(rnd) * sigmaMs) / 1000,
    // Strong and weak hits mixed, as real riffs are (fewer effective onsets than onsets).
    strength: i % 2 ? 0.4 : 1,
  }));
}

// 17 hits in four bars: the density of real riff clips at 105 BPM.
const RIFF = [0, 3, 4, 6, 8, 10, 13, 16, 18, 19, 22, 24, 26, 28, 29, 30, 31];

describe('grid verdict from onsets', () => {
  it('a short loose clip on the song tempo follows the song grid with its offset, not free', () => {
    const tempo = 105;
    const spb = 60 / tempo;
    let right = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const onsets = played(tempo, RIFF, -22, 30, seed);
      const { grid, beatsSec } = judgeGrid(onsets, 0, 16 * spb, tempo);
      // 17 hits with 30 ms jitter measure the offset with about 9 ms of noise: within 20 ms is
      // the pass mark, and the on-grid / shifted label may fall either side of its 15 ms line.
      if (grid.verdict !== 'free' && Math.abs(grid.offsetMs - -22) <= 20) right++;
      if (grid.verdict !== 'free') {
        // No contradiction: a part on the song grid does not name a tempo that drifts off it.
        expect(Math.abs(grid.heardTempo! - tempo) * (16 / tempo)).toBeLessThanOrEqual(0.125);
        expect(beatsSec).toHaveLength(16);
      }
    }
    expect(right).toBeGreaterThanOrEqual(36);
  });

  it('invents no pulse in random onsets (at most 2 of 40)', () => {
    const tempo = 120;
    const spb = 60 / tempo;
    let invented = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = seeded(1000 + seed);
      const onsets: TimedOnset[] = Array.from({ length: 24 }, () => ({
        t: rnd() * 24 * spb,
        strength: 0.3 + 0.7 * rnd(),
      })).sort((a, b) => a.t - b.t);
      const { grid } = judgeGrid(onsets, 0, 24 * spb, tempo);
      if (grid.heardTempo !== null) invented++;
    }
    expect(invented).toBeLessThanOrEqual(2);
  });

  it('a tight part 2.5% slow over 12 beats reads free at its own tempo', () => {
    const song = 120;
    const own = 117; // drifts 0.3 beat off the song grid by the end
    const eighthsAt = Array.from({ length: 24 }, (_, k) => k);
    const onsets = played(own, eighthsAt, 0, 3, 7);
    const { grid, beatsSec } = judgeGrid(onsets, 0, (12 * 60) / own, song);
    expect(grid.verdict).toBe('free');
    expect(Math.abs(grid.heardTempo! - own)).toBeLessThanOrEqual(1);
    expect(beatsSec.length).toBeGreaterThanOrEqual(11);
  });

  it('a part 1.5% slow over 8 beats follows the song grid (it drifts under a quarter beat)', () => {
    const song = 120;
    const own = 118.2;
    const eighthsAt = Array.from({ length: 16 }, (_, k) => k);
    const onsets = played(own, eighthsAt, 0, 3, 8);
    const { grid } = judgeGrid(onsets, 0, (8 * 60) / own, song);
    // On the grid or a little late on average (it ends 0.12 beat behind), never free, and the
    // tempo it names stays within an eighth of a beat of the song grid over the stretch.
    expect(grid.verdict).not.toBe('free');
    expect(Math.abs(grid.heardTempo! - song) * (8 / song)).toBeLessThanOrEqual(0.125);
  });
});
