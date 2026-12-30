import { describe, expect, it } from 'vitest';
import type { Song, Track } from '../../../core/src/model/types.ts';
import { dropPlace, importTexts, landsText, lostText, onTheWay, pathsOf } from './import-drop.ts';

const track = (id: string, kind: 'audio' | 'drums', clips: [number, number][] = []): Track =>
  ({
    id,
    name: id.toUpperCase(),
    kind,
    clips: clips.map(([start, length], i) => ({ id: `${id}-${i}`, start, length })),
  }) as unknown as Track;
const tracks = [track('guitar', 'audio', [[96, 16]]), track('drums', 'drums')];
const song = { tracks, groups: [] as object[] } as unknown as Song;

describe('where a dropped sound file lands', () => {
  it('one file on a free place of an audio track goes there', () => {
    const place = dropPlace(song, 'guitar', 72, 1);
    expect(place).toEqual({ trackId: 'guitar', at: 72, newTracks: false });
    expect(landsText(place, 1, 'GUITAR', '19.1.1')).toBe('ON GUITAR AT 19.1.1');
  });

  it('on a clip it gets a new track under that one; right at the clip’s end it is free', () => {
    const on = dropPlace(song, 'guitar', 100, 1);
    expect(on).toEqual({ trackId: 'guitar', at: 100, newTracks: true });
    expect(landsText(on, 1, 'GUITAR', '26.1.1')).toBe('NEW TRACK UNDER GUITAR AT 26.1.1');
    expect(dropPlace(song, 'guitar', 96, 1).newTracks).toBe(true);
    expect(dropPlace(song, 'guitar', 112, 1).newTracks).toBe(false);
  });

  it('a drum track holds no recording: a new track under it', () => {
    expect(dropPlace(song, 'drums', 0, 1)).toEqual({ trackId: 'drums', at: 0, newTracks: true });
  });

  it('under the last track: a new track at the bottom', () => {
    const place = dropPlace(song, null, 8, 1);
    expect(place).toEqual({ trackId: null, at: 8, newTracks: true });
    expect(landsText(place, 1, null, '3.1.1')).toBe('NEW TRACK AT 3.1.1');
    expect(landsText(place, 4, null, '3.1.1')).toBe('4 NEW TRACKS AT 3.1.1');
  });

  it('on the row of a group: a new track at its end, whatever is free in it', () => {
    const grouped = {
      tracks: [{ ...track('guitar', 'audio'), groupId: 'g' }, track('drums', 'drums')],
      groups: [{ id: 'g', name: 'GUITARS' }],
    } as unknown as Song;
    const place = dropPlace(grouped, 'g', 8, 1);
    expect(place).toEqual({ trackId: 'guitar', groupId: 'g', at: 8, newTracks: true });
    expect(landsText(place, 1, 'GUITARS', '3.1.1')).toBe('NEW TRACK IN GUITARS AT 3.1.1');
    expect(landsText(place, 2, 'GUITARS', '3.1.1')).toBe('2 NEW TRACKS IN GUITARS AT 3.1.1');
  });

  it('several files are never laid on one track', () => {
    const place = dropPlace(song, 'guitar', 72, 3);
    expect(place.newTracks).toBe(true);
    expect(landsText(place, 3, 'GUITAR', '19.1.1')).toBe('3 NEW TRACKS UNDER GUITAR AT 19.1.1');
  });
});

describe('the files a drop holds', () => {
  const file = (name: string) => ({ name }) as File;

  it('gives the path of each, and names the ones without a place on the disk', () => {
    const at = (f: File) => (f.name === 'from-a-page.png' ? '' : `/files/${f.name}`);
    expect(pathsOf([file('a.wav'), file('from-a-page.png'), file('b.mp3')], at)).toEqual({
      paths: ['/files/a.wav', '/files/b.mp3'],
      lost: ['from-a-page.png'],
    });
    expect(lostText(['cover.png'])).toBe(
      'cover.png is not a file on this computer: save it first, then drop it here',
    );
    expect(lostText(['a', 'b', 'c', 'd'])).toBe(
      'a, b, c and 1 more are not files on this computer: save them first, then drop them here',
    );
  });
});

describe('what the window says about an import', () => {
  const guitar = { id: 'guitar', name: 'GUITAR' };
  const clip = (trackId: string) => ({ clipId: 'c', trackId, name: 'riff', seconds: 4 });

  it('meanwhile: the file, or how many', () => {
    expect(onTheWay(['/files/My riff.wav'])).toBe('IMPORTING My riff.wav…');
    expect(onTheWay(['/a.wav', '/b.wav'])).toBe('IMPORTING 2 FILES…');
  });

  it('one file: where it is, and how to take it out again', () => {
    expect(importTexts({ clips: [clip('guitar')], skipped: [] }, guitar)).toEqual([
      'riff is on GUITAR · CTRL+Z takes it out',
    ]);
    expect(importTexts({ clips: [clip('new')], skipped: [] }, null)).toEqual([
      'riff is on a new track · CTRL+Z takes it out',
    ]);
  });

  it('the core’s own word on why it is not where it was dropped comes first', () => {
    const note = 'GUITAR already plays there, so the file is on a new track';
    expect(importTexts({ clips: [clip('new')], skipped: [], note }, guitar)).toEqual([
      `${note} · CTRL+Z takes it out`,
    ]);
  });

  it('several: how many; the ones that could not be read by name, with the reason', () => {
    const skipped = [
      { path: '/files/notes.txt', why: 'it is not a sound file, or it is damaged' },
      { path: '/files/empty.wav', why: 'the file is empty' },
    ];
    expect(importTexts({ clips: [clip('new'), clip('new')], skipped }, guitar)).toEqual([
      '2 files are on new tracks · CTRL+Z takes them out',
      'Not imported: notes.txt (it is not a sound file, or it is damaged), empty.wav (the file is empty)',
    ]);
  });

  it('a long list of failures is cut: three names and how many more', () => {
    const skipped = Array.from({ length: 6 }, (_, i) => ({ path: `/x/${i}.txt`, why: 'no' }));
    expect(importTexts({ clips: [clip('guitar')], skipped }, guitar)[1]).toBe(
      'Not imported: 0.txt (no), 1.txt (no), 2.txt (no) and 3 more',
    );
  });
});
