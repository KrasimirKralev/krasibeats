import { describe, expect, it } from 'vitest';
import { NO_YTDLP } from '../../../core/src/import/link.ts';
import type { Song } from '../../../core/src/model/types.ts';
import type { DrumsFromRecordResult } from '../../../core/src/music/record-part.ts';
import { AS_FOUND, type Reading, type RecordJob } from './record-job.ts';
import {
  commandIn,
  emptyTrack,
  isUnsure,
  meterWords,
  otherTempos,
  placeWords,
  readingWords,
  shifted,
  sourceOf,
  workWords,
  writtenLine,
  writtenToast,
} from './record-panel.ts';

const written: DrumsFromRecordResult = {
  ...{ trackId: 't1', clipId: 'c1', title: 'Some Band - A Song', notes: 3357, bars: 279 },
  ...{ bpm: 128, sure: 0.98, start: 2.1, summary: '' },
};
const song = (clipId: string) =>
  ({
    tracks: [
      { id: 't0', name: 'GUITAR', clips: [{ id: 'c0' }] },
      { id: 't1', name: 'DRUMS 2', clips: [{ id: clipId }] },
    ],
  }) as unknown as Song;

describe('the drums of a record: what the panel says', () => {
  it('takes a link to a video or the full path of a file, nothing else', () => {
    const link = 'https://youtu.be/dQw4w9WgXcQ?t=42';
    expect(sourceOf(`  ${link}\n`)).toEqual({ link });
    expect(sourceOf('/home/me/Music/a song.mp3')).toEqual({ path: '/home/me/Music/a song.mp3' });
    for (const no of ['', '   ', 'a song.mp3', 'https://example.org/watch?v=dQw4w9WgXcQ', 'drums'])
      expect(sourceOf(no), no).toBeNull();
  });

  it('takes the link out of what was copied with it', () => {
    const link = 'https://youtu.be/dQw4w9WgXcQ';
    for (const text of [`Some Band - A Song\n${link}\n`, `Listen to this: ${link}.`, `(${link})`])
      expect(sourceOf(text), text).toEqual({ link });
    expect(sourceOf('Some Band - A Song')).toBeNull();
  });

  it('takes a path as a file manager copies it', () => {
    const path = '/home/me/a song.mp3';
    for (const text of [
      path,
      `'${path}'`,
      `"${path}"`,
      'file:///home/me/a%20song.mp3',
      `${path}\n`,
    ])
      expect(sourceOf(text), text).toEqual({ path });
    for (const no of ['file://', 'file:///%', '"', 'home/me/a song.mp3'])
      expect(sourceOf(no), no).toBeNull();
  });

  it('takes a file whose name holds a link for the file it is', () => {
    const path = '/home/me/a song youtu.be/dQw4w9WgXcQ.mp3';
    expect(sourceOf(path)).toEqual({ path });
  });

  it('finds the command in the words about a missing yt-dlp, and none in others', () => {
    expect(commandIn(NO_YTDLP)).toBe('pipx install "yt-dlp[default]"');
    expect(commandIn('Could not read this link: the video is private')).toBeNull();
    // The words can come from a downloader or a web page: only our own command is offered to copy.
    for (const other of ['pipx install "something-else"', 'pipx install "yt-dlp[default]" "more"'])
      expect(commandIn(`Install it with: ${other}`), other).toBeNull();
  });

  it('says where the drums go that were asked for in the menu of a track', () => {
    const drums = (id: string, clips: object[]) => ({ id, kind: 'drums', name: 'DRUMS 2', clips });
    const at = (clips: object[]) => ({ tracks: [drums('t1', clips)] }) as unknown as Song;
    expect(placeWords(at([]), 't1')).toBe('The drums go on DRUMS 2.');
    expect(emptyTrack(at([]), 't1')?.id).toBe('t1');
    expect(placeWords(at([{}]), 't1')).toContain('DRUMS 2 already has clips');
    expect(emptyTrack(at([{}]), 't1')).toBeNull();
    // Opened from elsewhere, or the track is gone.
    expect(placeWords(at([]), null)).toBeNull();
    expect(placeWords(at([]), 't9')).toBeNull();
  });

  it('says what is at work, one step after the other', () => {
    const source = { link: 'https://youtu.be/dQw4w9WgXcQ' };
    const job: RecordJob = {
      ...{ id: 1, source, counting: AS_FOUND, earlier: null, heard: false, stopped: false },
    };
    const heard = { ...job, heard: true };
    const earlier: Reading = {
      ...{ source, counting: AS_FOUND, written, rev: 1, place: 1, timeSig: [4, 4] },
    };
    expect(workWords(null, null)).toBeNull();
    expect(workWords(null, job)).toBe('Getting ready…');
    expect(workWords({ step: 'fetch', part: 0 }, job)).toBe('Fetching the sound…');
    // The reading is over: what comes now is the writing, not another start.
    expect(workWords(null, heard)).toBe('Writing the drums…');
    expect(workWords(null, { ...job, earlier })).toBe('Counting again…');
    // The agent's.
    expect(workWords({ step: 'hear', part: 0.2 }, null)).toBe('Listening to the drums…');
  });

  it('says what it does and how much of it is done', () => {
    expect(readingWords({ step: 'fetch', part: 0 })).toEqual({
      text: 'Fetching the sound',
      percent: 0,
    });
    expect(readingWords({ step: 'hear', part: 0.456 })).toEqual({
      text: 'Listening to the drums',
      percent: 46,
    });
  });

  it('tells what was written and on which track, also when that track is gone', () => {
    expect(writtenLine(written, song('c1'))).toBe('3357 hits in 279 bars at 128 bpm, on DRUMS 2');
    const one = { ...written, notes: 1, bars: 1, bpm: 97.5, trackId: 'gone' };
    expect(writtenLine(one, song('c1'))).toBe('1 hit in 1 bar at 97.5 bpm');
  });

  it('tells it in a toast when the panel is closed, with a word when it is unsure', () => {
    expect(writtenToast(written)).toBe(
      'Drums written: 3357 hits in 279 bars at 128 bpm · CTRL+Z undoes it',
    );
    expect(writtenToast({ ...written, sure: 0.5 })).toContain(
      'Tempo or bar start may be wrong: DRUMS FROM A LINK corrects it',
    );
  });

  it('says it is unsure below 0.9', () => {
    expect(isUnsure({ ...written, sure: 0.89 })).toBe(true);
    expect(isUnsure({ ...written, sure: 0.9 })).toBe(false);
  });

  it('names both time signatures when the drums fit another one than the song had', () => {
    const inSeven: DrumsFromRecordResult = { ...written, seemsIn: [7, 8] };
    expect(meterWords({ written: inSeven, timeSig: [4, 4] })).toBe(
      'Its drums do not fit bars of 4/4, but those of 7/8.',
    );
    expect(meterWords({ written, timeSig: [4, 4] })).toBeNull();
    // Closed, the toast says it, and nothing about a doubt: what is wrong is known.
    const toast = writtenToast({ ...inSeven, sure: 0.5 });
    expect(toast).toContain('The record fits bars of 7/8: DRUMS FROM A LINK sets the song to them');
    expect(toast).not.toContain('may be wrong');
  });

  it('offers half and twice the tempo where a song can go there', () => {
    expect(otherTempos(128)).toEqual({ half: 64, double: 256 });
    expect(otherTempos(87.25)).toEqual({ half: 43.63, double: 174.5 });
    expect(otherTempos(70)).toEqual({ half: null, double: 140 });
    expect(otherTempos(172)).toEqual({ half: 86, double: null });
  });

  it('moves the start of the bar by a beat and goes round within the bar', () => {
    expect(shifted(0, 1, [4, 4])).toBe(1);
    expect(shifted(3, 1, [4, 4])).toBe(0);
    expect(shifted(0, -1, [4, 4])).toBe(-1);
    expect(shifted(-3, -1, [4, 4])).toBeCloseTo(0);
    expect(shifted(2, 1, [3, 4])).toBe(0);
  });

  it('goes round to the nearer side, never farther than the core takes', () => {
    expect(shifted(2, 1, [4, 4])).toBe(-1);
    expect(shifted(6, 1, [12, 8])).toBe(-5);
    expect(shifted(-5, -1, [12, 8])).toBe(6);
    for (const timeSig of [
      [2, 4],
      [7, 8],
      [12, 8],
      [17, 16],
      [32, 32],
      [17, 2],
    ] as const)
      for (const by of [1, -1] as const) {
        let shift = 0;
        const seen = new Set<number>();
        for (let i = 0; i < 40; i++) {
          seen.add(shift);
          shift = shifted(shift, by, [...timeSig]);
          expect(Math.abs(shift), timeSig.join('/')).toBeLessThanOrEqual(16);
        }
        // Every beat of the bar comes up, as far as the core goes that far.
        const beats = timeSig[1] === 2 ? 2 * timeSig[0] : timeSig[0];
        expect(seen.size, timeSig.join('/')).toBe(Math.min(33, beats));
      }
  });
});
