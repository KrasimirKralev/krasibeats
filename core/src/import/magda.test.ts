// Importing a MAGDA project (.mgd): what the plan holds, and the command end
// to end on a real Core (files copied into a new song, the MAGDA project left alone).
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { answerOf, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { makeTempDir, waitFor } from '../../test/helpers.ts';
import { fileExists, writeFloatWav } from '../audio/wav.ts';
import { setLogSink } from '../log.ts';
import type { AudioClip, DrumClip, Song } from '../model/types.ts';
import { writeImportedSong } from './magda-files.ts';
import { decodeMagdaProject, planMagdaImport } from './magda.ts';

const SR = 48000;
const TEMPO = 105;
const SPB = 60 / TEMPO;
/** MAGDA stores offsets as whole source samples. */
const samplesAt = (beats: number) => Math.round(beats * SPB * SR);

type Extra = Record<string, unknown>;

function event(sourceId: number, lengthBeats: number, anchorSamples: number, extra: Extra = {}) {
  return {
    id: 1,
    sourceId,
    startBeat: 0,
    lengthBeats,
    anchorSamples: String(anchorSamples),
    speedRatio: 1,
    pitchChange: 0,
    transpose: 0,
    reversed: false,
    gainDB: 0,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    ...extra,
  };
}

interface ClipSpec {
  id: number;
  track: number;
  start: number;
  length: number;
  stack: number;
  source: number;
  anchor?: number;
  extra?: Extra;
  eventExtra?: Extra;
}

function clip(c: ClipSpec) {
  return {
    id: c.id,
    trackId: c.track,
    name: `clip ${c.id}`,
    type: 0,
    enabled: true,
    stackOrder: c.stack,
    placement: { startBeat: c.start, lengthBeats: c.length },
    volumeDB: 0,
    gainDB: 0,
    loopEnabled: false,
    audio: { events: [event(c.source, c.length, c.anchor ?? 0, c.eventExtra)] },
    midiNotes: [],
    ...c.extra,
  };
}

function track(id: number, name: string, extra: Extra = {}) {
  return {
    id,
    type: 0,
    name,
    volume: 1,
    pan: 0,
    muted: false,
    audioInputDevice: 'Input 1',
    chainElements: [],
    ...extra,
  };
}

function project(clips: unknown[], extra: Extra = {}) {
  return {
    magdaVersion: '1.0.0-beta.3',
    schemaVersion: 3,
    project: { name: 'Song A', tempo: TEMPO, timeSignature: [4, 4] },
    tracks: [
      track(1, '1 Track', { pan: 1 }),
      track(2, '2 Track', {
        volume: 1.577611207962036,
        pan: -1,
        muted: true,
        audioInputDevice: 'Input 2',
      }),
      track(9, 'Kick-1', { type: 8, audioInputDevice: '' }),
    ],
    sources: [
      {
        id: 15,
        filePath: '/old/Media/recordings/Track 1_12.wav',
        sampleRate: SR,
      },
      { id: 16, filePath: 'Media/recordings/Track 1_13.wav', sampleRate: SR },
    ],
    clips,
    automation: { lanes: [], clips: [] },
    ...extra,
  };
}

/** Every recording is there and readable. */
const present = () => null;
const audioClips = (song: Song, index = 0) => song.tracks[index]!.clips as AudioClip[];
const shape = (c: AudioClip) => ({
  start: c.start,
  length: c.length,
  file: c.takes[0]!.file,
  offset: Number(c.takes[0]!.offset.toFixed(4)),
});

describe('decodeMagdaProject', () => {
  it('reads the compressed project file and a plain JSON one', () => {
    const json = JSON.stringify(project([]));
    expect(decodeMagdaProject(deflateSync(Buffer.from(json)))).toMatchObject({
      schemaVersion: 3,
    });
    expect(decodeMagdaProject(Buffer.from(json))).toMatchObject({
      schemaVersion: 3,
    });
  });

  it('refuses bytes that are no project, in plain words', () => {
    expect(() => decodeMagdaProject(Buffer.from('RIFF....WAVE'))).toThrow(/not a MAGDA project/);
    expect(() => decodeMagdaProject(Buffer.from('{"tracks": 3}'))).toThrow(/not a MAGDA project/);
  });

  it('refuses a file that unpacks to more than the limit', () => {
    const packed = deflateSync(Buffer.from(JSON.stringify(project([]))));
    expect(() => decodeMagdaProject(packed, 64)).toThrow(/too big/);
  });
});

describe('planMagdaImport', () => {
  it('takes over tempo, time signature and the tracks: volume in dB, pan, mute, input', () => {
    const plan = planMagdaImport(project([]), '/old', present);
    expect(plan.song).toMatchObject({
      format: 'krasibeats-song',
      name: 'Song A',
      tempo: 105,
      timeSig: [4, 4],
      sampleRate: 48000,
    });
    // The pad track (one channel of MAGDA's drum machine) is no track of its own here.
    expect(plan.song.tracks.map((t) => t.name)).toEqual(['1 Track', '2 Track']);
    const [one, two] = plan.song.tracks;
    expect(one).toMatchObject({ kind: 'audio', volume: 0, pan: 1 });
    expect(two!.volume).toBeCloseTo(3.96, 2);
    expect(two!.pan).toBe(-1);
    expect(plan.song.session.tracks[one!.id]).toMatchObject({
      input: 'in1',
      mute: false,
    });
    expect(plan.song.session.tracks[two!.id]).toMatchObject({
      input: 'in2',
      mute: true,
      armed: false,
    });
    expect(plan.song.master.effects.map((e) => e.type)).toEqual(['limiter']);
  });

  it('puts a clip on its beat with the take offset its anchor gives', () => {
    const plan = planMagdaImport(
      project([
        clip({
          id: 1,
          track: 1,
          start: 8,
          length: 8,
          stack: 10,
          source: 16,
          anchor: 219429,
        }),
      ]),
      '/old',
      present,
    );
    const [c] = audioClips(plan.song);
    expect(c).toMatchObject({
      kind: 'audio',
      name: 'clip 1',
      start: 8,
      length: 8,
      gain: 0,
    });
    expect(c!.takes).toHaveLength(1);
    expect(c!.takes[0]!.file).toBe('audio/Track 1_13.wav');
    expect(c!.takes[0]!.offset).toBeCloseTo(219429 / SR, 9);
    // A relative source path is relative to the project's folder.
    expect(plan.files).toEqual([
      {
        path: '/old/Media/recordings/Track 1_13.wav',
        file: 'audio/Track 1_13.wav',
        sampleRate: SR,
      },
    ]);
    expect(plan.counts).toMatchObject({ tracks: 2, clips: 1, files: 1 });
  });

  it('keeps only the top of the stack where clips overlap, as MAGDA plays it', () => {
    const plan = planMagdaImport(
      project([
        // Listed top first: the order in the file is not the order of the stack.
        clip({ id: 2, track: 1, start: 8, length: 8, stack: 200, source: 15 }),
        clip({ id: 1, track: 1, start: 0, length: 24, stack: 100, source: 16 }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song).map(shape)).toEqual([
      { start: 0, length: 8, file: 'audio/Track 1_13.wav', offset: 0 },
      { start: 8, length: 8, file: 'audio/Track 1_12.wav', offset: 0 },
      {
        start: 16,
        length: 8,
        file: 'audio/Track 1_13.wav',
        offset: Number((16 * SPB).toFixed(4)),
      },
    ]);
    expect(plan.files.map((f) => f.file).sort()).toEqual([
      'audio/Track 1_12.wav',
      'audio/Track 1_13.wav',
    ]);
  });

  it('joins pieces of one recording that follow each other without a gap', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 8, stack: 1, source: 16 }),
        clip({
          id: 2,
          track: 1,
          start: 8,
          length: 8,
          stack: 2,
          source: 16,
          anchor: samplesAt(8),
        }),
        // The same recording again, but from its start: a repeat, not a continuation.
        clip({ id: 3, track: 1, start: 16, length: 8, stack: 3, source: 16 }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song).map(shape)).toEqual([
      { start: 0, length: 16, file: 'audio/Track 1_13.wav', offset: 0 },
      { start: 16, length: 8, file: 'audio/Track 1_13.wav', offset: 0 },
    ]);
  });

  it('leaves out a clip whose file is gone and says which file', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 8, stack: 1, source: 15 }),
        clip({ id: 2, track: 1, start: 8, length: 8, stack: 2, source: 16 }),
      ]),
      '/old',
      (path) => (path.includes('1_12') ? 'is missing' : null),
    );
    expect(audioClips(plan.song).map((c) => c.start)).toEqual([8]);
    expect(plan.files.map((f) => f.file)).toEqual(['audio/Track 1_13.wav']);
    expect(plan.warnings.join('\n')).toMatch(/Track 1_12\.wav/);
  });

  it('leaves out disabled clips and reports notes that are not drums', () => {
    const plan = planMagdaImport(
      project([
        clip({
          id: 1,
          track: 1,
          start: 0,
          length: 8,
          stack: 1,
          source: 16,
          extra: { enabled: false },
        }),
        {
          id: 2,
          trackId: 2,
          name: 'MIDI 6',
          type: 1,
          enabled: true,
          stackOrder: 5,
          placement: { startBeat: 0, lengthBeats: 16 },
          midiNotes: [
            {
              noteNumber: 36,
              velocity: 100,
              startBeat: 0,
              lengthBeats: 0.1,
              id: 1,
            },
          ],
        },
      ]),
      '/old',
      present,
    );
    expect(plan.song.tracks.flatMap((t) => t.clips)).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/1 clip with notes that are not drums/);
  });

  it('gives two files of the same name different names in audio/', () => {
    const plan = planMagdaImport(
      project(
        [
          clip({ id: 1, track: 1, start: 0, length: 4, stack: 1, source: 1 }),
          clip({ id: 2, track: 1, start: 4, length: 4, stack: 2, source: 2 }),
        ],
        {
          sources: [
            { id: 1, filePath: '/a/take:1.wav', sampleRate: SR },
            { id: 2, filePath: '/b/take:1.wav', sampleRate: SR },
          ],
        },
      ),
      '/old',
      present,
    );
    expect(plan.files).toEqual([
      { path: '/a/take:1.wav', file: 'audio/take_1.wav', sampleRate: SR },
      { path: '/b/take:1.wav', file: 'audio/take_1-2.wav', sampleRate: SR },
    ]);
    expect(audioClips(plan.song).map((c) => c.takes[0]!.file)).toEqual([
      'audio/take_1.wav',
      'audio/take_1-2.wav',
    ]);
  });

  it('cuts a long file name so that a file system still takes what is added to it', () => {
    const plan = planMagdaImport(
      project([clip({ id: 1, track: 1, start: 0, length: 4, stack: 1, source: 1 })], {
        sources: [{ id: 1, filePath: `/a/${'曲'.repeat(80)}.wav`, sampleRate: SR }],
      }),
      '/old',
      present,
    );
    expect(plan.files.map((f) => f.file)).toEqual([`audio/${'曲'.repeat(62)}.wav`]);
  });

  it('puts clips of one stack level in the order of their ids, as MAGDA does', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 9, track: 1, start: 0, length: 8, stack: 1575, source: 16 }),
        clip({ id: 5, track: 1, start: 0, length: 8, stack: 1575, source: 15 }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song).map(shape)).toEqual([
      { start: 0, length: 8, file: 'audio/Track 1_13.wav', offset: 0 },
    ]);
  });

  const midiClip = (extra: Extra) => ({
    id: 50,
    trackId: 1,
    name: 'MIDI 3',
    type: 1,
    enabled: true,
    stackOrder: 20,
    placement: { startBeat: 8, lengthBeats: 8 },
    midiNotes: [],
    ...extra,
  });

  it('keeps audio silent under a MIDI clip that lies on top of it, and says so', () => {
    const audio = clip({
      id: 1,
      track: 1,
      start: 0,
      length: 24,
      stack: 10,
      source: 16,
    });
    const plan = planMagdaImport(project([audio, midiClip({})]), '/old', present);
    expect(audioClips(plan.song).map(shape)).toEqual([
      { start: 0, length: 8, file: 'audio/Track 1_13.wav', offset: 0 },
      {
        start: 16,
        length: 8,
        file: 'audio/Track 1_13.wav',
        offset: Number((16 * SPB).toFixed(4)),
      },
    ]);
    expect(plan.warnings.join('\n')).toMatch(/1 MIDI clip lies over audio on "1 Track"/);
  });

  it('leaves audio alone under a MIDI clip that is disabled or lies below it', () => {
    const audio = clip({
      id: 1,
      track: 1,
      start: 0,
      length: 24,
      stack: 10,
      source: 16,
    });
    for (const extra of [{ enabled: false }, { stackOrder: 5 }]) {
      const plan = planMagdaImport(project([audio, midiClip(extra)]), '/old', present);
      expect(audioClips(plan.song).map((c) => [c.start, c.length])).toEqual([[0, 24]]);
      expect(plan.warnings).toEqual([]);
    }
  });

  it('keeps what is under a clip silent even when the file of that clip is gone', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 24, stack: 1, source: 16 }),
        clip({ id: 2, track: 1, start: 8, length: 8, stack: 2, source: 15 }),
      ]),
      '/old',
      (path) => (path.includes('1_12') ? 'is missing' : null),
    );
    expect(audioClips(plan.song).map((c) => [c.start, c.length])).toEqual([
      [0, 8],
      [16, 8],
    ]);
    expect(plan.warnings.join('\n')).toMatch(/"Track 1_12\.wav" is missing: 1 clip/);
  });

  it('does not report a missing file that nothing audible plays', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 8, stack: 1, source: 15 }),
        clip({ id: 2, track: 1, start: 0, length: 8, stack: 2, source: 16 }),
      ]),
      '/old',
      (path) => (path.includes('1_12') ? 'is missing' : null),
    );
    expect(audioClips(plan.song)).toHaveLength(1);
    expect(plan.warnings).toEqual([]);
  });

  it('maps the input names of MAGDA', () => {
    const plan = planMagdaImport(
      project([], {
        tracks: [
          track(1, 'pair', { audioInputDevice: 'stereo:Input 1' }),
          track(2, 'second', { audioInputDevice: 'Input 2' }),
          track(3, 'none', { audioInputDevice: '' }),
          track(4, 'far', { audioInputDevice: 'Input 7' }),
        ],
      }),
      '/old',
      present,
    );
    const inputs = plan.song.tracks.map((t) => plan.song.session.tracks[t.id]!.input);
    expect(inputs).toEqual(['in12', 'in2', 'in1', 'in1']);
  });

  it('adds up the clip volume, the clip gain and the gain of its audio', () => {
    const plan = planMagdaImport(
      project([
        clip({
          id: 1,
          track: 1,
          start: 0,
          length: 4,
          stack: 1,
          source: 16,
          extra: { volumeDB: -2, gainDB: -3 },
          eventExtra: { gainDB: 1 },
        }),
        clip({
          id: 2,
          track: 1,
          start: 8,
          length: 4,
          stack: 2,
          source: 16,
          extra: { gainDB: 40 },
        }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song).map((c) => c.gain)).toEqual([-4, 12]);
  });

  it('does not join pieces across a fade or a change of gain', () => {
    const second = {
      id: 2,
      track: 1,
      start: 8,
      length: 8,
      stack: 2,
      source: 16,
      anchor: samplesAt(8),
    };
    const faded = planMagdaImport(
      project([
        clip({
          id: 1,
          track: 1,
          start: 0,
          length: 8,
          stack: 1,
          source: 16,
          eventExtra: { fadeOutSeconds: 0.2 },
        }),
        clip(second),
      ]),
      '/old',
      present,
    );
    expect(audioClips(faded.song).map((c) => [c.start, c.fadeOut])).toEqual([
      [0, 0.2],
      [8, 0],
    ]);
    const quieter = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 8, stack: 1, source: 16 }),
        clip({ ...second, extra: { gainDB: -6 } }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(quieter.song).map((c) => [c.start, c.gain])).toEqual([
      [0, 0],
      [8, -6],
    ]);
  });

  it('keeps the fade at each end of joined pieces', () => {
    const plan = planMagdaImport(
      project([
        clip({
          id: 1,
          track: 1,
          start: 0,
          length: 8,
          stack: 1,
          source: 16,
          eventExtra: { fadeInSeconds: 0.3 },
        }),
        clip({
          id: 2,
          track: 1,
          start: 8,
          length: 8,
          stack: 2,
          source: 16,
          anchor: samplesAt(8),
          eventExtra: { fadeOutSeconds: 0.4 },
        }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song)).toHaveLength(1);
    expect(audioClips(plan.song)[0]).toMatchObject({
      start: 0,
      length: 16,
      fadeIn: 0.3,
      fadeOut: 0.4,
    });
  });

  it('leaves out a track whose notes play no drum grid and names it', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 8, stack: 1, source: 16 }),
        midiClip({
          trackId: 2,
          midiNotes: [
            {
              noteNumber: 36,
              velocity: 100,
              startBeat: 0,
              lengthBeats: 0.1,
              id: 1,
            },
          ],
        }),
      ]),
      '/old',
      present,
    );
    expect(plan.song.tracks.map((t) => t.name)).toEqual(['1 Track']);
    expect(Object.keys(plan.song.session.tracks)).toEqual([plan.song.tracks[0]!.id]);
    expect(plan.warnings).toEqual([
      '1 clip with notes that are not drums is not brought over (track "2 Track" is left out)',
    ]);
  });

  it('keeps tempo, time signature, volume, pan and names inside what a song allows', () => {
    const plan = planMagdaImport(
      project([], {
        project: {
          name: ` ${'n'.repeat(300)} `,
          tempo: 500,
          timeSignature: [7, 3],
        },
        tracks: [
          track(1, 'loud', { volume: 4, pan: 3 }),
          track(2, 'off', { volume: 0, pan: -3 }),
          track(3, '', { volume: 'x', pan: null }),
        ],
      }),
      '/old',
      present,
    );
    expect(plan.song.name).toBe('n'.repeat(100));
    expect(plan.song.tempo).toBe(300);
    expect(plan.song.timeSig).toEqual([4, 4]);
    expect(plan.song.tracks.map((t) => [t.name, t.volume, t.pan])).toEqual([
      ['loud', 6, 1],
      ['off', -60, -1],
      ['Track 3', 0, 0],
    ]);
    const said = plan.warnings.join('\n');
    expect(said).toMatch(/500 BPM/);
    expect(said).toMatch(/7\/3/);
    expect(said).toMatch(/"loud"/);
  });

  it('places every audio piece of a clip that holds several, inside the clip', () => {
    const several = clip({
      id: 2,
      track: 1,
      start: 4,
      length: 12,
      stack: 2,
      source: 16,
    });
    several.audio.events = [
      // Starts two beats before the clip does: only what is inside the clip plays.
      event(16, 6, 0, { startBeat: -2 }),
      event(15, 4, SR, { startBeat: 8 }),
    ];
    const plan = planMagdaImport(
      project([clip({ id: 1, track: 1, start: 0, length: 20, stack: 1, source: 15 }), several]),
      '/old',
      present,
    );
    // The clip on top silences its whole span, also where it holds no audio (8..12).
    expect(audioClips(plan.song).map(shape)).toEqual([
      { start: 0, length: 4, file: 'audio/Track 1_12.wav', offset: 0 },
      {
        start: 4,
        length: 4,
        file: 'audio/Track 1_13.wav',
        offset: Number((2 * SPB).toFixed(4)),
      },
      { start: 12, length: 4, file: 'audio/Track 1_12.wav', offset: 1 },
      {
        start: 16,
        length: 4,
        file: 'audio/Track 1_12.wav',
        offset: Number((16 * SPB).toFixed(4)),
      },
    ]);
  });

  it('ignores session clips and clips shorter than a tick', () => {
    const plan = planMagdaImport(
      project([
        clip({ id: 1, track: 1, start: 0, length: 8, stack: 1, source: 16 }),
        clip({
          id: 2,
          track: 1,
          start: 2,
          length: 4,
          stack: 2,
          source: 15,
          extra: { view: 1 },
        }),
        clip({
          id: 3,
          track: 1,
          start: 4,
          length: 1 / 2000,
          stack: 3,
          source: 15,
        }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song).map(shape)).toEqual([
      { start: 0, length: 8, file: 'audio/Track 1_13.wav', offset: 0 },
    ]);
    expect(plan.files.map((f) => f.file)).toEqual(['audio/Track 1_13.wav']);
  });

  it('says what else of the MAGDA project has no place here', () => {
    const plan = planMagdaImport(
      project(
        [
          clip({
            id: 1,
            track: 1,
            start: 0,
            length: 8,
            stack: 1,
            source: 16,
            extra: { overlapPlaysBoth: true, pan: 0.5 },
          }),
          clip({
            id: 2,
            track: 1,
            start: 16,
            length: 8,
            stack: 2,
            source: 16,
            extra: { loopEnabled: true },
          }),
        ],
        {
          tracks: [
            track(1, '1 Track', { chainElements: [{ type: 'device' }] }),
            track(7, 'Bus', { type: 3 }),
          ],
          automation: { lanes: [{ id: 1 }], clips: [] },
        },
      ),
      '/old',
      present,
    );
    const said = plan.warnings.join('\n');
    expect(said).toMatch(/play together/);
    expect(said).toMatch(/"clip 2".*looped.*plays at its recorded speed/);
    expect(said).toMatch(/clip pan/);
    expect(said).toMatch(/Effects, instruments and sends are not brought over \(track "1 Track"\)/);
    expect(said).toMatch(/Group/);
    expect(said).toMatch(/Automation/);
  });

  it('brings a stretched or reversed clip over plain and names it in a warning', () => {
    const plan = planMagdaImport(
      project([
        clip({
          id: 7,
          track: 1,
          start: 0,
          length: 8,
          stack: 1,
          source: 16,
          eventExtra: { speedRatio: 2, fadeInSeconds: 0.5 },
          extra: { gainDB: -3 },
        }),
      ]),
      '/old',
      present,
    );
    expect(audioClips(plan.song)[0]).toMatchObject({
      start: 0,
      length: 8,
      gain: -3,
      fadeIn: 0.5,
    });
    expect(plan.warnings.join('\n')).toMatch(/clip 7.*plays at its recorded speed/);
  });
});

type PadSpec = [note: number, name: string, extra?: Extra];

/** MAGDA's drum grid: one pad per note, named after its sample. */
function drumGrid(pads: PadSpec[], extra: Extra = {}) {
  return {
    type: 'device',
    device: {
      id: 1,
      name: 'Drum Grid',
      pluginId: 'drumgrid',
      bypassed: false,
      pads: {
        chains: pads.map(([note, name, more]) => ({
          lowNote: note,
          highNote: note,
          muted: false,
          solo: false,
          volume: 0,
          elements: [{ type: 'device', device: { name, pluginId: 'magdasampler' } }],
          ...more,
        })),
      },
      ...extra,
    },
  };
}

const KIT: PadSpec[] = [
  [35, 'Kick-3'],
  [36, 'Kick-4'],
  [40, 'Snare-4'],
  [42, 'HiHatClosed-3'],
  [59, 'CrashRide18Bow-1'],
];

const drumsTrack = (pads: PadSpec[] = KIT, extra: Extra = {}) =>
  track(5, 'Drums', {
    volume: 0.5,
    pan: 0.25,
    audioInputDevice: '',
    chainElements: [drumGrid(pads)],
    ...extra,
  });

const hit = (noteNumber: number, startBeat: number, velocity = 100) => ({
  id: 1,
  noteNumber,
  velocity,
  startBeat,
  lengthBeats: 0.05,
});

function drumClip(midiNotes: unknown[], extra: Extra = {}) {
  return {
    id: 60,
    trackId: 5,
    name: 'MIDI 6',
    type: 1,
    enabled: true,
    stackOrder: 30,
    placement: { startBeat: 4, lengthBeats: 8 },
    loopEnabled: false,
    midiNotes,
    ...extra,
  };
}

const withDrums = (clips: unknown[], drums = drumsTrack()) =>
  planMagdaImport(project(clips, { tracks: [track(1, '1 Track'), drums] }), '/old', present);
const drumClips = (song: Song, index: number) => song.tracks[index]!.clips as DrumClip[];
const hits = (c: DrumClip) => c.notes.map((n) => [n.beat, n.drum, n.velocity]);

describe('planMagdaImport: drums', () => {
  it('turns the notes of a track with a drum grid into a drum track of this kit', () => {
    const plan = withDrums([
      drumClip([hit(36, 0, 112), hit(40, 1, 90), hit(42, 1.5, 60), hit(59, 2, 80)]),
    ]);
    expect(plan.song.tracks.map((t) => [t.name, t.kind])).toEqual([
      ['1 Track', 'audio'],
      ['Drums', 'drums'],
    ]);
    const drums = plan.song.tracks[1]!;
    expect(drums.volume).toBe(-6.02);
    expect(drums.pan).toBe(0.25);
    expect(plan.song.session.tracks[drums.id]).toMatchObject({ input: 'midi', mute: false });
    expect(drumClips(plan.song, 1)).toHaveLength(1);
    const clip = drumClips(plan.song, 1)[0]!;
    expect(clip).toMatchObject({ kind: 'drums', name: 'MIDI 6', start: 4, length: 8 });
    expect(hits(clip)).toEqual([
      [0, 'kick', 112],
      [1, 'snare', 90],
      [1.5, 'hatClosed', 60],
      [2, 'ride', 80],
    ]);
    expect(plan.counts).toEqual({ tracks: 2, clips: 1, files: 0 });
    expect(plan.warnings).toEqual([
      'The drums of "Drums" play on the drum kit of this program: they sound different, and ' +
        'the levels of single pads are not brought over',
    ]);
  });

  it('gives each pad the drum its sound is named after', () => {
    const pads: [string, string][] = [
      ['Kick-1', 'kick'],
      ['Snare-0', 'snare'],
      ['SnareRim-4', 'snare'],
      ['HiHatClosed-3', 'hatClosed'],
      ['HiHatFoot-3', 'hatClosed'],
      ['HiHatSemiopen-4', 'hatOpen'],
      ['HiHatOpen-3', 'hatOpen'],
      ['TomHigh-4', 'tomHigh'],
      ['TomMid-4', 'tomMid'],
      ['TomLow-4', 'tomFloor'],
      ['Crash18-3', 'crash'],
      ['CrashRide18Bow-2', 'ride'],
      ['RideBell-3', 'ride'],
    ];
    // Notes 80 and up are no standard drum notes: only the name can decide.
    const plan = withDrums(
      [drumClip(pads.map((_, i) => hit(80 + i, i * 0.5)))],
      drumsTrack(pads.map(([name], i) => [80 + i, name])),
    );
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual(
      pads.map(([, drum], i) => [i * 0.5, drum, 100]),
    );
  });

  it('plays a sound this kit does not have on the nearest drum and says so', () => {
    const plan = withDrums(
      [drumClip([hit(75, 0), hit(75, 1), hit(36, 2)])],
      drumsTrack([...KIT, [75, 'Clave-Hard']]),
    );
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual([
      [0, 'hatClosed', 100],
      [1, 'hatClosed', 100],
      [2, 'kick', 100],
    ]);
    expect(plan.warnings.join('\n')).toMatch(
      /2 hits of "Clave-Hard" play as closed hi-hat: this kit has no such sound/,
    );
  });

  it('uses the standard drum note for a pad with an unknown name; no drum, no hit', () => {
    const plan = withDrums(
      [drumClip([hit(38, 0), hit(56, 1), hit(70, 2)])],
      drumsTrack([
        [38, 'Perc-1'],
        [56, 'Cowbell'],
      ]),
    );
    // 38 is the standard snare; 56 is no drum of this kit; 70 has no pad and was silent before.
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual([[0, 'snare', 100]]);
    expect(plan.warnings.join('\n')).toMatch(
      /1 hit of "Cowbell" has no drum in this kit and is left out/,
    );
    expect(plan.warnings.join('\n')).not.toMatch(/Perc-1/);
  });

  it('leaves out the hits of a muted pad, and all but the soloed pads', () => {
    const muted = withDrums(
      [drumClip([hit(36, 0), hit(40, 1)])],
      drumsTrack([
        [36, 'Kick-4', { muted: true }],
        [40, 'Snare-4'],
      ]),
    );
    expect(hits(drumClips(muted.song, 1)[0]!)).toEqual([[1, 'snare', 100]]);
    const solo = withDrums(
      [drumClip([hit(36, 0), hit(40, 1)])],
      drumsTrack([
        [36, 'Kick-4', { solo: true }],
        [40, 'Snare-4'],
      ]),
    );
    expect(hits(drumClips(solo.song, 1)[0]!)).toEqual([[0, 'kick', 100]]);
  });

  it('moves the hits by the offset and the trim of the clip and keeps those inside it', () => {
    const plan = withDrums([
      drumClip([hit(36, 1), hit(40, 1.5), hit(42, 2.5), hit(36, 9.5), hit(40, 9.75)], {
        midiOffset: 1,
        midiTrimOffset: 0.5,
      }),
    ]);
    // Content beat 1.5 is the clip start; the clip is 8 beats long.
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual([
      [0, 'snare', 100],
      [1, 'hatClosed', 100],
    ]);
  });

  it('keeps the louder of two hits of one drum on one beat, and velocity inside 1..127', () => {
    const plan = withDrums([
      drumClip([
        hit(35, 0, 95),
        hit(36, 0, 115),
        hit(40, 1, 0),
        hit(42, 2, 300),
        hit(36, 3, 120),
        hit(35, 3, 90),
      ]),
    ]);
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual([
      [0, 'kick', 115],
      [1, 'snare', 1],
      [2, 'hatClosed', 127],
      [3, 'kick', 120],
    ]);
  });

  it('cuts a drum clip where another one lies on top of it, hits included', () => {
    const plan = withDrums([
      drumClip([hit(36, 2), hit(36, 10)], {
        id: 60,
        stackOrder: 30,
        placement: { startBeat: 0, lengthBeats: 16 },
      }),
      drumClip([hit(40, 1)], {
        id: 61,
        name: 'MIDI 7',
        stackOrder: 31,
        placement: { startBeat: 8, lengthBeats: 8 },
      }),
    ]);
    expect(
      drumClips(plan.song, 1).map((c) => ({ start: c.start, length: c.length, hits: hits(c) })),
    ).toEqual([
      { start: 0, length: 8, hits: [[2, 'kick', 100]] },
      { start: 8, length: 8, hits: [[1, 'snare', 100]] },
    ]);
    // A drum clip over a drum clip silences no recording.
    expect(plan.warnings.join('\n')).not.toMatch(/over audio/);
  });

  it('makes two tracks of a track that holds recordings and drums', () => {
    const plan = withDrums(
      [
        clip({ id: 1, track: 5, start: 0, length: 24, stack: 10, source: 16 }),
        drumClip([hit(36, 0)], { placement: { startBeat: 8, lengthBeats: 8 } }),
      ],
      drumsTrack(KIT, { muted: true }),
    );
    expect(plan.song.tracks.map((t) => [t.name, t.kind])).toEqual([
      ['1 Track', 'audio'],
      ['Drums', 'audio'],
      ['Drums drums', 'drums'],
    ]);
    // The recording is silent where the drum clip lies on top of it, as in MAGDA.
    expect(audioClips(plan.song, 1).map((c) => [c.start, c.length])).toEqual([
      [0, 8],
      [16, 8],
    ]);
    expect(drumClips(plan.song, 2).map((c) => [c.start, c.length])).toEqual([[8, 8]]);
    for (const t of plan.song.tracks.slice(1)) {
      expect(t.volume).toBe(-6.02);
      expect(plan.song.session.tracks[t.id]!.mute).toBe(true);
    }
    expect(plan.song.session.tracks[plan.song.tracks[1]!.id]!.input).toBe('in1');
    expect(plan.song.session.tracks[plan.song.tracks[2]!.id]!.input).toBe('midi');
    expect(plan.warnings.join('\n')).toMatch(/1 MIDI clip lies over audio on "Drums"/);
    expect(plan.counts).toEqual({ tracks: 3, clips: 3, files: 1 });
  });

  it('keeps a drum grid track without notes as an empty drum track', () => {
    const plan = withDrums([]);
    expect(plan.song.tracks.map((t) => [t.name, t.kind, t.clips.length])).toEqual([
      ['1 Track', 'audio', 0],
      ['Drums', 'drums', 0],
    ]);
  });

  it('brings the drums of a switched-off drum grid over muted and says so', () => {
    const plan = withDrums(
      [drumClip([hit(36, 0)])],
      track(5, 'Drums', { chainElements: [drumGrid(KIT, { bypassed: true })] }),
    );
    const drums = plan.song.tracks[1]!;
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual([[0, 'kick', 100]]);
    expect(plan.song.session.tracks[drums.id]!.mute).toBe(true);
    expect(plan.warnings.join('\n')).toMatch(
      /The drum grid of "Drums" is switched off in the MAGDA project: its track is muted here/,
    );
  });

  it('plays a looped drum clip once and says so', () => {
    const plan = withDrums([drumClip([hit(36, 0)], { loopEnabled: true })]);
    expect(hits(drumClips(plan.song, 1)[0]!)).toEqual([[0, 'kick', 100]]);
    expect(plan.warnings.join('\n')).toMatch(
      /Drum clip "MIDI 6" is looped in MAGDA; here its hits play once/,
    );
  });

  it('names the other effects of a drum track, not its drum grid, as not brought over', () => {
    const only = withDrums([drumClip([hit(36, 0)])]);
    expect(only.warnings.join('\n')).not.toMatch(/Effects, instruments and sends/);
    const more = withDrums(
      [drumClip([hit(36, 0)])],
      track(5, 'Drums', { chainElements: [drumGrid(KIT), { type: 'device', device: {} }] }),
    );
    expect(more.warnings.join('\n')).toMatch(
      /Effects, instruments and sends are not brought over \(track "Drums"\)/,
    );
  });
});

describe('song.importMagda', () => {
  let h: Harness | undefined;
  const dirs: string[] = [];
  afterEach(async () => {
    await h?.close();
    h = undefined;
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  async function tempDir(label: string): Promise<string> {
    const dir = await makeTempDir(label);
    dirs.push(dir);
    return dir;
  }

  async function oldProject(
    clips: unknown[],
    extra: Extra = {},
  ): Promise<{ dir: string; file: string; body: unknown }> {
    const dir = await tempDir('magda');
    const media = join(dir, 'Media', 'recordings');
    await mkdir(media, { recursive: true });
    const one = new Float32Array(SR).fill(0.25);
    await writeFloatWav(join(media, 'Track 1_12.wav'), [one], SR);
    await writeFloatWav(join(media, 'Track 1_13.wav'), [one], SR);
    const body = project(clips, {
      sources: [
        { id: 15, filePath: join(media, 'Track 1_12.wav'), sampleRate: SR },
        { id: 16, filePath: 'Media/recordings/Track 1_13.wav', sampleRate: SR },
      ],
      ...extra,
    });
    const file = join(dir, 'old song.mgd');
    await writeFile(file, deflateSync(Buffer.from(JSON.stringify(body))));
    return { dir, file, body };
  }

  it('copies the audio into a new song and opens it; the MAGDA project stays as it was', async () => {
    h = await startHarness();
    const { dir, file } = await oldProject([
      clip({ id: 1, track: 1, start: 0, length: 1, stack: 1, source: 15 }),
      clip({
        id: 2,
        track: 2,
        start: 2,
        length: 1,
        stack: 2,
        source: 16,
        anchor: 4800,
      }),
    ]);
    const before = await readFile(file);
    const r = await h.run<{
      songDir: string;
      tracks: number;
      clips: number;
      files: number;
    }>('song.importMagda', { path: file });
    expect(r).toMatchObject({ tracks: 2, clips: 2, files: 2 });
    expect(r.songDir).toBe(join(h.env.songsDir, 'Song A'));
    expect(h.core.songDir).toBe(r.songDir);
    expect(h.core.song.name).toBe('Song A');
    expect(h.core.song.tempo).toBe(105);
    const saved = JSON.parse(await readFile(join(r.songDir, 'song.json'), 'utf8')) as Song;
    expect(saved.tracks.map((t) => t.clips.length)).toEqual([1, 1]);
    for (const name of ['Track 1_12.wav', 'Track 1_13.wav']) {
      expect((await stat(join(r.songDir, 'audio', name))).size).toBe(44 + SR * 4);
    }
    // The engine got the imported song.
    expect(h.engine.song?.tempo).toBe(105);
    expect(await readFile(file)).toEqual(before);
    expect((await readdir(join(dir, 'Media', 'recordings'))).sort()).toEqual([
      'Track 1_12.wav',
      'Track 1_13.wav',
    ]);
  });

  it('leaves out a recording that is no WAV, says so, and brings the rest', async () => {
    h = await startHarness();
    const { dir, file } = await oldProject([
      clip({ id: 1, track: 1, start: 0, length: 1, stack: 1, source: 15 }),
      clip({ id: 2, track: 2, start: 2, length: 1, stack: 2, source: 16 }),
    ]);
    await writeFile(join(dir, 'Media', 'recordings', 'Track 1_12.wav'), 'not audio at all');
    const r = await h.run<{ clips: number; files: number; warnings: string[] }>(
      'song.importMagda',
      { path: file },
    );
    expect(r).toMatchObject({ clips: 1, files: 1 });
    expect(r.warnings.join('\n')).toMatch(/"Track 1_12\.wav" is not a WAV file.*1 clip/);
    expect(await readdir(join(h.core.songDir, 'audio'))).toEqual(['Track 1_13.wav']);
  });

  it('removes the half-made song folder when a recording cannot be copied', async () => {
    const songsDir = await tempDir('magda-songs');
    const { dir, body } = await oldProject([
      clip({ id: 1, track: 1, start: 0, length: 1, stack: 1, source: 15 }),
      clip({ id: 2, track: 1, start: 2, length: 1, stack: 2, source: 16 }),
    ]);
    const plan = planMagdaImport(body, dir, present);
    expect(plan.files).toHaveLength(2);
    let copies = 0;
    const failing = async (from: string, to: string) => {
      copies += 1;
      if (copies === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      await copyFile(from, to);
    };
    // The failure is logged with its detail; keep the test output clean.
    setLogSink(() => {});
    try {
      await expect(writeImportedSong(songsDir, plan, failing)).rejects.toThrow(/Could not copy/);
    } finally {
      setLogSink(null);
    }
    expect(copies).toBe(2);
    expect(await readdir(songsDir)).toEqual([]);
  });

  it('brings a project that is only drums over: nothing to copy, the hits in the song', async () => {
    h = await startHarness();
    const { file } = await oldProject([drumClip([hit(36, 0, 110), hit(40, 1, 90)])], {
      tracks: [drumsTrack()],
    });
    const r = await h.run<{ songDir: string; tracks: number; clips: number; files: number }>(
      'song.importMagda',
      { path: file },
    );
    expect(r).toMatchObject({ tracks: 1, clips: 1, files: 0 });
    const saved = JSON.parse(await readFile(join(r.songDir, 'song.json'), 'utf8')) as Song;
    expect(saved.tracks.map((t) => t.kind)).toEqual(['drums']);
    expect(hits(saved.tracks[0]!.clips[0] as DrumClip)).toEqual([
      [0, 'kick', 110],
      [1, 'snare', 90],
    ]);
    // The engine got the drum track.
    expect(h.engine.song?.tracks.map((t) => t.kind)).toEqual(['drums']);
  });

  it('refuses a project with nothing to bring over and leaves no song folder behind', async () => {
    h = await startHarness();
    const { file } = await oldProject([]);
    const openBefore = h.core.songDir;
    await expect(h.run('song.importMagda', { path: file })).rejects.toThrow(/Nothing to import/);
    expect(h.core.songDir).toBe(openBefore);
    expect(await readdir(h.env.songsDir)).toHaveLength(1);
  });

  it('refuses a file that is no project and a path that does not exist', async () => {
    h = await startHarness();
    const dir = await tempDir('magda');
    await writeFile(join(dir, 'notes.mgd'), 'hello');
    await expect(h.run('song.importMagda', { path: join(dir, 'notes.mgd') })).rejects.toThrow(
      /not a MAGDA project/,
    );
    await expect(h.run('song.importMagda', { path: join(dir, 'gone.mgd') })).rejects.toThrow(
      /Cannot read/,
    );
  });

  it('is read and copied beside the other commands: stop does not wait for a long one', async () => {
    h = await startHarness();
    const { file } = await oldProject([
      clip({ id: 1, track: 1, start: 0, length: 1, stack: 1, source: 15 }),
    ]);
    let goOn = () => {};
    // Another command that takes its time: the import must not stand in line behind it.
    const other = h.core.queue.run(() => new Promise<void>((resolve) => (goOn = resolve)));
    const imported = h.run<{ songDir: string }>('song.importMagda', { path: file });
    const saved = join(h.env.songsDir, 'Song A', 'song.json');
    const copied = await answerOf(waitFor(() => fileExists(saved), { what: 'the copied song' }));
    const { name } = h.core.song;
    goOn();
    await other;
    expect([copied, name]).toEqual(['ok', 'New Song']);
    expect((await imported).songDir).toBe(h.core.songDir);
    expect(h.core.song.name).toBe('Song A');
  });

  it('another song that was opened meanwhile stays open, and no half import stays', async () => {
    h = await startHarness();
    const { file } = await oldProject([
      clip({ id: 1, track: 1, start: 0, length: 1, stack: 1, source: 15 }),
    ]);
    const answer = answerOf(h.run('song.importMagda', { path: file }));
    await h.run('song.new', { name: 'Mine' });
    expect(await answer).toBe('Another song was opened meanwhile, so nothing was imported');
    expect(h.core.song.name).toBe('Mine');
    expect((await readdir(h.env.songsDir)).sort()).toEqual(['Mine', 'New Song']);
  });

  it('answers 400 while recording', async () => {
    h = await startHarness();
    const { file } = await oldProject([
      clip({ id: 1, track: 1, start: 0, length: 1, stack: 1, source: 15 }),
    ]);
    const id = h.core.song.tracks[0]!.id;
    await h.run('track.arm', { trackId: id, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    await expect(h.run('song.importMagda', { path: file })).rejects.toThrow(/Stop recording/);
    await h.run('transport.stop');
  });
});
