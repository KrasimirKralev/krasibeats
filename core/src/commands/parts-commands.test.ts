// drums.fromTrack, bass.fromTrack, bass.notes, bass.write through Core.execute, with hand-made
// hearing behind the seam (core/src/music/hearing.ts): targets, replace, takes, undo, files.
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAudioClip, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { buildListen } from '../../test/listen-builders.ts';
import type { BarSpec } from '../../test/listen-builders.ts';
import { cents, midiHz, yinPitch } from '../../test/pitch.ts';
import type { ListenRequest } from '../audio/listen.ts';
import type { BassNote, BassNotesFile } from '../audio/parts-types.ts';
import { fileExists, readWavFrames, readWavInfo } from '../audio/wav.ts';
import { UserError } from '../errors.ts';
import { useHearing } from '../music/hearing.ts';
import type { AudioClip, DrumClip, Track } from '../model/types.ts';

/** 16 bars at 120 bpm: riff (E, A, G, E→B), a two-bar break (bars 9-10), loud, then quiet. */
const SPECS: BarSpec[] = [
  ...Array.from({ length: 4 }, () => ({ level: 'medium' as const, root: 40 })),
  { level: 'medium', root: 45 },
  { level: 'medium', root: 45 },
  { level: 'medium', root: 43 },
  { level: 'medium', root: 40, changes: [[2, 47]] },
  { level: 'pause', root: null },
  { level: 'pause', root: null },
  { level: 'loud', root: 40 },
  { level: 'loud', root: 40 },
  { level: 'loud', root: 43 },
  { level: 'loud', root: 45 },
  { level: 'quiet', root: 40 },
  { level: 'quiet', root: 40 },
];
const LEVEL_AT = (bar: number) => (SPECS[bar]!.level === 'pause' ? 'silent' : SPECS[bar]!.level);

/** What the hearing would say about the requested stretch of the 16 bars. */
function heard(request: ListenRequest, tuningCents = 0) {
  const from = Math.floor((request.start ?? 0) / 4);
  const to = Math.ceil((request.end ?? 64) / 4);
  const specs = SPECS.slice(from, to);
  const sections: { start: number; end: number; level: 'silent' | 'quiet' | 'medium' | 'loud' }[] =
    [];
  specs.forEach((_, i) => {
    const level = LEVEL_AT(from + i);
    const last = sections[sections.length - 1];
    if (last && last.level === level) last.end += 4;
    else sections.push({ start: (from + i) * 4, end: (from + i + 1) * 4, level });
  });
  const { riff, ...data } = buildListen(specs, { firstBeat: from * 4, sections, tuningCents });
  // Note by note only when it was asked for, as the hearing does.
  return { text: 'made', data: request.riff ? { ...data, riff } : data };
}

let h: Harness;
let requests: ListenRequest[] = [];
let clock = new Date(2026, 11, 21, 3, 0, 0).getTime();
const song = () => h.core.song;
const track = (name: string) => song().tracks.find((t) => t.name === name) as Track;
const clipOf = (id: string) =>
  song()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id)!;
const undoDepth = () => h.core.undo.history().undo.length;

beforeAll(async () => {
  h = await startHarness({ now: () => clock });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  requests = [];
  useHearing(async (request) => {
    requests.push(request);
    return heard(request);
  });
  await h.run('song.new', { name: 'Parts' });
  const file = await h.wav('guitar.wav', 32);
  await addAudioClip(h, track('GUITAR').id, 0, 64, file);
});
afterEach(() => {
  useHearing(null);
  vi.restoreAllMocks();
});

describe('drums.fromTrack', () => {
  it('writes one drum clip over the span played, in one undo step, and says what it did', async () => {
    const before = undoDepth();
    const r = await h.run<{ trackId: string; clipId: string; notes: number; summary: string }>(
      'drums.fromTrack',
      { sourceTrackId: track('GUITAR').id },
    );
    expect(requests).toEqual([
      expect.objectContaining({ trackId: track('GUITAR').id, songDir: h.core.songDir }),
    ]);
    expect(r.trackId).toBe(track('DRUMS').id);
    const clip = clipOf(r.clipId) as DrumClip;
    expect([clip.kind, clip.start, clip.length]).toEqual(['drums', 0, 64]);
    expect(clip.notes).toHaveLength(r.notes);
    expect(clip.notes.filter((n) => n.beat >= 32 && n.beat < 40)).toEqual([]);
    expect(r.summary).toBe(
      `Drums for bars 1-16 after GUITAR (follow): ${r.notes} hits, rests in bars 9-10, ` +
        'a fill before bar 15.',
    );
    expect(undoDepth()).toBe(before + 1);
    expect(h.core.undo.undoLabel).toBe('Write drums');
    await h.run('undo');
    expect(track('DRUMS').clips).toEqual([]);
  });

  it('a span that does not start at the song start: hits from the clip start', async () => {
    const r = await h.run<{ clipId: string }>('drums.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      start: 40,
      end: 56,
      style: 'half-time',
      intensity: 3,
      fills: false,
    });
    expect(requests[0]).toMatchObject({ start: 40, end: 56 });
    const clip = clipOf(r.clipId) as DrumClip;
    expect([clip.start, clip.length]).toEqual([40, 16]);
    expect(clip.notes[0]!.beat).toBe(0);
    for (const n of clip.notes.filter((x) => x.drum === 'snare')) expect(n.beat % 4).toBe(2);
  });

  it('feel player: playing 30 ms ahead, the drums go with it, and the summary says so', async () => {
    // Every note lands 0.06 beat (30 ms at 120 bpm) before the beat.
    useHearing(async (request) => {
      const base = heard(request);
      const early = (beat: number) => Math.max(base.data.start, beat - 0.06);
      return {
        ...base,
        data: {
          ...base.data,
          onsets: base.data.onsets.map((o) => ({ ...o, beat: early(o.beat) })),
        },
      };
    });
    const written = async (extra: object) => {
      const r = await h.run<{ clipId: string; summary: string }>('drums.fromTrack', {
        sourceTrackId: track('GUITAR').id,
        fills: false,
        replace: true,
        ...extra,
      });
      return { summary: r.summary, notes: (clipOf(r.clipId) as DrumClip).notes };
    };
    const at = (notes: DrumClip['notes'], drum: string, beat: number) =>
      notes.some((n) => n.drum === drum && Math.abs(n.beat - beat) < 1e-9);
    const grid = await written({});
    expect(at(grid.notes, 'kick', 5.5)).toBe(true);
    expect(at(grid.notes, 'kick', 5.44)).toBe(false);
    expect(grid.summary).toMatch(/^Drums for bars 1-16 after GUITAR \(follow\): /);
    const onPlaying = await written({ feel: 'player' });
    expect(at(onPlaying.notes, 'kick', 5.44)).toBe(true);
    expect(at(onPlaying.notes, 'kick', 5.5)).toBe(false);
    const snares = onPlaying.notes.filter((n) => n.drum === 'snare').map((n) => n.beat % 4);
    expect(snares.length).toBeGreaterThan(10);
    for (const b of snares) expect([0.94, 2.94].some((t) => Math.abs(b - t) < 0.02)).toBe(true);
    expect(onPlaying.summary).toMatch(
      /^Drums for bars 1-16 after GUITAR \(follow, on the playing\): /,
    );
    await expect(
      h.run('drums.fromTrack', { sourceTrackId: track('GUITAR').id, feel: 'wild' }),
    ).rejects.toThrow(/must be one of grid, player/);
  });

  it('adds a DRUMS track in the same undo step when there is none', async () => {
    await h.run('track.remove', { trackId: track('DRUMS').id });
    const before = undoDepth();
    const r = await h.run<{ trackId: string }>('drums.fromTrack', {
      sourceTrackId: track('GUITAR').id,
    });
    expect(track('DRUMS').id).toBe(r.trackId);
    expect(undoDepth()).toBe(before + 1);
    await h.run('undo');
    expect(song().tracks.some((t) => t.kind === 'drums')).toBe(false);
  });

  it('refuses a span that holds clips unless replace, then cuts them out in the same step', async () => {
    const { clipId: old } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: track('DRUMS').id,
      start: 8,
      length: 8,
    });
    await expect(h.run('drums.fromTrack', { sourceTrackId: track('GUITAR').id })).rejects.toThrow(
      'DRUMS already has clips in bars 3-4. Pass replace: true to write over them',
    );
    const before = undoDepth();
    const r = await h.run<{ clipId: string }>('drums.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      replace: true,
    });
    expect(track('DRUMS').clips.map((c) => c.id)).toEqual([r.clipId]);
    expect(undoDepth()).toBe(before + 1);
    await h.run('undo');
    expect(track('DRUMS').clips.map((c) => c.id)).toEqual([old]);
  });

  it('plain errors: wrong tracks, no recording, while recording, and no hearing yet', async () => {
    const guitar = track('GUITAR').id;
    await expect(h.run('drums.fromTrack', { sourceTrackId: track('DRUMS').id })).rejects.toThrow(
      'Track DRUMS is not an audio track',
    );
    await expect(h.run('drums.fromTrack', { sourceTrackId: track('VOCALS').id })).rejects.toThrow(
      'Track VOCALS has no recording to follow',
    );
    await expect(
      h.run('drums.fromTrack', { sourceTrackId: guitar, targetTrackId: track('VOCALS').id }),
    ).rejects.toThrow('Track VOCALS is not a drum track');
    await expect(
      h.run('drums.fromTrack', { sourceTrackId: guitar, style: 'blast' }),
    ).rejects.toThrow(/must be one of follow, half-time, driving/);
    await expect(h.run('drums.fromTrack', { sourceTrackId: guitar, intensity: 4 })).rejects.toThrow(
      /between 1 and 3/,
    );
    // A hearing that breaks says so plainly; its own plain errors reach the player as they are.
    useHearing(async () => {
      throw new Error('worker exited with code 1');
    });
    await expect(h.run('drums.fromTrack', { sourceTrackId: guitar })).rejects.toThrow(
      'Could not listen to GUITAR',
    );
    useHearing(async () => {
      throw new UserError('GUITAR plays nothing in bars 1-16');
    });
    await expect(h.run('bass.fromTrack', { sourceTrackId: guitar })).rejects.toThrow(
      'GUITAR plays nothing in bars 1-16',
    );
    vi.spyOn(h.core.recorder, 'isRecording', 'get').mockReturnValue(true);
    for (const name of ['drums.fromTrack', 'bass.fromTrack']) {
      await expect(h.run(name, { sourceTrackId: guitar })).rejects.toThrow('Stop recording first');
    }
    await expect(
      h.run('bass.write', { notes: [{ beat: 0, length: 1, midi: 28 }], start: 0 }),
    ).rejects.toThrow('Stop recording first');
  });
});

describe('bass.fromTrack', () => {
  it('renders the bass to audio/ with its notes beside it, on a new BASS track, one undo step', async () => {
    const before = undoDepth();
    const r = await h.run<{
      trackId: string;
      clipId: string;
      file: string;
      notes: number;
      summary: string;
    }>('bass.fromTrack', { sourceTrackId: track('GUITAR').id });
    expect(song().tracks.map((t) => t.name)).toEqual(['GUITAR', 'BASS', 'VOCALS', 'DRUMS']);
    expect(r.trackId).toBe(track('BASS').id);
    expect(r.file).toMatch(/^audio\/bass-20261221-030000\.wav$/);
    const clip = clipOf(r.clipId) as AudioClip;
    expect(clip).toMatchObject({ kind: 'audio', start: 0, length: 64, activeTake: 0 });
    expect(clip.takes.map((t) => [t.file, t.offset])).toEqual([[r.file, 0]]);
    const wav = join(h.core.songDir, r.file);
    const notes = JSON.parse(await readFile(`${wav}.notes.json`, 'utf8')) as BassNotesFile;
    expect(notes).toMatchObject({
      format: 'krasibeats-bass-notes',
      version: 1,
      tempo: 120,
      sound: 'both',
    });
    // No `transpose`: it was not asked for, so the next reading may choose the octave too.
    expect(notes.source).toEqual({
      ...{ trackId: track('GUITAR').id, style: 'bassist', feel: 'player' },
    });
    expect(requests).toEqual([expect.objectContaining({ riff: true })]);
    expect(notes.notes).toHaveLength(r.notes);
    expect(notes.notes.filter((n) => n.beat + n.length > 32 && n.beat < 40)).toEqual([]);
    expect((await readWavInfo(wav)).frames).toBe(64 * 0.5 * 48000);
    expect(r.summary).toMatch(
      new RegExp(
        `^Bass for bars 1-16 after GUITAR \\(bassist, both\\): ${r.notes} notes [A-G]#?\\d to [A-G]#?\\d, ` +
          'rests in bars 9-10, at the level of GUITAR( \\(clip gain -\\d+(\\.\\d)? dB\\))?\\.$',
      ),
    );
    expect(undoDepth()).toBe(before + 1);
    expect(h.core.undo.undoLabel).toBe('Write bass');
    // Undo leaves no clip and no track; the file stays, so redo finds it again.
    await h.run('undo');
    expect(song().tracks.map((t) => t.name)).toEqual(['GUITAR', 'VOCALS', 'DRUMS']);
    expect(await fileExists(wav)).toBe(true);
    await h.run('redo');
    expect((clipOf(r.clipId) as AudioClip).takes[0]!.file).toBe(r.file);
  });

  it('the same span again is a new take of the written clip (and never overwrites a file)', async () => {
    const first = await h.run<{ clipId: string; file: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
    });
    const second = await h.run<{ clipId: string; file: string; summary: string }>(
      'bass.fromTrack',
      { sourceTrackId: track('GUITAR').id, style: 'roots', sound: 'fuzz' },
    );
    expect(second.clipId).toBe(first.clipId);
    expect(second.file).toBe(first.file.replace('.wav', '-2.wav'));
    const clip = clipOf(first.clipId) as AudioClip;
    expect(clip.takes.map((t) => t.file)).toEqual([first.file, second.file]);
    expect(clip.activeTake).toBe(1);
    expect(second.summary).toContain('as a new take');
    expect(track('BASS').clips).toHaveLength(1);
  });

  it('is a new take also where the clip lies between two thousandths of a beat', async () => {
    // The hearing gives its span to a thousandth.
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    useHearing(async (request) => {
      const { data, text } = heard(request);
      return { text, data: { ...data, start: r3(request.start ?? 0), end: r3(request.end ?? 64) } };
    });
    const { clipId } = await h.run<{ clipId: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
    });
    await h.run('song.setTempo', { bpm: 100 });
    const clip = () => clipOf(clipId) as AudioClip;
    expect(clip().length).toBeCloseTo(53.3333, 3);
    // As the window asks for another way.
    const again = await h.run<{ clipId: string; summary: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      targetTrackId: track('BASS').id,
      ...{ start: 0, end: clip().length, style: 'riff' },
    });
    expect(again.clipId).toBe(clipId);
    expect(clip().takes).toHaveLength(2);
  });

  it('adds nothing when the same reading gives the same notes', async () => {
    const make = (more = {}) =>
      h.run<{ clipId: string; file: string; summary: string }>('bass.fromTrack', {
        ...{ sourceTrackId: track('GUITAR').id, ...more },
      });
    const { clipId, file } = await make();
    const before = undoDepth();
    const same = await make();
    expect(same).toMatchObject({
      ...{ clipId, file, summary: 'Nothing new in GUITAR: the bass stays as it is.' },
    });
    expect(undoDepth()).toBe(before);
    const takes = () => (clipOf(clipId) as AudioClip).takes.length;
    expect(takes()).toBe(1);
    // Another sound, another way, and the way back from notes changed by hand are all something new.
    await make({ sound: 'pick' });
    await make({ sound: 'pick', style: 'riff' });
    expect(takes()).toBe(3);
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    await h.run('bass.write', { clipId, notes: notes.slice(1) });
    await make({ sound: 'pick', style: 'riff' });
    expect(takes()).toBe(5);
    // The sound of the take is gone from the folder: the same bass again brings it back.
    const last = (clipOf(clipId) as AudioClip).takes.at(-1)!.file;
    await unlink(join(h.core.songDir, last));
    expect((await make({ sound: 'pick', style: 'riff' })).file).not.toBe(last);
    expect(takes()).toBe(6);
  });

  it('writes nothing over another take than the one the notes were made from', async () => {
    const { clipId } = await h.run<{ clipId: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
    });
    const clip = () => clipOf(clipId) as AudioClip;
    const { id: takeId } = clip().takes[0]!;
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    await h.run('bass.write', { clipId, takeId, notes: notes.slice(1) });
    const before = undoDepth();
    await expect(h.run('bass.write', { clipId, takeId, notes })).rejects.toThrow(
      'This bass plays another take by now: look at its notes again',
    );
    expect(clip().takes).toHaveLength(2);
    expect(undoDepth()).toBe(before);
  });

  it('says how many notes the bass does not have where they were asked for', async () => {
    const asked = (transpose: number) =>
      h.run<{ notes: number; summary: string }>('bass.fromTrack', {
        ...{ sourceTrackId: track('GUITAR').id, style: 'riff', transpose },
      });
    expect((await asked(0)).summary).not.toContain('octave');
    const low = await asked(-36);
    expect(low.summary).toContain(
      `, ${low.notes} of them in another octave than asked for (a bass has A0 to G4)`,
    );
  });

  it('refuses to write over existing clips on the BASS track unless replace', async () => {
    const { trackId } = await h.run<{ trackId: string }>('track.add', {
      kind: 'audio',
      name: 'Bass',
    });
    await addAudioClip(h, trackId, 4, 4, 'audio/guitar.wav');
    await expect(h.run('bass.fromTrack', { sourceTrackId: track('GUITAR').id })).rejects.toThrow(
      'Bass already has clips in bar 2. Pass replace: true to write over them',
    );
    await expect(
      h.run('bass.fromTrack', {
        sourceTrackId: track('GUITAR').id,
        targetTrackId: track('GUITAR').id,
      }),
    ).rejects.toThrow('The bass cannot go on the track it listens to');
    const r = await h.run<{ trackId: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      replace: true,
    });
    expect(r.trackId).toBe(trackId);
    expect(track('Bass').clips).toHaveLength(1);
  });

  it('round trip: each note of the notes file starts and sounds in the WAV where it says', async () => {
    const r = await h.run<{ file: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      style: 'follow',
      sound: 'pluck',
    });
    const path = join(h.core.songDir, r.file);
    const { notes } = JSON.parse(await readFile(`${path}.notes.json`, 'utf8')) as BassNotesFile;
    const info = await readWavInfo(path);
    const [x] = await readWavFrames(path, info, 0, info.frames);
    const frame = (beat: number) => Math.round(beat * 0.5 * 48000);
    expect(notes.length).toBeGreaterThan(10);
    for (const n of notes) {
      const a = frame(n.beat);
      expect(x![a]).toBe(0);
      expect(x![a + 1]).not.toBe(0);
      if (a > 0) expect(x![a - 1]).toBe(0);
      const hz = yinPitch(x!, 48000, a + 1440, frame(n.length) - 2400)!;
      expect(Math.abs(cents(hz, midiHz(n.midi)))).toBeLessThan(5);
    }
  });
});

describe('bass.notes and bass.write', () => {
  const written = async () =>
    h.run<{ clipId: string; file: string; trackId: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      style: 'roots',
      sound: 'pluck',
      transpose: -24,
      feel: 'grid',
    });

  it('bass.notes reads them back; a trimmed start moves them; other clips are refused', async () => {
    const { clipId, file } = await written();
    const path = join(h.core.songDir, file);
    const onDisk = (JSON.parse(await readFile(`${path}.notes.json`, 'utf8')) as BassNotesFile)
      .notes;
    const read = await h.run<{ notes: BassNote[]; sound: string; tempo: number }>('bass.notes', {
      clipId,
    });
    expect(read).toEqual({
      notes: onDisk,
      sound: 'pluck',
      tempo: 120,
      // What the window shows as chosen when it opens the notes again.
      source: { trackId: track('GUITAR').id, style: 'roots', transpose: -24, feel: 'grid' },
    });
    await h.run('clip.trim', { clipId, edge: 'start', to: 4 });
    const trimmed = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    expect(trimmed.notes).toEqual(
      onDisk.filter((n) => n.beat >= 4).map((n) => ({ ...n, beat: n.beat - 4 })),
    );
    const guitar = track('GUITAR').clips[0]!.id;
    await expect(h.run('bass.notes', { clipId: guitar })).rejects.toThrow(
      'This clip was not written by the bass writer',
    );
    const { clipId: drums } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: track('DRUMS').id,
      start: 0,
      length: 4,
    });
    await expect(h.run('bass.notes', { clipId: drums })).rejects.toThrow(
      'This clip was not written by the bass writer',
    );
  });

  it('bass.write with clipId: changed notes become a new take, in one undo step', async () => {
    const { clipId } = await written();
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    const changed = notes.map((n, i) => (i === 0 ? { ...n, midi: n.midi + 2 } : n));
    const before = undoDepth();
    const r = await h.run<{ clipId: string; file: string; notes: number }>('bass.write', {
      clipId,
      notes: changed,
    });
    expect(r.clipId).toBe(clipId);
    expect(undoDepth()).toBe(before + 1);
    expect(h.core.undo.undoLabel).toBe('Change bass');
    const clip = clipOf(clipId) as AudioClip;
    expect([clip.takes.length, clip.activeTake]).toEqual([2, 1]);
    const back = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    expect(back.notes[0]!.midi).toBe(notes[0]!.midi + 2);
    await expect(h.run('bass.write', { clipId, notes: changed, start: 3 })).rejects.toThrow(
      "With clipId the new take plays from the clip's start (beat 0); leave start out",
    );
    await expect(
      h.run('bass.write', { clipId, notes: [{ beat: 64, length: 1, midi: 28 }] }),
    ).rejects.toThrow("A note at beat 64 starts after the clip's end (64 beats)");
    const guitar = track('GUITAR').clips[0]!.id;
    await expect(h.run('bass.write', { clipId: guitar, notes: changed })).rejects.toThrow(
      'This clip was not written by the bass writer',
    );
  });

  it('bass.write without clipId: a new clip of whole bars at start; one voice in the file', async () => {
    const r = await h.run<{ trackId: string; clipId: string; file: string; notes: number }>(
      'bass.write',
      {
        start: 16,
        notes: [
          { beat: 0, length: 2, midi: 28 },
          { beat: 1, length: 1, midi: 31 },
          { beat: 1, length: 1, midi: 33 },
          { beat: 4.5, length: 0.5, midi: 35, velocity: 60 },
        ],
      },
    );
    expect(r.trackId).toBe(track('BASS').id);
    const clip = clipOf(r.clipId) as AudioClip;
    expect([clip.start, clip.length]).toEqual([16, 8]);
    const path = join(h.core.songDir, r.file);
    const file = JSON.parse(await readFile(`${path}.notes.json`, 'utf8')) as BassNotesFile;
    expect(file.notes).toEqual([
      { beat: 0, length: 1, midi: 28 },
      { beat: 1, length: 1, midi: 33 },
      { beat: 4.5, length: 0.5, midi: 35, velocity: 60 },
    ]);
    expect(r.notes).toBe(3);
    await expect(
      h.run('bass.write', { start: 20, notes: [{ beat: 0, length: 1, midi: 28 }] }),
    ).rejects.toThrow(
      'BASS already has clips in bar 6: pass the clipId of a written bass to rewrite it as a new take',
    );
    await expect(
      h.run('bass.write', { notes: [{ beat: 0, length: 1, midi: 28 }] }),
    ).rejects.toThrow('Give start (or the clipId of a written bass)');
    await expect(
      h.run('bass.write', { start: 0, notes: [{ beat: 0, length: 1, midi: 20 }] }),
    ).rejects.toThrow(/midi must be between 21 and 67/);
  });
});

describe('bass.notes after hand edits round-trips into bass.write', () => {
  const four = [
    { beat: 0, length: 4, midi: 28 },
    { beat: 4, length: 4, midi: 31 },
  ];

  it('a note still sounding after a split or a left trim is kept from beat 0', async () => {
    const { clipId } = await h.run<{ clipId: string }>('bass.write', { start: 0, notes: four });
    const { created } = await h.run<{ created: string[] }>('clip.split', {
      at: 2,
      clipIds: [clipId],
    });
    const right = created[0]!;
    const remaining = [
      { beat: 0, length: 2, midi: 28 },
      { beat: 2, length: 4, midi: 31 },
    ];
    expect((await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: right })).notes).toEqual(
      remaining,
    );
    const { clipId: other } = await h.run<{ clipId: string }>('bass.write', {
      start: 16,
      notes: four,
    });
    await h.run('clip.trim', { clipId: other, edge: 'start', to: 18 });
    const read = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: other });
    expect(read.notes).toEqual(remaining);
    // Rewriting the trimmed clip keeps the note still heard.
    await h.run('bass.write', { clipId: other, notes: read.notes });
    expect((await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: other })).notes).toEqual(
      remaining,
    );
  });

  it('no note under 1/64 beat is read or written, so the round trip is never refused', async () => {
    const close = await h.run<{ clipId: string; file: string; notes: number }>('bass.write', {
      start: 0,
      notes: [
        { beat: 0, length: 1, midi: 28 },
        { beat: 0.01, length: 1, midi: 31 },
      ],
    });
    expect(close.notes).toBe(1);
    const file = JSON.parse(
      await readFile(`${join(h.core.songDir, close.file)}.notes.json`, 'utf8'),
    ) as BassNotesFile;
    expect(file.notes).toEqual([{ beat: 0.01, length: 1, midi: 31 }]);

    const { clipId } = await h.run<{ clipId: string }>('bass.write', { start: 16, notes: four });
    await h.run('clip.trim', { clipId, edge: 'end', to: 20.01 });
    const read = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    expect(read.notes).toEqual([{ beat: 0, length: 4, midi: 28 }]);
    await expect(h.run('bass.write', { clipId, notes: read.notes })).resolves.toBeTruthy();
  });
});

describe('the bass plays at the guitar tuning (never at A440 beside a guitar tuned off it)', () => {
  const tunedTo = (cents: number) =>
    useHearing(async (request) => {
      requests.push(request);
      return heard(request, cents);
    });
  const notesFile = async (file: string) =>
    JSON.parse(await readFile(join(h.core.songDir, `${file}.notes.json`), 'utf8')) as BassNotesFile;
  /** How far each of the first notes of a written bass WAV sounds from A = 440, in cents. */
  const centsOff = async (file: string) => {
    const path = join(h.core.songDir, file);
    const { notes } = await notesFile(file);
    const info = await readWavInfo(path);
    const [x] = await readWavFrames(path, info, 0, info.frames);
    const frame = (beat: number) => Math.round(beat * 0.5 * 48000);
    return notes.slice(0, 8).map((n) => {
      const hz = yinPitch(x!, 48000, frame(n.beat) + 1440, frame(n.length) - 2400)!;
      return cents(hz, midiHz(n.midi));
    });
  };

  for (const [tuning, words] of [
    [17, 'the bass is tuned 17 cents sharp, like the guitar'],
    [-33, 'the bass is tuned 33 cents flat, like the guitar'],
  ] as const) {
    it(`a guitar ${tuning} cents off A440 gets a bass ${tuning} cents off, every note`, async () => {
      tunedTo(tuning);
      const r = await h.run<{ file: string; summary: string }>('bass.fromTrack', {
        sourceTrackId: track('GUITAR').id,
        style: 'roots',
        sound: 'pluck',
      });
      const off = await centsOff(r.file);
      expect(off.length).toBe(8);
      for (const c of off) expect(Math.abs(c - tuning)).toBeLessThan(5);
      expect((await notesFile(r.file)).tuningCents).toBe(tuning);
      expect(r.summary).toContain(words);
      expect(r.summary).not.toContain('A440');
    });
  }

  it('under 10 cents off the summary says nothing of tuning; the render still follows it', async () => {
    tunedTo(6);
    const r = await h.run<{ file: string; summary: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      style: 'roots',
      sound: 'pluck',
    });
    expect(r.summary).not.toMatch(/cents|tuned/);
    expect((await notesFile(r.file)).tuningCents).toBe(6);
  });

  it('bass.write on a written clip keeps its tuning; a new clip takes the track bass tuning', async () => {
    tunedTo(-33);
    const { clipId } = await h.run<{ clipId: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      style: 'roots',
      sound: 'pluck',
    });
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    const changed = notes.map((n, i) => (i === 1 ? { ...n, midi: n.midi + 5 } : n));
    const take = await h.run<{ file: string }>('bass.write', { clipId, notes: changed });
    expect((await notesFile(take.file)).tuningCents).toBe(-33);
    for (const c of await centsOff(take.file)) expect(Math.abs(c + 33)).toBeLessThan(5);
    // A new clip further on, on the same BASS track: in tune with the bass already there.
    await h.run('clip.trim', { clipId, edge: 'end', to: 32 });
    const added = await h.run<{ file: string }>('bass.write', {
      start: 48,
      sound: 'pluck',
      notes: [{ beat: 0, length: 2, midi: 33 }],
    });
    expect((await notesFile(added.file)).tuningCents).toBe(-33);
    for (const c of await centsOff(added.file)) expect(Math.abs(c + 33)).toBeLessThan(5);
  });

  it('a notes file without tuningCents reads as A440 (0 cents)', async () => {
    tunedTo(17);
    const { clipId, file } = await h.run<{ clipId: string; file: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      style: 'roots',
      sound: 'pluck',
    });
    const path = join(h.core.songDir, `${file}.notes.json`);
    const { tuningCents: _dropped, ...old } = await notesFile(file);
    await writeFile(path, JSON.stringify(old));
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId });
    const take = await h.run<{ file: string }>('bass.write', { clipId, notes });
    expect((await notesFile(take.file)).tuningCents ?? 0).toBe(0);
    for (const c of await centsOff(take.file)) expect(Math.abs(c)).toBeLessThan(5);
    // A value that is not a number of cents is damage, not a tuning.
    await writeFile(path, JSON.stringify({ ...old, tuningCents: 'sharp' }));
    await h.run('clip.setTake', { clipId, take: 0 });
    await expect(h.run('bass.notes', { clipId })).rejects.toThrow('is damaged');
    // The WAV without its notes: it was written by the program, and its name still says so.
    await unlink(path);
    await expect(h.run('bass.notes', { clipId })).rejects.toThrow(
      'The notes of this bass are missing. Make the bass again',
    );
  });
});

describe('the bass sits at the level of the guitar it follows', () => {
  /** The hearing with every played bar at `db` (the two quiet bars at `quiet`), the rest silent. */
  const levelled = (db: number, quiet = db) =>
    useHearing(async (request) => {
      const r = heard(request);
      for (const bar of r.data.bars) {
        if (bar.level !== 'silent') bar.levelDb = bar.level === 'quiet' ? quiet : db;
      }
      return r;
    });
  /** RMS of a written bass over its sounding notes, read back from the WAV (dBFS). */
  const notesRms = async (file: string) => {
    const path = join(h.core.songDir, file);
    const { notes } = JSON.parse(await readFile(`${path}.notes.json`, 'utf8')) as BassNotesFile;
    const info = await readWavInfo(path);
    const [x] = await readWavFrames(path, info, 0, info.frames);
    const frame = (beat: number) => Math.round(beat * 0.5 * 48000);
    let sum = 0;
    let count = 0;
    notes.forEach((n, i) => {
      const next = notes[i + 1];
      const end = Math.min(frame(n.beat + n.length), next ? frame(next.beat) : Infinity);
      for (let k = frame(n.beat); k < end; k++) sum += x![k]! ** 2;
      count += Math.max(0, end - frame(n.beat));
    });
    return 10 * Math.log10(sum / count);
  };
  const write = () =>
    h.run<{ clipId: string; file: string; summary: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
    });

  it('its clip gain puts it at the loud end of the playing plus the track fader, the fader stays 0', async () => {
    // A real take: about -15 dBFS while playing, fader -8.6, so about -23.6 in the mix; the bass
    // a decibel over it, as it was picked by ear.
    levelled(-15, -40);
    await h.run('track.setVolume', { trackId: track('GUITAR').id, db: -8.6 });
    const r = await write();
    const clip = clipOf(r.clipId) as AudioClip;
    const inMix = (await notesRms(r.file)) + clip.gain;
    expect(Math.abs(inMix - -22.6)).toBeLessThan(0.3);
    expect(clip.gain).toBeLessThanOrEqual(-3);
    expect(Math.round(clip.gain * 10) / 10).toBe(clip.gain);
    expect(track('BASS').volume).toBe(0);
    expect(r.summary).toContain(`, at the level of GUITAR (clip gain ${clip.gain} dB).`);
    // Not on a new track: the summary says nothing of one.
    expect(r.summary).not.toContain('new track');
  });

  it('a very quiet guitar clamps the gain at -30 dB', async () => {
    levelled(-60);
    await h.run('track.setVolume', { trackId: track('GUITAR').id, db: -10 });
    const r = await write();
    expect((clipOf(r.clipId) as AudioClip).gain).toBe(-30);
    // Clamped: the bass is louder than the guitar, so the summary makes no claim.
    expect(r.summary).not.toContain('level');
    expect(r.summary).not.toContain('clip gain');
  });

  it('beside a loud guitar the bass goes over its file by what the file has left, and says its level', async () => {
    // As loud as a distorted guitar is recorded: at the most 0 dB it sat under that guitar.
    levelled(-14.7);
    const r = await write();
    const clip = clipOf(r.clipId) as AudioClip;
    expect(clip.gain).toBeGreaterThan(0);
    expect(Math.abs((await notesRms(r.file)) + clip.gain - -13.7)).toBeLessThan(0.3);
    expect(r.summary).toContain(', at the level of GUITAR.');
  });

  it('a hot guitar never makes the bass clip (gain 4, no level words)', async () => {
    levelled(-3);
    await h.run('track.setVolume', { trackId: track('GUITAR').id, db: 6 });
    const r = await write();
    expect((clipOf(r.clipId) as AudioClip).gain).toBe(4);
    // Held at 4 dB the bass sits under the guitar: no claim of its level.
    expect(r.summary).not.toContain('level');
    expect(r.summary).not.toContain('clip gain');
  });

  it('a new take keeps the clip gain; a new clip takes the nearest written bass gain, else -9', async () => {
    levelled(-15);
    const free = await h.run<{ clipId: string }>('bass.write', {
      start: 0,
      notes: [{ beat: 0, length: 2, midi: 28 }],
    });
    expect((clipOf(free.clipId) as AudioClip).gain).toBe(-9);
    await h.run('undo');
    const r = await write();
    await h.run('clip.setGain', { clipId: r.clipId, db: -4 });
    const again = await write();
    expect(again.clipId).toBe(r.clipId);
    expect(again.summary).not.toContain('level');
    expect((clipOf(r.clipId) as AudioClip).gain).toBe(-4);
    const { notes } = await h.run<{ notes: BassNote[] }>('bass.notes', { clipId: r.clipId });
    await h.run('bass.write', { clipId: r.clipId, notes });
    expect((clipOf(r.clipId) as AudioClip).gain).toBe(-4);
    await h.run('clip.trim', { clipId: r.clipId, edge: 'end', to: 32 });
    const added = await h.run<{ clipId: string }>('bass.write', {
      start: 48,
      notes: [{ beat: 0, length: 2, midi: 33 }],
    });
    expect((clipOf(added.clipId) as AudioClip).gain).toBe(-4);
  });
});

describe('newTrack: a part beside what was played, never over it', () => {
  const songJson = () => JSON.stringify(h.core.song);

  it('drums go on DRUMS 2 right below DRUMS; the played clip is untouched; one undo restores all', async () => {
    const { clipId: played } = await h.run<{ clipId: string }>('drums.addClip', {
      trackId: track('DRUMS').id,
      start: 8,
      length: 8,
    });
    await h.run('drums.addNotes', {
      clipId: played,
      notes: [{ beat: 0.01, drum: 'kick', velocity: 77 }],
    });
    const before = songJson();
    const playedTrack = JSON.stringify(track('DRUMS'));
    const depth = undoDepth();
    const r = await h.run<{ trackId: string; clipId: string; summary: string }>('drums.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      newTrack: true,
    });
    const names = song().tracks.map((t) => t.name);
    expect(names.indexOf('DRUMS 2')).toBe(names.indexOf('DRUMS') + 1);
    expect(track('DRUMS 2')).toMatchObject({ id: r.trackId, kind: 'drums' });
    expect(track('DRUMS 2').clips.map((c) => c.id)).toEqual([r.clipId]);
    expect(JSON.stringify(track('DRUMS'))).toBe(playedTrack);
    // The window shows the summary as its note: it says where the part went.
    expect(r.summary).toMatch(
      /^Drums for bars 1-16 after GUITAR \(follow\): .*, on a new track DRUMS 2\.$/,
    );
    expect(undoDepth()).toBe(depth + 1);
    await h.run('undo');
    expect(songJson()).toBe(before);
  });

  it('bass goes on BASS 2 right below the BASS track, or on a new BASS under the guitar', async () => {
    const fresh = await h.run<{ trackId: string; summary: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      newTrack: true,
    });
    expect(song().tracks.map((t) => t.name)).toEqual(['GUITAR', 'BASS', 'VOCALS', 'DRUMS']);
    expect(fresh.trackId).toBe(track('BASS').id);
    expect(fresh.summary).toMatch(/, on a new track BASS[,.;]/);
    const hisBass = JSON.stringify(track('BASS'));
    const before = songJson();
    const r = await h.run<{ trackId: string; summary: string }>('bass.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      newTrack: true,
    });
    expect(r.summary).toMatch(/, on a new track BASS 2[,.;]/);
    expect(song().tracks.map((t) => t.name)).toEqual([
      'GUITAR',
      'BASS',
      'BASS 2',
      'VOCALS',
      'DRUMS',
    ]);
    expect(r.trackId).toBe(track('BASS 2').id);
    expect(track('BASS 2').clips).toHaveLength(1);
    expect(JSON.stringify(track('BASS'))).toBe(hisBass);
    await h.run('undo');
    expect(songJson()).toBe(before);
  });

  it('each further new track goes below the last DRUMS n / BASS n, so they read in order', async () => {
    const make = (name: string) =>
      h.run<{ summary: string }>(name, { sourceTrackId: track('GUITAR').id, newTrack: true });
    for (let i = 0; i < 3; i += 1) await make('bass.fromTrack');
    for (let i = 0; i < 2; i += 1) await make('drums.fromTrack');
    expect(song().tracks.map((t) => t.name)).toEqual([
      'GUITAR',
      'BASS',
      'BASS 2',
      'BASS 3',
      'VOCALS',
      'DRUMS',
      'DRUMS 2',
      'DRUMS 3',
    ]);
  });

  it('a number left free by a deleted track is filled in its own place', async () => {
    const make = (name: string) =>
      h.run(name, { sourceTrackId: track('GUITAR').id, newTrack: true });
    for (let i = 0; i < 3; i += 1) await make('bass.fromTrack');
    for (let i = 0; i < 2; i += 1) await make('drums.fromTrack');
    const names = () => song().tracks.map((t) => t.name);
    const inOrder = names();
    // The middle one: the new DRUMS 2 goes between DRUMS and DRUMS 3, not below both.
    for (const name of ['BASS 2', 'DRUMS 2']) {
      await h.run('track.remove', { trackId: track(name).id });
    }
    await make('bass.fromTrack');
    await make('drums.fromTrack');
    expect(names()).toEqual(inOrder);
    // The first one: the new DRUMS goes above DRUMS 2.
    for (const name of ['BASS', 'DRUMS']) {
      await h.run('track.remove', { trackId: track(name).id });
    }
    await make('bass.fromTrack');
    await make('drums.fromTrack');
    expect(names()).toEqual(inOrder);
  });

  it('with no DRUMS n left (it was renamed) a new drum track still goes below the first drum track', async () => {
    await h.run('track.rename', { trackId: track('DRUMS').id, name: 'KIT' });
    await h.run('track.add', { kind: 'audio', name: 'KEYS' });
    const r = await h.run<{ summary: string }>('drums.fromTrack', {
      sourceTrackId: track('GUITAR').id,
      newTrack: true,
    });
    const names = song().tracks.map((t) => t.name);
    expect(names.indexOf('DRUMS')).toBe(names.indexOf('KIT') + 1);
    expect(r.summary).toContain(', on a new track DRUMS.');
  });

  it('newTrack with targetTrackId or with replace is a plain 400', async () => {
    const guitar = track('GUITAR').id;
    for (const name of ['drums.fromTrack', 'bass.fromTrack']) {
      const target = name === 'drums.fromTrack' ? track('DRUMS').id : track('VOCALS').id;
      await expect(
        h.run(name, { sourceTrackId: guitar, newTrack: true, targetTrackId: target }),
      ).rejects.toThrow('Give newTrack or targetTrackId, not both');
      await expect(
        h.run(name, { sourceTrackId: guitar, newTrack: true, replace: true }),
      ).rejects.toThrow('A new track has nothing to replace: leave replace out');
    }
  });
});

describe('the same click twice while the first still hears', () => {
  for (const [name, words] of [
    ['drums.fromTrack', 'These drums are already being written: wait a moment'],
    ['bass.fromTrack', 'This bass is already being written: wait a moment'],
  ] as const) {
    // Without this the second waits behind the first and hears again; then, with newTrack, a
    // second track gets the same part, and a written bass gets the same line as another take.
    for (const extra of [{}, { newTrack: true }]) {
      it(`${name} ${JSON.stringify(extra)}: the second is refused at once, one part lands`, async () => {
        let answer = () => {};
        const gate = new Promise<void>((resolve) => {
          answer = resolve;
        });
        useHearing(async (request) => {
          requests.push(request);
          await gate;
          return heard(request);
        });
        const depth = undoDepth();
        const args = { sourceTrackId: track('GUITAR').id, ...extra };
        const first = h.run<{ trackId: string; clipId: string }>(name, args);
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        // The same arguments in another order are still the same click.
        const second = h.run(name, Object.fromEntries(Object.entries(args).reverse())).then(
          () => 'written again',
          (error: Error) => error.message,
        );
        const atOnce = await Promise.race([
          second,
          new Promise((resolve) => setTimeout(resolve, 500, 'still waiting')),
        ]);
        answer();
        const { trackId, clipId } = await first;
        await second;
        expect(atOnce).toBe(words);
        expect(requests).toHaveLength(1);
        expect(undoDepth()).toBe(depth + 1);
        expect(
          song()
            .tracks.find((t) => t.id === trackId)!
            .clips.map((c) => c.id),
        ).toEqual([clipId]);
      });
    }
  }

  it('another stretch is another click, and a click that failed can be made again', async () => {
    const guitar = track('GUITAR').id;
    const both = await Promise.all([
      h.run<{ clipId: string }>('drums.fromTrack', { sourceTrackId: guitar, start: 0, end: 16 }),
      h.run<{ clipId: string }>('drums.fromTrack', { sourceTrackId: guitar, start: 16, end: 32 }),
    ]);
    expect(track('DRUMS').clips.map((c) => c.id)).toEqual(both.map((r) => r.clipId));
    useHearing(async () => {
      throw new UserError('GUITAR plays nothing in bars 1-16');
    });
    const args = { sourceTrackId: guitar, newTrack: true };
    await expect(h.run('drums.fromTrack', args)).rejects.toThrow('plays nothing');
    useHearing(async (request) => heard(request));
    const { summary } = await h.run<{ summary: string }>('drums.fromTrack', args);
    expect(summary).toContain('on a new track DRUMS 2');
  });
});

describe('bass.write refuses a bass longer than the hearing hears', () => {
  it('a note past 30 minutes, or one 100 000 beats long, is a plain 400 before anything renders', async () => {
    const audio = join(h.core.songDir, 'audio');
    const before = (await readdir(audio).catch(() => [])).filter((f) => f.startsWith('bass-'));
    for (const note of [
      { beat: 99999, length: 1, midi: 28 },
      { beat: 0, length: 100000, midi: 28 },
      // 30 minutes at 120 bpm is 3600 beats: a note ending at 3604 makes the clip longer.
      { beat: 3600, length: 4, midi: 28 },
    ]) {
      await expect(h.run('bass.write', { start: 0, notes: [note] })).rejects.toThrow(
        'That bass would be longer than 30 minutes: write it in parts',
      );
    }
    const after = (await readdir(audio).catch(() => [])).filter((f) => f.startsWith('bass-'));
    expect(after).toEqual(before);
  });
});

describe('a hearing from inside a queued command is bounded', () => {
  it('to 20 s, or 40 s when it reads every note; its plain words reach the player', async () => {
    await h.run('drums.fromTrack', { sourceTrackId: track('GUITAR').id });
    await h.run('bass.fromTrack', { sourceTrackId: track('GUITAR').id, style: 'follow' });
    await h.run('bass.fromTrack', { sourceTrackId: track('GUITAR').id });
    expect(requests.map((r) => [r.riff ?? false, r.timeoutMs])).toEqual([
      [false, 20_000],
      [false, 20_000],
      [true, 40_000],
    ]);
    useHearing(async () => {
      throw new UserError('Track GUITAR took too long to hear: try a shorter stretch');
    });
    await expect(h.run('drums.fromTrack', { sourceTrackId: track('GUITAR').id })).rejects.toThrow(
      'Track GUITAR took too long to hear: try a shorter stretch',
    );
  });
});
