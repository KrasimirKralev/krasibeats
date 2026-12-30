import { describe, expect, it } from 'vitest';
import { consolidateAsk, jobBadge, musicItems, partToast, trackMenuItems } from './track-menu.ts';

describe('the track menu', () => {
  const at = (index: number, count = 3, kind: 'audio' | 'drums' = 'audio', group?: string) =>
    trackMenuItems({ up: index > 0, down: index < count - 1, kind, group: group ?? null });
  const row = (items: ReturnType<typeof at>, action: string) =>
    items.find((i) => i.action === action)!;

  it('always shows the same actions in the same places', () => {
    const labels = [
      'RENAME',
      'MOVE UP',
      'MOVE DOWN',
      'GROUP TRACKS…',
      'DUPLICATE TRACK',
      'DOUBLE TRACK',
      'DELETE TRACK',
    ];
    const items = at(1);
    expect(items.map((i) => i.action)).toEqual([
      'rename',
      'moveUp',
      'moveDown',
      'group',
      'duplicate',
      'double',
      'remove',
    ]);
    expect(items.map((i) => i.label)).toEqual(labels);
    expect(items.every((i) => i.enabled)).toBe(true);
    expect(at(1, 3, 'drums').map((i) => i.label)).toEqual(labels);
  });

  it('of a track in a group shows which tracks are in it, and the way out', () => {
    const of = (group: string) => at(1, 3, 'audio', group).slice(3, 5);
    expect(of('GUITARS').map((i) => i.label)).toEqual([
      'TRACKS OF GUITARS…',
      'TAKE OUT OF GUITARS',
    ]);
    expect(of('GUITARS').map((i) => i.action)).toEqual(['group', 'takeOut']);
    // A long name does not make the menu wider than the window.
    expect(of('ALL THE GUITARS OF THE HEAVY PART')[1]!.label).toBe(
      'TAKE OUT OF ALL THE GUITARS OF T…',
    );
  });

  it('turns MOVE UP and MOVE DOWN off where there is no place that way', () => {
    const first = at(0);
    expect(row(first, 'moveUp').enabled).toBe(false);
    expect(row(first, 'moveDown').enabled).toBe(true);
    const last = at(2);
    expect(row(last, 'moveUp').enabled).toBe(true);
    expect(row(last, 'moveDown').enabled).toBe(false);
  });

  it('a song with one track can still rename, group, copy and delete it', () => {
    const only = at(0, 1);
    expect(only.filter((i) => i.enabled).map((i) => i.action)).toEqual([
      'rename',
      'group',
      'duplicate',
      'double',
      'remove',
    ]);
  });

  it('says under DOUBLE TRACK what it does, and on a drum track why it is off', () => {
    expect(row(at(1), 'double').line).toBe(
      'Same sound on a new track, panned apart, armed for your second take',
    );
    const drums = at(1, 3, 'drums');
    expect(row(drums, 'double')).toMatchObject({
      enabled: false,
      line: 'Only an audio track can be doubled',
    });
    expect(row(drums, 'duplicate').enabled).toBe(true);
    // No other row needs words.
    expect(at(1).filter((i) => i.line).length).toBe(1);
  });
});

describe('the music rows of the track menu', () => {
  const audio = (clips: number) => ({ kind: 'audio' as const, clips });

  it('an audio track gets MAKE DRUMS, MAKE BASS, CONSOLIDATE and CHECK SYNC…, in that order', () => {
    const { items, note } = musicItems(audio(3), []);
    expect(items.map((i) => i.label)).toEqual([
      'MAKE DRUMS FROM THIS',
      'MAKE BASS FROM THIS',
      'CONSOLIDATE CLIPS',
      'CHECK SYNC…',
    ]);
    expect(items.every((i) => i.enabled)).toBe(true);
    expect(note).toBeNull();
  });

  it('a drum track gets none of them, but the drums of a record, also while it is empty', () => {
    const only = { action: 'record', label: 'DRUMS FROM A LINK…', enabled: true };
    expect(musicItems({ kind: 'drums', clips: 4 }, [])).toEqual({ items: [only], note: null });
    expect(musicItems({ kind: 'drums', clips: 0 }, [])).toEqual({ items: [only], note: null });
  });

  it('CONSOLIDATE is greyed with a reason on a track with one clip', () => {
    const { items } = musicItems(audio(1), []);
    const join = items.find((i) => i.action === 'consolidate')!;
    expect(join.enabled).toBe(false);
    expect(join.why).toBe('One clip only: nothing to join');
    expect(items.filter((i) => i.enabled).map((i) => i.action)).toEqual(['drums', 'bass', 'sync']);
  });

  it('a track with nothing recorded greys every row and says why once', () => {
    const { items, note } = musicItems(audio(0), []);
    expect(items.some((i) => i.enabled)).toBe(false);
    expect(items.some((i) => i.why)).toBe(false);
    expect(note).toBe('Nothing recorded on this track yet');
  });

  it('a row whose command is working says so and cannot start it again', () => {
    const { items } = musicItems(audio(3), ['drums']);
    expect(items.map((i) => [i.label, i.enabled])).toEqual([
      ['MAKING DRUMS…', false],
      ['MAKE BASS FROM THIS', true],
      ['CONSOLIDATE CLIPS', true],
      ['CHECK SYNC…', true],
    ]);
    const both = musicItems(audio(3), ['bass', 'consolidate']).items;
    expect(both.map((i) => i.label)).toEqual([
      'MAKE DRUMS FROM THIS',
      'MAKING BASS…',
      'CONSOLIDATING…',
      'CHECK SYNC…',
    ]);
  });
});

describe('the question before CONSOLIDATE (takes left out, gaps made silent)', () => {
  // At 120 bpm a beat is half a second.
  const clip = (name: string, takes: number, start = 0, length = 8) => ({
    kind: 'audio' as const,
    name,
    start,
    length,
    takes: Array.from({ length: takes }, () => ({})),
  });

  it('asks nothing when every clip has one take and the clips touch', () => {
    expect(consolidateAsk('RHYTHM', [clip('A', 1, 0), clip('B', 1, 8)], 120)).toBeNull();
  });

  it('names the one clip with several takes and how many takes are left out', () => {
    const ask = consolidateAsk('VOCALS', [clip('VERSE', 1, 0), clip('CHORUS', 3, 8)], 120)!;
    expect(ask.title).toBe('CONSOLIDATE CLIPS ON VOCALS?');
    expect(ask.text).toBe(
      'CHORUS has 3 takes: only the one that plays goes into the joined clip, 2 other takes ' +
        'are left out. CTRL+Z undoes it.',
    );
    expect([ask.yes, ask.no]).toEqual(['CONSOLIDATE', 'CANCEL']);
    const two = consolidateAsk('VOCALS', [clip('VERSE', 2, 0), clip('CHORUS', 1, 8)], 120)!;
    expect(two.text).toBe(
      'VERSE has 2 takes: only the one that plays goes into the joined clip, 1 other take is ' +
        'left out. CTRL+Z undoes it.',
    );
  });

  it('counts the clips and every take left out (a clip with N takes loses N − 1)', () => {
    const ask = consolidateAsk(
      'VOCALS',
      [clip('A', 2, 0), clip('B', 1, 8), clip('C', 4, 16)],
      120,
    )!;
    expect(ask.text).toBe(
      '2 of its 3 clips have more than one take: only the take each clip plays goes into the ' +
        'joined clip, 4 other takes are left out. CTRL+Z undoes it.',
    );
  });

  it('says the gaps between the clips become silence, and how long they are', () => {
    // 0-8 and 24-32 beats: 16 beats of gap, 8 s at 120 bpm.
    const gaps = consolidateAsk('3 TRACK', [clip('A', 1, 0), clip('B', 1, 24)], 120)!;
    expect(gaps.title).toBe('CONSOLIDATE CLIPS ON 3 TRACK?');
    expect(gaps.text).toBe(
      'The gaps between its clips (8 s in all) become silence in the joined clip. CTRL+Z undoes it.',
    );
    // Overlapping clips leave no gap; a gap under a twentieth of a second is not one.
    expect(
      consolidateAsk('X', [clip('A', 1, 0, 10), clip('B', 1, 8), clip('C', 1, 16.05)], 120),
    ).toBeNull();
    const both = consolidateAsk('X', [clip('A', 3, 0), clip('B', 1, 100)], 90)!;
    expect(both.text).toBe(
      'A has 3 takes: only the one that plays goes into the joined clip, 2 other takes are left ' +
        'out. The gaps between its clips (61 s in all) become silence in the joined clip. CTRL+Z ' +
        'undoes it.',
    );
  });
});

describe('CONSOLIDATE on the pieces of one split clip', () => {
  it('asks nothing: the pieces join back whole and keep every take', () => {
    const takes = (offset: number) =>
      ['a', 'b', 'c'].map((f, i) => ({ id: `k${i}`, file: `audio/${f}.wav`, offset }));
    const piece = (start: number, offset: number) => ({
      kind: 'audio',
      name: 'TAKE',
      start,
      length: 4,
      takes: takes(offset),
      activeTake: 2,
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
    });
    // 4 beats at 120 bpm are 2 s: the second piece plays on from second 2 of each take.
    expect(consolidateAsk('RHYTHM', [piece(0, 0), piece(4, 2)], 120)).toBeNull();
    // Not one clip any more (the second piece moved in its file): the takes are left out.
    expect(consolidateAsk('RHYTHM', [piece(0, 0), piece(4, 3)], 120)?.text).toContain(
      'other takes are left out',
    );
  });
});

describe('what a track says while its command works', () => {
  const job = (trackId: string, action: 'drums' | 'bass' | 'consolidate' | 'oneTrack') => ({
    id: 1,
    trackId,
    action,
  });

  it('nothing when nothing works on it', () => {
    expect(jobBadge([job('t2', 'drums')], 't1', 'RHYTHM')).toBeNull();
  });

  it('LISTENING… while the core hears it for drums or bass, naming what for', () => {
    expect(jobBadge([job('t1', 'drums')], 't1', 'RHYTHM')).toEqual({
      text: 'LISTENING…',
      label: 'RHYTHM: listening to it to make drums',
    });
    expect(jobBadge([job('t1', 'bass'), job('t1', 'drums')], 't1', 'RHYTHM')).toEqual({
      text: 'LISTENING…',
      label: 'RHYTHM: listening to it to make drums and bass',
    });
  });

  it('JOINING… while its clips are consolidated (and LISTENING… wins over it)', () => {
    expect(jobBadge([job('t1', 'oneTrack')], 't1', 'RHYTHM')).toEqual({
      text: 'JOINING…',
      label: 'RHYTHM: being made one track with others',
    });
    expect(jobBadge([job('t1', 'consolidate')], 't1', 'RHYTHM')).toEqual({
      text: 'JOINING…',
      label: 'RHYTHM: consolidating its clips',
    });
    expect(jobBadge([job('t1', 'consolidate'), job('t1', 'bass')], 't1', 'RHYTHM')?.text).toBe(
      'LISTENING…',
    );
  });
});

describe('the toast after MAKE DRUMS / MAKE BASS', () => {
  it('says the core summary with one stop, without the default style words', () => {
    expect(
      partToast('Drums for bars 17-36 after RHYTHM (follow): 212 hits, a fill before bar 25.'),
    ).toBe('Drums for bars 17-36 after RHYTHM: 212 hits, a fill before bar 25 · CTRL+Z undoes it');
    expect(partToast('Bass for bars 3-10 after GUITAR (bassist, both): 32 notes A1 to E2.')).toBe(
      'Bass for bars 3-10 after GUITAR: 32 notes A1 to E2 · CTRL+Z undoes it',
    );
    // A chosen style stays.
    expect(partToast('Drums for bar 3 after GUITAR (rock): 9 hits.')).toBe(
      'Drums for bar 3 after GUITAR (rock): 9 hits · CTRL+Z undoes it',
    );
    expect(partToast('Bass for bar 3 after GUITAR (bassist, pick): 4 notes.')).toBe(
      'Bass for bar 3 after GUITAR (pick): 4 notes · CTRL+Z undoes it',
    );
    // No new take, so no step to take back: CTRL+Z would undo the one before.
    expect(partToast('Nothing new in GUITAR: the bass stays as it is.')).toBe(
      'Nothing new in GUITAR: the bass stays as it is',
    );
  });
});
