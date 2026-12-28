import { describe, expect, it } from 'vitest';
import type { DrumClip, Song } from '../../../core/src/model/types.ts';
import type { DrumsFromRecordResult } from '../../../core/src/music/record-part.ts';
import {
  AS_FOUND,
  begun,
  changedByHand,
  ended,
  inAnotherSong,
  isReplacing,
  marked,
  NO_RECORDS,
  placeTakenBy,
  readingOf,
  sameRecord,
  shownReading,
  signed,
  signOf,
  withoutRefusal,
  wrote,
  type Counting,
  type Records,
  type RecordSource,
} from './record-job.ts';

const A: RecordSource = { link: 'https://youtu.be/aaaaaaaaaaa' };
const B: RecordSource = { path: '/home/me/b.mp3' };

const clip = (id: string, beats: number[] = [0, 1]): DrumClip => ({
  ...{ id, kind: 'drums', name: 'A Song', start: 0, length: 8 },
  notes: beats.map((beat, i) => ({ id: `n${i}`, beat, drum: 'kick' as const, velocity: 100 })),
});
/** The song with these clips, each on a drum track of its own. */
const song = (...clips: (string | DrumClip)[]): Song =>
  ({
    tracks: clips.map((c, i) => ({
      ...{ id: `t${i}`, kind: 'drums', name: `DRUMS ${i + 1}` },
      clips: [typeof c === 'string' ? clip(c) : c],
    })),
  }) as unknown as Song;
const result = (clipId: string, bpm = 128): DrumsFromRecordResult => ({
  ...{ trackId: 't0', clipId, title: 'A Song', notes: 2, bars: 2, bpm, sure: 1, start: 0 },
  summary: '',
});

let ids = 0;
/** A record or a correction that was written, from the asking to the answer. */
function read(r: Records, source: RecordSource, clipId: string, how: Partial<Counting> = {}) {
  const id = ++ids;
  const now = song(...r.readings.slice(-1).map((x) => x.written.clipId));
  const earlier = readingOf(r, source, now, id);
  const job = { id, source, counting: { ...AS_FOUND, ...how }, earlier };
  return wrote(begun(r, job), id, result(clipId), id, [4, 4]);
}
const LATE = 1000;

describe('the records of a song and the one at work', () => {
  it('shows the newest reading whose clip is in the song, with what it was counted with', () => {
    const r = read(read(NO_RECORDS, A, 'a1'), A, 'a2', { bpm: 64 });
    expect(shownReading(r, song('a2'), LATE)).toMatchObject({ counting: { bpm: 64, shift: 0 } });
    // Ctrl+Z: the first clip is back, and so is its counting.
    const back = shownReading(r, song('a1'), LATE)!;
    expect(back.written.clipId).toBe('a1');
    expect(back.counting).toEqual(AS_FOUND);
    // Ctrl+Y, and neither of them.
    expect(shownReading(r, song('a2'), LATE)!.written.clipId).toBe('a2');
    expect(shownReading(r, song('x'), LATE)).toBeNull();
  });

  it('counts a clip that the song does not show yet as there, until it should', () => {
    const r = wrote(
      begun(NO_RECORDS, { id: 1, source: A, counting: AS_FOUND, earlier: null }),
      1,
      result('a1'),
      7,
      [4, 4],
    );
    expect(shownReading(r, song(), 6)?.written.clipId).toBe('a1');
    expect(shownReading(r, song(), 7)).toBeNull();
  });

  it('keeps showing the reading that is counted again, also while its clip is gone', () => {
    const r = read(NO_RECORDS, A, 'a1');
    const earlier = r.readings[0]!;
    const busy = begun(r, { id: 9, source: A, counting: { ...AS_FOUND, shift: 1 }, earlier });
    expect(shownReading(busy, song('unknown yet'), LATE)).toBe(earlier);
    expect(isReplacing(busy, 'a1')).toBe(true);
    expect(isReplacing(busy, 'x')).toBe(false);
    expect(isReplacing(r, 'a1')).toBe(false);
    expect(isReplacing(busy, null)).toBe(false);
  });

  it('is after a refusal or a stop what it was before, but for the words of the refusal', () => {
    const r = read(NO_RECORDS, A, 'a1');
    const busy = begun(r, {
      id: 9,
      source: A,
      counting: { ...AS_FOUND, feel: 'grid' },
      earlier: r.readings[0]!,
    });
    const refused = ended(busy, 9, 'Stop recording first');
    expect(refused).toEqual({ ...r, refused: 'Stop recording first' });
    expect(shownReading(refused, song('a1'), LATE)!.counting.feel).toBe('record');
    expect(withoutRefusal(refused)).toEqual(r);
    expect(ended(marked(busy, 'stopped'), 9, null)).toEqual(r);
    // The words go with the next thing that is asked for.
    expect(begun(refused, busy.job!).refused).toBeNull();
  });

  it('leaves the record before it to be put right when another one is refused', () => {
    const r = read(NO_RECORDS, A, 'a1');
    const other = begun(r, { id: 9, source: B, counting: AS_FOUND, earlier: null });
    expect(shownReading(ended(other, 9, 'There are no drums in it'), song('a1'), LATE)).toBe(
      r.readings[0],
    );
  });

  it('hears nothing from an answer to something it is not at work on any more', () => {
    const busy = begun(NO_RECORDS, { id: 9, source: A, counting: AS_FOUND, earlier: null });
    expect(wrote(busy, 8, result('a1'), 1, [4, 4])).toBe(busy);
    expect(ended(busy, 8, 'no')).toBe(busy);
  });

  it('marks what is at work: the core has begun to hear it, STOP was pressed', () => {
    const busy = begun(NO_RECORDS, { id: 9, source: A, counting: AS_FOUND, earlier: null });
    expect(busy.job).toMatchObject({ heard: false, stopped: false });
    expect(marked(marked(busy, 'heard'), 'stopped').job).toMatchObject({
      ...{ id: 9, heard: true, stopped: true },
    });
    const heard = marked(busy, 'heard');
    expect(marked(heard, 'heard')).toBe(heard);
    // The agent's record: nothing of the window is at work.
    expect(marked(NO_RECORDS, 'stopped')).toBe(NO_RECORDS);
  });

  it('forgets the readings with the song, but not what the core is still at work on', () => {
    const r = read(NO_RECORDS, A, 'a1');
    expect(inAnotherSong(r)).toEqual(NO_RECORDS);
    const busy = begun(r, { id: 9, source: A, counting: AS_FOUND, earlier: r.readings[0]! });
    expect(inAnotherSong(busy)).toMatchObject({ readings: [], job: { id: 9, earlier: null } });
    // Nothing of the other song shows here.
    expect(shownReading(inAnotherSong(busy), song('a1'), LATE)).toBeNull();
  });

  it('knows a record again by its video or its path', () => {
    expect(sameRecord(A, { link: 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=42s' })).toBe(true);
    expect(sameRecord(A, { link: 'https://youtu.be/bbbbbbbbbbb' })).toBe(false);
    expect(sameRecord(B, { path: '/home/me/b.mp3' })).toBe(true);
    expect(sameRecord(B, { path: '/home/me/c.mp3' })).toBe(false);
    expect(sameRecord(A, B)).toBe(false);
  });

  it('finds the clip that one more reading of the same record takes the place of', () => {
    const r = read(read(NO_RECORDS, A, 'a1'), B, 'b1');
    expect(readingOf(r, A, song('a1', 'b1'), LATE)!.written.clipId).toBe('a1');
    expect(readingOf(r, A, song('b1'), LATE)).toBeNull();
    expect(readingOf(r, { path: '/home/me/c.mp3' }, song('a1', 'b1'), LATE)).toBeNull();
  });
});

describe('a clip that is written anew', () => {
  it('keeps the time signature it was counted in: Ctrl+Z may leave the song in another one', () => {
    const first = read(NO_RECORDS, A, 'a1');
    const job = { id: ++ids, source: A, counting: AS_FOUND, earlier: first.readings[0]! };
    const r = wrote(begun(first, job), job.id, result('a2'), job.id, [7, 8]);
    expect(r.readings.map((x) => x.timeSig)).toEqual([
      [4, 4],
      [7, 8],
    ]);
  });

  it('has a follower: the newest clip in its place', () => {
    const r = read(read(NO_RECORDS, A, 'a1'), A, 'a2', { shift: 1 });
    expect(placeTakenBy(r, song('a2'), 'a1')).toBe('a2');
    // And back with Ctrl+Z.
    expect(placeTakenBy(r, song('a1'), 'a2')).toBe('a1');
    expect(placeTakenBy(r, song(), 'a1')).toBeNull();
    expect(placeTakenBy(r, song('a2'), 'a clip of the player')).toBeNull();
    expect(placeTakenBy(read(r, B, 'b1'), song('b1'), 'a1')).toBeNull();
  });

  it('has none in the same record on another track', () => {
    const first = read(NO_RECORDS, A, 'a1');
    const job = { id: ++ids, source: A, counting: AS_FOUND, earlier: null };
    const both = wrote(begun(first, job), job.id, result('a2'), job.id, [4, 4]);
    // The second one was deleted: the first is not what took its place.
    expect(placeTakenBy(both, song('a1'), 'a2')).toBeNull();
    const again = read(both, A, 'a3');
    expect(placeTakenBy(again, song('a1', 'a3'), 'a2')).toBe('a3');
    expect(placeTakenBy(again, song('a1', 'a2'), 'a3')).toBe('a2');
  });

  it('was changed by hand when a hit came, went, moved or got another loudness, or it was cut', () => {
    const r = read(NO_RECORDS, A, 'a1');
    // Not known before the song has shown it once.
    expect(changedByHand(r.readings[0]!, song(clip('a1', [0])))).toBe(false);
    const [reading] = signed(r, 'a1', signOf(clip('a1'))).readings;
    const louder = clip('a1');
    louder.notes[1]!.velocity = 60;
    expect(changedByHand(reading!, song('a1'))).toBe(false);
    for (const other of [
      ...[clip('a1', [0]), clip('a1', [0, 1, 2]), clip('a1', [0, 1.5]), louder],
      { ...clip('a1'), length: 4 },
    ])
      expect(changedByHand(reading!, song(other)), JSON.stringify(other)).toBe(true);
    // Moved as a whole or renamed it is what it was, and gone there is nothing to say.
    expect(changedByHand(reading!, song({ ...clip('a1'), start: 64, name: 'B' }))).toBe(false);
    expect(changedByHand(reading!, song())).toBe(false);
  });

  it('is signed once: later looks do not take changes by hand for what was written', () => {
    const r = signed(read(NO_RECORDS, A, 'a1'), 'a1', 'first');
    expect(signed(r, 'a1', 'second').readings[0]!.sign).toBe('first');
  });
});
