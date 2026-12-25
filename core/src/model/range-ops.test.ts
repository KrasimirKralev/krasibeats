import { describe, expect, it } from 'vitest';
import { audioClip, guitar, songWith, vocals } from '../../test/song-builders.ts';
import { rangeCopy, rangeDelete, rangeDuplicate, rangeSplit } from './range-ops.ts';
import type { AudioClip } from './types.ts';

describe('range ops', () => {
  it('splits clips at both edges of the selection', () => {
    const song = songWith(audioClip(0, 8));
    const created = rangeSplit(song, [guitar(song).id], 2, 6);
    expect(created).toHaveLength(2);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 2],
      [2, 4],
      [6, 2],
    ]);
  });

  it('deletes the selection without moving later clips', () => {
    const song = songWith(audioClip(0, 8, [{ offset: 1 }]), audioClip(10, 2));
    rangeDelete(song, [guitar(song).id], 2, 11);
    expect(guitar(song).clips.map((c) => [c.start, c.length])).toEqual([
      [0, 2],
      [11, 1],
    ]);
  });

  it('copies the parts inside the selection relative to its start', () => {
    const song = songWith(audioClip(0, 8, [{ offset: 1 }]));
    vocals(song).clips = [audioClip(5, 2)];
    const copied = rangeCopy(song, [guitar(song).id, vocals(song).id], 4, 6);
    expect(copied.map((t) => t.clips.map((c) => [c.start, c.length]))).toEqual([
      [[0, 2]],
      [[1, 1]],
    ]);
    expect((copied[0]!.clips[0] as AudioClip).takes[0]!.offset).toBe(3);
    expect(guitar(song).clips[0]!.length).toBe(8);
  });

  it('duplicates the selection to its end, overwriting', () => {
    const song = songWith(audioClip(0, 8, [{ offset: 0 }]));
    const created = rangeDuplicate(song, [guitar(song).id], 0, 2);
    expect(created).toHaveLength(1);
    expect(
      guitar(song).clips.map((c) => [c.start, c.length, (c as AudioClip).takes[0]!.offset]),
    ).toEqual([
      [0, 2, 0],
      [2, 2, 0],
      [4, 4, 2],
    ]);
  });

  it('refuses an empty selection', () => {
    const song = songWith();
    expect(() => rangeDelete(song, [guitar(song).id], 3, 3)).toThrow(/empty/);
  });
});
