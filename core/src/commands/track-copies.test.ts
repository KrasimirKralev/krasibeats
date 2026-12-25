// track.duplicate and track.double: a second track with the sound of the first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import type { AudioClip, DrumClip, Track } from '../model/types.ts';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const names = () => h.core.song.tracks.map((t) => t.name);
const track = (name: string) => h.core.song.tracks.find((t) => t.name === name) as Track;
const byId = (id: string) => h.core.song.tracks.find((t) => t.id === id) as Track;
const session = (id: string) => h.core.song.session.tracks[id]!;
const undoSteps = () => h.core.undo.history().undo.length;
const copy = async (name: 'track.duplicate' | 'track.double', args: object) =>
  (await h.run<{ trackId: string }>(name, args)).trackId;
const sound = ({ volume, pan, reverbSend, color, kind }: Track) => ({
  volume,
  pan,
  reverbSend,
  color,
  kind,
});
const effects = (t: Track) => t.effects.map(({ type, on, params }) => ({ type, on, params }));

/** GUITAR on IN 2, armed, soloed, with a sound of its own and one clip of two takes. */
async function dressedGuitar(): Promise<Track> {
  const { id } = track('GUITAR');
  await h.run('track.setVolume', { trackId: id, db: -4.5 });
  await h.run('track.setPan', { trackId: id, pan: 0.3 });
  await h.run('track.setSend', { trackId: id, db: -12 });
  await h.run('track.setInput', { trackId: id, input: 'in2' });
  for (const cmd of ['track.arm', 'track.solo', 'track.monitor']) {
    await h.run(cmd, { trackId: id, on: true });
  }
  const { effectId } = await h.run('effect.add', { target: id, type: 'compressor' });
  await h.run('effect.set', { target: id, effectId, params: { threshold: -30 } });
  const eq = await h.run('effect.add', { target: id, type: 'eq' });
  await h.run('effect.toggle', { target: id, effectId: eq.effectId, on: false });
  await addAudioClip(h, id, 4, 8, await h.wav('riff.wav', 4), 0.5);
  return byId(id);
}

describe('track.duplicate', () => {
  it('puts a track with the same sound and clips right below, in one undo step', async () => {
    const source = await dressedGuitar();
    const steps = undoSteps();
    const id = await copy('track.duplicate', { trackId: source.id });
    expect(names()).toEqual(['GUITAR', 'GUITAR 2', 'VOCALS', 'DRUMS']);
    const made = byId(id);
    expect(made.name).toBe('GUITAR 2');
    expect(sound(made)).toEqual(sound(source));
    expect(effects(made)).toEqual(effects(source));
    expect(session(id)).toEqual({
      input: 'in2',
      armed: false,
      monitor: false,
      mute: false,
      solo: false,
    });
    const [was] = source.clips as AudioClip[];
    const [clip] = made.clips as AudioClip[];
    expect(clip).toEqual({
      ...was,
      id: expect.any(String),
      takes: [{ ...was!.takes[0], id: expect.any(String) }],
    });
    const ids = (t: Track) => [
      t.id,
      ...t.effects.map((e) => e.id),
      ...t.clips.flatMap((c) => [c.id, ...(c as AudioClip).takes.map((k) => k.id)]),
    ];
    expect(new Set([...ids(source), ...ids(made)]).size, 'nothing shares an id').toBe(10);
    // The source keeps everything, also its place in the session.
    expect(byId(source.id)).toEqual(source);
    expect(session(source.id)).toMatchObject({ armed: true, solo: true });
    expect(undoSteps()).toBe(steps + 1);
    expect(h.core.undo.undoLabel).toBe('Duplicate track');
    await h.run('undo');
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
  });

  it('changing the copy leaves the source as it was', async () => {
    const source = await dressedGuitar();
    const id = await copy('track.duplicate', { trackId: source.id });
    const effectId = byId(id).effects[0]!.id;
    await h.run('effect.set', { target: id, effectId, params: { threshold: -5 } });
    await h.run('clip.setGain', { clipId: byId(id).clips[0]!.id, db: 6 });
    expect(byId(source.id)).toEqual(source);
  });

  it('clips: false copies the sound alone', async () => {
    const source = await dressedGuitar();
    const made = byId(await copy('track.duplicate', { trackId: source.id, clips: false }));
    expect(made.clips).toEqual([]);
    expect(effects(made)).toEqual(effects(source));
  });

  it('counts on from the number in the name to the next free one', async () => {
    const guitar = track('GUITAR').id;
    const second = await copy('track.duplicate', { trackId: guitar });
    expect(byId(await copy('track.duplicate', { trackId: second })).name).toBe('GUITAR 3');
    expect(byId(await copy('track.duplicate', { trackId: guitar })).name).toBe('GUITAR 4');
    expect(names()).toEqual(['GUITAR', 'GUITAR 4', 'GUITAR 2', 'GUITAR 3', 'VOCALS', 'DRUMS']);
    // Written small it is still the same name; a year is part of a name, not its number.
    await h.run('track.rename', { trackId: track('GUITAR 3').id, name: 'Lead' });
    await h.run('track.rename', { trackId: track('GUITAR 4').id, name: 'LEAD 2' });
    expect(byId(await copy('track.duplicate', { trackId: track('Lead').id })).name).toBe('Lead 3');
    await h.run('track.rename', { trackId: track('Lead').id, name: 'Riff 1984' });
    const riff = byId(await copy('track.duplicate', { trackId: track('Riff 1984').id }));
    expect(riff.name).toBe('Riff 1984 2');
  });

  it('a drum track comes with its hits, each its own', async () => {
    const { id } = track('DRUMS');
    const { clipId } = await h.run('drums.addClip', { trackId: id, start: 0, length: 4 });
    await h.run('drums.addNotes', { clipId, notes: [{ beat: 0, drum: 'kick', velocity: 90 }] });
    const made = byId(await copy('track.duplicate', { trackId: id }));
    expect([made.name, made.kind, session(made.id).input]).toEqual(['DRUMS 2', 'drums', 'midi']);
    const [note] = (made.clips[0] as DrumClip).notes;
    expect(note).toMatchObject({ beat: 0, drum: 'kick', velocity: 90 });
    expect(note!.id).not.toBe((track('DRUMS').clips[0] as DrumClip).notes[0]!.id);
  });
});

describe('track.double', () => {
  it('a middle track: the two go apart, the new one is empty, armed and has the same sound', async () => {
    const guitar = track('GUITAR').id;
    await dressedGuitar();
    await h.run('track.setPan', { trackId: guitar, pan: 0.04 });
    const source = byId(guitar);
    const steps = undoSteps();
    const id = await copy('track.double', { trackId: guitar });
    expect(names()).toEqual(['GUITAR', 'GUITAR 2', 'VOCALS', 'DRUMS']);
    expect([byId(guitar).pan, byId(id).pan]).toEqual([-0.7, 0.7]);
    expect(sound(byId(id))).toEqual({ ...sound(source), pan: 0.7 });
    expect(effects(byId(id))).toEqual(effects(source));
    expect(byId(id).effects[0]!.id).not.toBe(source.effects[0]!.id);
    expect(byId(id).clips).toEqual([]);
    expect(session(id)).toMatchObject({ input: 'in2', armed: true, mute: false, solo: false });
    expect(session(guitar).armed).toBe(false);
    expect(undoSteps()).toBe(steps + 1);
    expect(h.core.undo.undoLabel).toBe('Double track');
    await h.run('undo');
    expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
    expect(byId(guitar)).toEqual(source);
  });

  it('a track off the middle stays there, and the new one mirrors it', async () => {
    const guitar = track('GUITAR').id;
    for (const pan of [0.05, -0.4]) {
      await h.run('track.setPan', { trackId: guitar, pan });
      const id = await copy('track.double', { trackId: guitar });
      expect([byId(guitar).pan, byId(id).pan]).toEqual([pan, -pan]);
    }
  });

  it('refuses a drum track in plain words', async () => {
    await expect(h.run('track.double', { trackId: track('DRUMS').id })).rejects.toThrow(
      'DRUMS is a drum track: only an audio track can be doubled',
    );
  });
});

it('neither runs while a take records, nor for a track that is not there', async () => {
  const trackId = track('GUITAR').id;
  for (const name of ['track.duplicate', 'track.double']) {
    await expect(h.run(name, { trackId: 'nope' })).rejects.toThrow('No track nope');
    const spy = vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    await expect(h.run(name, { trackId })).rejects.toThrow(/^Stop recording first$/);
    spy.mockRestore();
  }
  expect(names()).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
});
