import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { audioClip, guitar, songWith } from '../../test/song-builders.ts';
import { pasteClips } from './clip-ops.ts';
import { checkTakeFile, resolveInside, takePath } from './paths.ts';
import { createSong } from './song-factory.ts';
import { loadSong } from './song-load.ts';

const BAD = [
  '../../.ssh/id_rsa',
  'audio/../../x.wav',
  'audio/..',
  'audio/.',
  '/etc/passwd',
  'audio//etc/passwd',
  'audio/a\\b.wav',
  'audio/x\u0000.wav',
  'audio/sub/x.wav',
  'x.wav',
  'audio/',
  '',
];

describe('take file paths', () => {
  it.each(BAD)('refuses %j', (file) => {
    expect(() => checkTakeFile(file)).toThrow(/plain file name inside audio/);
  });

  it('accepts a plain name inside audio/', () => {
    expect(checkTakeFile('audio/guitar-take-1-20261215-101010.wav')).toBe(
      'audio/guitar-take-1-20261215-101010.wav',
    );
  });

  it('resolves inside a base folder only', () => {
    expect(resolveInside('/songs/A', 'audio/x.wav')).toBe('/songs/A/audio/x.wav');
    expect(() => resolveInside('/songs/A', '../B/song.json')).toThrow(/outside/);
    expect(() => resolveInside('/songs/A', '/etc/passwd')).toThrow(/outside/);
    expect(() => resolveInside('/songs/A', 'audio/../../A2/x')).toThrow(/outside/);
  });

  it('takePath checks the name and stays in the song folder', () => {
    expect(takePath('/songs/A', 'audio/x.wav')).toBe(join('/songs/A', 'audio', 'x.wav'));
    expect(() => takePath('/songs/A', '../../.ssh/id_rsa')).toThrow(/plain file name/);
  });

  it('a song.json with a take outside audio/ is refused with a friendly error', () => {
    const song = songWith(audioClip(0, 4, [{ file: '../../.ssh/id_rsa' }]));
    expect(() => loadSong(JSON.parse(JSON.stringify(song)))).toThrow(
      /song\.json has a take file that is not a plain file name inside audio/,
    );
    expect(() => loadSong(JSON.parse(JSON.stringify(createSong('ok'))))).not.toThrow();
  });

  it('paste refuses NUL and backslashes in take files', () => {
    const song = songWith();
    for (const file of ['audio/x\u0000.wav', 'audio/a\\..\\b.wav']) {
      expect(() => pasteClips(song, [audioClip(0, 1, [{ file }])], guitar(song).id, 0)).toThrow(
        /plain file name inside audio/,
      );
    }
  });
});
