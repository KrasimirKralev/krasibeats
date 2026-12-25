// The text the agent reads: compact and literal. Pass marks: under 6 000 characters
// for 100 bars even when no bar repeats (about 55 characters a line), runs of equal bars folded.
import { describe, expect, it } from 'vitest';
import { synthGuitar } from './listen-synth.ts';
import type { SynthNote } from './listen-synth.ts';
import { eighths, hear } from './listen-testkit.ts';
import { listenText } from './listen-text.ts';
import type { ListenData, ListenGrid } from './listen-types.ts';

describe('text', () => {
  it('stays under 6 000 characters for 100 bars that never repeat', async () => {
    const tempo = 160;
    // Root cycles 12 notes, the onset pattern 7 variants: 84 distinct bars, then shifted.
    const patterns = [
      [0, 1, 2, 3],
      [0, 0.5, 1, 2, 3],
      [0, 1, 1.5, 2, 3, 3.5],
      [0, 0.75, 1.5, 2, 3],
      [0, 2, 2.5, 3],
      [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      [0, 1.5, 3],
    ];
    const notes: SynthNote[] = [];
    for (let bar = 0; bar < 100; bar++) {
      const root = 36 + ((bar * 5) % 12);
      for (const b of patterns[(bar + Math.floor(bar / 84)) % 7]!) {
        notes.push({ beat: bar * 4 + b, length: 0.4, midi: [root, root + 7] });
      }
    }
    const sound = synthGuitar({ tempo, notes, beats: 400, drive: 8, cab: true, noiseDb: -60 });
    const { text, data } = await hear(tempo, [{ sound, start: 0 }]);
    expect(data.bars).toHaveLength(100);
    expect(text.length).toBeLessThan(6000);
    // One line per bar (nothing folds here) plus the header and the pauses/sections.
    const barLines = text.split('\n').filter((l) => /^\d+(-\d+)? /.test(l));
    expect(barLines.length).toBeGreaterThanOrEqual(90);
  });

  it('folds a run of equal bars into one line and names repeats', async () => {
    const tempo = 120;
    const notes = [...eighths(40, 0, 32), ...eighths(45, 32, 40), ...eighths(40, 40, 48)];
    const sound = synthGuitar({ tempo, notes, beats: 48, drive: 7, cab: true });
    const { text } = await hear(tempo, [{ sound, start: 0 }]);
    const lines = text.split('\n');
    expect(lines).toContain('1-8 loud E2 X.X.X.X.X.X.X.X.');
    expect(lines).toContain('9-10 loud A2 X.X.X.X.X.X.X.X.');
    expect(lines).toContain('11-12 as 1');
    expect(text).toMatch(/^Heard track GUITAR: bars 1-12 \(beats 0-48\), 120 bpm 4\/4\./);
    expect(text).toMatch(/\nGrid: bars 1-12 on the grid/);
    expect(text).toMatch(/\nPauses: none\./);
  });

  it('says the grid per stretch in plain words: loose fits, too few onsets, equal neighbours joined', () => {
    const free: ListenGrid = { verdict: 'free', heardTempo: null, offsetMs: 0, fit: 0.9 };
    const loose: ListenGrid = { verdict: 'shifted', heardTempo: 105, offsetMs: -76.4, fit: 0.39 };
    const data: ListenData = {
      start: 0,
      end: 64,
      tempo: 105,
      timeSig: [4, 4],
      noiseFloorDb: -60,
      grid: loose,
      regions: [
        { start: 0, end: 32, grid: loose },
        // Two touching 2-bar clips with 5 onsets each: too few to tell a grid.
        { start: 32, end: 40, grid: free },
        { start: 40, end: 48, grid: free },
        { start: 48, end: 64, grid: { ...free, fit: 0.2 } },
      ],
      beats: [],
      tuningCents: 0,
      key: { tonic: 0, scale: 'unclear', confidence: 0, pitchClasses: [] },
      bars: [],
      pauses: [],
      sections: [],
      onsets: [
        ...Array.from({ length: 10 }, (_, k) => ({ beat: 32 + k * 1.5, strength: 1 })),
        ...Array.from({ length: 30 }, (_, k) => ({ beat: 48 + k * 0.5, strength: 1 })),
      ],
      notes: [],
    };
    const grid = listenText(data, 'track T')
      .split('\n')
      .find((l) => l.startsWith('Grid: '));
    expect(grid).toBe(
      'Grid: bars 1-8 on the song tempo but 76.4 ms early (fit 0.39, loose, 105 bpm); ' +
        'bars 9-12 free, too few onsets to tell a pulse (keep parts sparse, on its strong onsets); ' +
        'bars 13-16 free, no steady pulse (keep parts sparse, on its strong onsets).',
    );
  });
});
