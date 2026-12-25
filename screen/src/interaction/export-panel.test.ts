import { describe, expect, it } from 'vitest';
import type { Clip, Song } from '../../../core/src/model/types.ts';
import { exportRange } from '../api/contract.ts';
import {
  exportArgs,
  exportRanges,
  fileName,
  loudnessChoices,
  loudnessLine,
  quickRange,
  savedToast,
} from './export-panel.ts';

/** Two tracks with a clip each, bars 1-4 and 5-9, and a loop on bars 3-4 that is off. */
function song(over: { loop?: Partial<Song['session']['loop']>; clips?: boolean } = {}) {
  const clip = (id: string, start: number, length: number) =>
    ({ id, name: id, start, length, kind: 'drums', notes: [] }) as unknown as Clip;
  return {
    timeSig: [4, 4] as [number, number],
    tracks:
      over.clips === false
        ? [{ id: 't1', clips: [] }]
        : [
            { id: 't1', clips: [clip('c1', 0, 16)] },
            { id: 't2', clips: [clip('c2', 16, 20)] },
          ],
    session: { loop: { on: false, start: 8, end: 16, ...over.loop } },
  } as unknown as Song;
}

const NOTHING = { selection: null, selectedClips: [] };
const BARS_2_3 = { selection: { start: 4, end: 12, trackIds: ['t1'] }, selectedClips: [] };

describe('how much of the song goes out', () => {
  it('always offers the same three rows in the same places', () => {
    for (const s of [song(), song({ clips: false }), song({ loop: { start: 0, end: 0 } })])
      expect(exportRanges(s, NOTHING).map((r) => r.name)).toEqual([
        'WHOLE SONG',
        'SELECTION',
        'LOOP',
      ]);
  });

  it('says in bars what each row holds, and sends it', () => {
    const rows = exportRanges(song(), BARS_2_3);
    expect(rows.map((r) => r.line)).toEqual([
      'Bars 1–9, to the end of the last clip.',
      'Bars 2–3.',
      'Bars 3–4.',
    ]);
    expect(rows.map((r) => r.args)).toEqual([{}, { start: 4, end: 12 }, { start: 8, end: 16 }]);
    expect(rows.map((r) => r.label)).toEqual([
      'the whole song',
      'the selection (bars 2–3)',
      'the loop (bars 3–4)',
    ]);
    expect(rows.every((r) => r.on)).toBe(true);
  });

  it('greys what is not there and says what to do about it', () => {
    const rows = exportRanges(song({ clips: false, loop: { start: 0, end: 0 } }), NOTHING);
    expect(rows.map((r) => r.on)).toEqual([false, false, false]);
    expect(rows.map((r) => r.line)).toEqual([
      'No clips yet, so there is nothing to export.',
      'Nothing selected. Drag across the song to select.',
      'No loop yet. Select something and press L.',
    ]);
  });

  it('takes the chosen clips as the selection too, from the first to the end of the last', () => {
    const rows = exportRanges(song(), { selection: null, selectedClips: ['c2', 'c1'] });
    expect(rows[1]).toMatchObject({ on: true, line: 'Bars 1–9.', args: { start: 0, end: 36 } });
  });

  it('starts where the one-click MP3 would: the selection, a loop that is on, the whole song', () => {
    const loopOn = song({ loop: { on: true } });
    for (const [s, sel, want] of [
      [song(), NOTHING, 'song'],
      [loopOn, NOTHING, 'loop'],
      [loopOn, BARS_2_3, 'selection'],
      // Chosen clips are only offered: a click on a clip must not change what the button does.
      [song(), { selection: null, selectedClips: ['c1'] }, 'song'],
      [loopOn, { selection: null, selectedClips: ['c1'] }, 'loop'],
    ] as const) {
      const key = quickRange(s, sel);
      expect(key).toBe(want);
      // The same words and the same arguments as the menu's own row.
      const quick = exportRange(sel.selection, s.session.loop, s.timeSig);
      const row = exportRanges(s, sel).find((r) => r.key === key)!;
      expect({ args: row.args, label: row.label }).toEqual(quick);
    }
  });
});

describe('what is sent', () => {
  const range = { args: { start: 8, end: 16 } };

  it('AS MIXED sends no loudness, so the one-click MP3 and the panel ask for the same file', () => {
    expect(exportArgs('mp3', range, 'mix')).toEqual({ start: 8, end: 16 });
    expect(exportArgs('wav', range, 'mix')).toEqual({ start: 8, end: 16 });
  });

  it('STREAMING is sent for the MP3 and the WAV, never for the stems', () => {
    expect(exportArgs('mp3', { args: {} }, 'streaming')).toEqual({ loudness: 'streaming' });
    expect(exportArgs('wav', range, 'streaming')).toEqual({
      start: 8,
      end: 16,
      loudness: 'streaming',
    });
    expect(exportArgs('stems', range, 'streaming')).toEqual({ start: 8, end: 16 });
  });

  it('for the stems the loudness rows stay in place, greyed, and say why', () => {
    expect(loudnessChoices('mp3').map((c) => [c.name, c.on])).toEqual([
      ['AS MIXED', true],
      ['STREAMING', true],
    ]);
    const stems = loudnessChoices('stems');
    expect(stems.map((c) => [c.name, c.on])).toEqual([
      ['AS MIXED', false],
      ['STREAMING', false],
    ]);
    expect(stems[0]!.line).toBe('Stems keep the loudness of your mix.');
  });
});

describe('what came out', () => {
  it('names the loudness with one decimal and a real minus', () => {
    expect(loudnessLine(-14, -1)).toBe('Loudness −14.0 LUFS · peak −1.0 dB');
    expect(loudnessLine(-9.34, 0.04)).toBe('Loudness −9.3 LUFS · peak 0.0 dB');
    expect(loudnessLine(-9.34, -0.04)).toBe('Loudness −9.3 LUFS · peak 0.0 dB');
  });

  it('says nothing of a loudness the core did not send', () => {
    expect(loudnessLine(undefined, undefined)).toBe('');
    expect(loudnessLine(null, -3)).toBe('');
    expect(loudnessLine(-14, null)).toBe('Loudness −14.0 LUFS');
  });

  it('says that nothing is to be heard in the file, which a number alone would hide', () => {
    expect(loudnessLine(-70, -120)).toBe('There is no sound in it.');
    // Very soft is not silent.
    expect(loudnessLine(-69.4, -58)).toBe('Loudness −69.4 LUFS · peak −58.0 dB');
  });

  it('names a file by its last part', () => {
    expect(fileName('/home/test/Music/KrasiBeats/A/exports/A-1.wav')).toBe('A-1.wav');
    expect(fileName('/home/test/Music/KrasiBeats/A/exports/A-1-stems/')).toBe('A-1-stems');
  });

  it('tells a finished export whose view is gone with its path', () => {
    expect(savedToast({ format: 'mp3', file: '/s/a.mp3' })).toBe('MP3 saved: /s/a.mp3');
    expect(savedToast({ format: 'wav', file: '/s/a.wav' })).toBe('WAV saved: /s/a.wav');
    const stems = { format: 'stems', file: '/s/a' } as const;
    expect(savedToast({ ...stems, files: ['/s/a/1.wav', '/s/a/2.wav'] })).toBe(
      '2 stems saved: /s/a',
    );
    expect(savedToast({ ...stems, files: ['/s/a/1.wav'] })).toBe('1 stem saved: /s/a');
  });
});
