// range.effect through Core.execute: an effect for one stretch, on a track of its own.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAudioClip, answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { clipEnd } from '../model/lookup.ts';
import type { AudioClip, Song, Track } from '../model/types.ts';

let h: Harness;
let one: string;
let two: string;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.run('song.new', { name: 'Stretch' });
  one = await audioTrack('RHYTHM 1');
  two = await audioTrack('RHYTHM 2');
});

const song = (): Song => h.core.song;
const track = (id: string): Track => song().tracks.find((t) => t.id === id)!;
const named = (name: string): Track => song().tracks.find((t) => t.name === name)!;
const audioTrack = async (name: string) =>
  (await h.run<{ trackId: string }>('track.add', { kind: 'audio', name })).trackId;
const steps = () => h.core.undo.history().undo.length;
const clipsOf = (t: Track) =>
  (t.clips as AudioClip[]).map((c) => ({
    start: c.start,
    end: clipEnd(c),
    offset: c.takes[c.activeTake]!.offset,
  }));

interface Answer {
  tracks: { trackId: string; from: string }[];
  text: string;
}
const effect = (args: object) => h.run<Answer>('range.effect', args);

/** What plays on the beat, whatever track it lies on: the file and the second of it. */
function playing(s: Song, beat: number): string[] {
  const perBeat = 60 / s.tempo;
  return s.tracks
    .flatMap((t) => t.clips as AudioClip[])
    .filter((c) => c.kind === 'audio' && c.start <= beat && beat < clipEnd(c))
    .map((c) => {
      const { file, offset } = c.takes[c.activeTake]!;
      return `${file} ${(offset + (beat - c.start) * perBeat).toFixed(6)}`;
    })
    .sort();
}

describe('the stretch on a track of its own', () => {
  it('the intro of two guitars like a small radio: two new tracks, the rest as it was', async () => {
    const a = await h.wav('one.wav', 40);
    const b = await h.wav('two.wav', 40);
    const first = await addAudioClip(h, one, 0, 64, a, 1.5);
    await addAudioClip(h, two, 0, 64, b);
    await h.run('track.setVolume', { trackId: one, db: -3.7 });
    await h.run('track.setPan', { trackId: one, pan: 0.8 });
    await h.run('track.setSend', { trackId: one, db: -12 });
    await h.run('effect.add', { target: one, type: 'compressor' });
    const before = song();
    const was = steps();
    const r = await effect({ trackIds: [one, two], start: 0, end: 8, style: 'radio' });

    expect(song().tracks.map((t) => t.name)).toEqual([
      'GUITAR',
      'VOCALS',
      'DRUMS',
      'RHYTHM 1',
      'RHYTHM 1 RADIO',
      'RHYTHM 2',
      'RHYTHM 2 RADIO',
    ]);
    const [radio, second] = [named('RHYTHM 1 RADIO'), named('RHYTHM 2 RADIO')];
    expect(r.tracks).toEqual([
      { trackId: radio.id, from: one },
      { trackId: second.id, from: two },
    ]);
    // The same sound, then the radio: thin on both sides, a push in the middle.
    const source = track(one);
    expect(radio).toMatchObject({ volume: -3.7, pan: 0.8, reverbSend: -12, color: source.color });
    expect(radio.effects.map((e) => [e.type, e.on])).toEqual([
      ['compressor', true],
      ['eq', true],
    ]);
    expect(radio.effects[0]!.params).toEqual(source.effects[0]!.params);
    expect(radio.effects[0]!.id).not.toBe(source.effects[0]!.id);
    expect(radio.effects[1]!.params).toMatchObject({
      lowFreq: 400,
      lowGain: -18,
      mid1Freq: 900,
      mid1Gain: 5,
      mid1Q: 0.8,
      mid2Gain: 0,
      highFreq: 3500,
      highGain: -18,
    });
    expect(source.effects).toHaveLength(1);
    expect(clipsOf(radio)).toEqual([{ start: 0, end: 8, offset: 1.5 }]);
    expect(radio.clips[0]!.id).toBe(first);
    expect(clipsOf(source)).toEqual([{ start: 8, end: 64, offset: 5.5 }]);
    for (let beat = 0; beat < 64; beat += 0.75) {
      expect(playing(song(), beat), `beat ${beat}`).toEqual(playing(before, beat));
    }
    expect(r.text).toBe(
      'In bars 1-2 RHYTHM 1 and RHYTHM 2 sound like a small radio now. That part has its own ' +
        'tracks right below, RHYTHM 1 RADIO and RHYTHM 2 RADIO; the rest is as it was.',
    );
    expect(steps()).toBe(was + 1);
    expect(h.core.undo.undoLabel).toBe('Effect for a stretch');
    await h.run('undo');
    expect(song()).toEqual(before);
  });

  it('a break in the middle: the clip is cut at both ends, its fades stay at its own ends', async () => {
    const id = await addAudioClip(h, one, 0, 40, await h.wav('one.wav', 40), 2);
    await h.run('clip.setFades', { clipId: id, fadeIn: 1, fadeOut: 3 });
    const before = song();
    const r = await effect({ trackIds: [one], start: 16, end: 20, style: 'radio' });
    expect(clipsOf(track(one))).toEqual([
      { start: 0, end: 16, offset: 2 },
      { start: 20, end: 40, offset: 12 },
    ]);
    const fades = (t: Track) => (t.clips as AudioClip[]).map((c) => [c.fadeIn, c.fadeOut]);
    expect(fades(track(one))).toEqual([
      [1, 0],
      [0, 3],
    ]);
    const radio = track(r.tracks[0]!.trackId);
    expect(clipsOf(radio)).toEqual([{ start: 16, end: 20, offset: 10 }]);
    expect(fades(radio)).toEqual([[0, 0]]);
    expect(r.text).toBe(
      'In bar 5 RHYTHM 1 sounds like a small radio now. That part has its own track right below, ' +
        'RHYTHM 1 RADIO; the rest is as it was.',
    );
    await h.run('undo');
    expect(song()).toEqual(before);
  });

  it('clips that lie inside move over whole, those outside keep their ids and all else', async () => {
    const file = await h.wav('one.wav', 40);
    const ids = [];
    for (const [start, length] of [
      [0, 4],
      [8, 2],
      [11, 5],
      [16, 4],
    ] as const) {
      ids.push(await addAudioClip(h, one, start, length, file, start));
    }
    const outside = () =>
      JSON.stringify(track(one).clips.filter((c) => c.start < 8 || c.start >= 16));
    const before = outside();
    const r = await effect({ trackIds: [one], start: 8, end: 16, style: 'radio' });
    expect(track(r.tracks[0]!.trackId).clips.map((c) => c.id)).toEqual([ids[1], ids[2]]);
    expect(JSON.stringify(track(one).clips)).toBe(before);
  });

  it('muted stays muted and solo stays solo, but the new track is never armed', async () => {
    const file = await h.wav('one.wav', 8);
    await addAudioClip(h, one, 0, 16, file);
    await addAudioClip(h, two, 0, 16, file);
    await h.run('track.setInput', { trackId: two, input: 'in2' });
    await h.run('track.mute', { trackId: one, on: true });
    await h.run('track.solo', { trackId: two, on: true });
    await h.run('track.arm', { trackId: two, on: true });
    const r = await effect({ trackIds: [one, two], start: 0, end: 8, style: 'swell' });
    const switches = r.tracks.map((t) => song().session.tracks[t.trackId]);
    expect(switches).toEqual([
      { input: 'in1', armed: false, monitor: false, mute: true, solo: false },
      { input: 'in2', armed: false, monitor: false, mute: false, solo: true },
    ]);
  });

  it('a track that rests there is left alone, and the text says so', async () => {
    const file = await h.wav('one.wav', 20);
    await addAudioClip(h, one, 0, 16, file);
    await addAudioClip(h, two, 8, 16, file);
    const before = JSON.stringify(track(two));
    const r = await effect({ trackIds: [one, two], start: 0, end: 8, style: 'radio' });
    expect(r.tracks.map((t) => t.from)).toEqual([one]);
    expect(JSON.stringify(track(two))).toBe(before);
    expect(r.text).toMatch(/^In bars 1-2 RHYTHM 1 sounds /);
    expect(r.text).toMatch(/ RHYTHM 2 rests there\.$/);
  });

  it('a second stretch of the same track gets the next free name', async () => {
    await addAudioClip(h, one, 0, 32, await h.wav('one.wav', 20));
    await effect({ trackIds: [one], start: 0, end: 4, style: 'echo' });
    await effect({ trackIds: [one, one], start: 28, end: 32, style: 'echo' });
    expect(
      song()
        .tracks.map((t) => t.name)
        .slice(3),
    ).toEqual(['RHYTHM 1', 'RHYTHM 1 ECHO 2', 'RHYTHM 1 ECHO', 'RHYTHM 2']);
  });
});

describe('the styles', () => {
  const styled = async (style: string, start: number, end: number, tempo = 120) => {
    await h.run('song.setTempo', { bpm: tempo });
    await addAudioClip(h, one, 0, 64, await h.wav('one.wav', 60));
    const r = await effect({ trackIds: [one], start, end, style });
    return { ...r, made: track(r.tracks[0]!.trackId) };
  };

  it.each([
    [120, 375],
    [128, 352],
    [40, 1125],
  ])('echo at %i bpm: a dotted eighth, and a little room', async (tempo, time) => {
    const { made, text } = await styled('echo', 0, 8, tempo);
    expect(made.name).toBe('RHYTHM 1 ECHO');
    expect(made.effects.map((e) => e.type)).toEqual(['delay', 'reverb']);
    expect(made.effects[0]!.params).toEqual({ time, feedback: 40, mix: 35 });
    expect(made.effects[1]!.params.mix).toBeLessThanOrEqual(20);
    expect((made.clips[0] as AudioClip).fadeIn).toBe(0);
    expect(text).toContain('RHYTHM 1 echoes in time with the song now.');
  });

  it('space: a big room, faded in over two bars at most', async () => {
    const { made, text } = await styled('space', 0, 32);
    expect(made.name).toBe('RHYTHM 1 SPACE');
    expect(made.effects.map((e) => e.type)).toEqual(['reverb']);
    expect(made.effects[0]!.params).toMatchObject({ size: 90, damping: 40, mix: 55 });
    // Two bars of 4/4 at 120 bpm.
    expect((made.clips[0] as AudioClip).fadeIn).toBeCloseTo(4, 9);
    expect(text).toContain('RHYTHM 1 comes in from a big room now.');
  });

  it('space for one bar is faded in over that bar, and never over its fade-out', async () => {
    const id = await addAudioClip(h, two, 0, 4, await h.wav('two.wav', 4));
    await h.run('clip.setFades', { clipId: id, fadeOut: 0.5 });
    const r = await effect({ trackIds: [two], start: 0, end: 4, style: 'space' });
    const [clip] = track(r.tracks[0]!.trackId).clips as AudioClip[];
    expect([clip!.fadeIn, clip!.fadeOut]).toEqual([1.5, 0.5]);
  });

  it('swell: no effect, up from nothing over the whole stretch', async () => {
    const { made, text } = await styled('swell', 8, 24);
    expect(made.name).toBe('RHYTHM 1 SWELL');
    expect(made.effects).toEqual([]);
    expect(made.clips[0]).toMatchObject({ gain: 0, fadeIn: 8, fadeOut: 0 });
    expect(text).toContain('In bars 3-6 RHYTHM 1 swells up from nothing now.');
  });

  it('swell over a take that was cut: the cuts close, so it rises in one line', async () => {
    const id = await addAudioClip(h, one, 0, 32, await h.wav('one.wav', 20), 1);
    await h.run('clip.split', { at: 4, clipIds: [id] });
    await h.run('clip.split', { at: 8, trackIds: [one] });
    const r = await effect({ trackIds: [one], start: 0, end: 16, style: 'swell' });
    const made = track(r.tracks[0]!.trackId);
    expect(clipsOf(made)).toEqual([{ start: 0, end: 16, offset: 1 }]);
    expect(made.clips[0]).toMatchObject({ gain: 0, fadeIn: 8 });
  });

  it('swell over separate takes: each starts where the last one had come to', async () => {
    const file = await h.wav('one.wav', 20);
    // Three takes of 4, 4 and 8 beats.
    for (const [start, length, offset] of [
      [0, 4, 3],
      [4, 4, 1],
      [8, 8, 0],
    ] as const) {
      await addAudioClip(h, one, start, length, file, offset);
    }
    const r = await effect({ trackIds: [one], start: 0, end: 16, style: 'swell' });
    const clips = track(r.tracks[0]!.trackId).clips as AudioClip[];
    expect(clips.map((c) => c.fadeIn)).toEqual([2, 0, 0]);
    // A quarter of the way at the end of the first, then the height in the middle of each.
    const height = (c: AudioClip) => 10 ** (c.gain / 20);
    expect(height(clips[0]!)).toBeCloseTo(0.25, 2);
    expect(height(clips[1]!)).toBeCloseTo(0.375, 2);
    expect(height(clips[2]!)).toBeCloseTo(0.75, 2);
  });
});

describe('it says no in plain words, and changes nothing', () => {
  it('to drums, to an empty stretch, to nothing selected', async () => {
    await addAudioClip(h, one, 0, 16, await h.wav('one.wav', 8));
    const drums = named('DRUMS').id;
    await h.run('drums.addClip', { trackId: drums, start: 0, length: 16 });
    const before = song();
    const no = (args: object) =>
      answerOf(effect({ trackIds: [one], start: 0, end: 8, style: 'radio', ...args }));
    expect(await no({ trackIds: [one, drums] })).toBe(
      'DRUMS is a drum track: an effect for a stretch works on recordings only',
    );
    expect(await no({ trackIds: [one, two], start: 32, end: 40 })).toBe(
      'There is no recording of RHYTHM 1 and RHYTHM 2 in bars 9-10',
    );
    expect(await no({ start: 8, end: 8 })).toBe('The selection is empty');
    expect(await no({ start: 8, end: 4 })).toBe('The selection is empty');
    expect(await no({ trackIds: ['nope'] })).toBe('No track nope');
    expect(await no({ style: 'loud' })).toMatch(/one of radio, echo, space, swell/);
    expect(await no({ trackIds: [] })).toMatch(/at least 1/);
    expect(song()).toEqual(before);
  });

  it('to cut through a fade, which would change what lies beside the stretch', async () => {
    const id = await addAudioClip(h, one, 0, 64, await h.wav('fade.wav', 40));
    // Six and three seconds: beats 0 to 12 and 58 to 64.
    await h.run('clip.setFades', { clipId: id, fadeIn: 6, fadeOut: 3 });
    const before = JSON.stringify(song());
    for (const [start, end, way] of [
      [4, 16, /RHYTHM 1 fades in over the edge of that stretch: choose one that starts after it/],
      [0, 8, /RHYTHM 1 fades in over the edge/],
      [32, 60, /RHYTHM 1 fades out over the edge of that stretch: choose one that ends before it/],
    ] as const) {
      expect(await answerOf(effect({ trackIds: [one], start, end, style: 'radio' }))).toMatch(way);
    }
    expect(JSON.stringify(song())).toBe(before);
    // All of the fade is in it, or none.
    await effect({ trackIds: [one], start: 0, end: 16, style: 'radio' });
    await effect({ trackIds: [one], start: 16, end: 32, style: 'echo' });
  });

  it('while a take records', async () => {
    await addAudioClip(h, one, 0, 16, await h.wav('one.wav', 8));
    await h.run('track.arm', { trackId: named('VOCALS').id, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    try {
      const args = { trackIds: [one], start: 0, end: 8, style: 'radio' };
      expect(await answerOf(effect(args))).toBe('Stop recording first');
    } finally {
      await h.run('transport.stop');
    }
  });
});
