// Mock core commands: the drums of a record. A test holds `drums.fromRecord` while the window shows
// how far it is, and sends the `reading` events itself. What is refused, in which order, where the
// drums land and which tempo the song has then is as in the core (core/src/music/record-part.ts,
// core/src/import/record-reader.ts): against a kinder one the window would pass and fail its user.
import { beatsPerBar } from '../../core/src/model/time.ts';
import type { DrumClip, DrumNote, Song, Track } from '../../core/src/model/types.ts';
import type { DrumsFromRecordResult } from '../../core/src/music/record-part.ts';
import type { MockCore } from './mock-core.ts';
import type { MockHandlers, MockKit } from './mock-kit.ts';

interface MockRecord {
  title: string;
  /** What it is counted at when nobody says otherwise, and how sure of that the reader is. */
  bpm: number;
  sure: number;
  seconds: number;
  /** Tempos its drums cannot be counted at. */
  uncountable: number[];
  /** The time signature it is played in, when the bars of the song may not fit it. */
  timeSig: Song['timeSig'] | null;
}
const records = new WeakMap<MockCore, MockRecord>();
const recordOf = (core: MockCore): MockRecord =>
  records.get(core) ?? {
    ...{ title: 'Some Band - A Song', bpm: 128, sure: 0.98, seconds: 30, uncountable: [] },
    timeSig: null,
  };

/** The record behind every link from now on. */
export function setRecord(core: MockCore, patch: Partial<MockRecord>): void {
  records.set(core, { ...recordOf(core), ...patch });
}

/**
 * Kick and snare in turn on the beats, a hat on every eighth, `late` beats behind the grid. With the
 * bar starting `shift` beats later, the first one is what was on that beat.
 */
const beatsOf = (length: number, late: number, id: string, shift: number): DrumNote[] =>
  Array.from({ length: length * 2 }, (_, i) => i / 2).flatMap((beat, i) => {
    const hat = { id: `${id}h${i}`, beat: beat + late, drum: 'hatClosed' as const, velocity: 80 };
    if (beat % 1 !== 0) return [hat];
    const drum = (beat + shift) % 2 === 0 ? ('kick' as const) : ('snare' as const);
    return [hat, { id: `${id}d${i}`, beat: beat + late, drum, velocity: 110 }];
  });

export function recordHandlers({
  core,
  edit,
  newId,
  held,
  reading,
  songDir,
  transport,
}: MockKit): MockHandlers {
  let atWork = false;
  let stopped = false;

  const drumTrack = (song: Song, id: string): Track => {
    const track = song.tracks.find((t) => t.id === id);
    if (!track) throw new Error(`No track ${id}`);
    if (track.kind !== 'drums') throw new Error(`Track ${track.name} is not a drum track`);
    return track;
  };
  const drumClip = (song: Song, id: string): { track: Track; clip: DrumClip } => {
    for (const track of song.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip?.kind === 'drums') return { track, clip };
    }
    throw new Error(`No clip ${id}`);
  };
  const inTheWay = (track: Track, start: number, end: number) =>
    track.clips.filter((c) => c.start < end - 1e-6 && c.start + c.length > start + 1e-6);

  /** The track that was named, else the first drum track that is free there, else a new one. */
  const target = (song: Song, end: number, start: number, named?: string, wanted?: Track) => {
    if (named !== undefined) {
      const track = drumTrack(song, named);
      const [first] = inTheWay(track, start, end);
      if (!first) return track;
      const bar = first.start / beatsPerBar(song.timeSig) + 1;
      throw new Error(
        `${track.name} already has clips in bars ${bar}. Pass replace: true to write over them`,
      );
    }
    const free = (t: Track) => t.kind === 'drums' && inTheWay(t, start, end).length === 0;
    const there = wanted && free(wanted) ? wanted : song.tracks.find(free);
    if (there) return there;
    const like = song.tracks.findLast((t) => t.kind === 'drums');
    const track = { ...structuredClone(like ?? song.tracks[0]!), id: newId('t'), kind: 'drums' };
    let name = 'DRUMS';
    for (let n = 2; song.tracks.some((t) => t.name === name); n++) name = `DRUMS ${n}`;
    Object.assign(track, { name, clips: [] });
    song.tracks.splice(
      like ? song.tracks.indexOf(like) + 1 : song.tracks.length,
      0,
      track as Track,
    );
    return track as Track;
  };

  return {
    'drums.fromRecord': async (a): Promise<DrumsFromRecordResult> => {
      const dir = songDir();
      if (transport().recording) throw new Error('Stop recording first');
      if (Math.abs(a.shift ?? 0) > 16) throw new Error('args.shift must be between -16 and 16');
      if (a.targetTrackId !== undefined) drumTrack(core.song, a.targetTrackId);
      if (a.instead !== undefined) {
        if (a.targetTrackId !== undefined)
          throw new Error('With instead leave targetTrackId, newTrack and replace out');
        drumClip(core.song, a.instead);
      }
      // One at a time, whoever has the other one read: an agent's shows only in its `reading` events.
      if (atWork || reading() !== null)
        throw new Error('Another record is being read: wait until it is done, or stop it first');
      const { title, bpm: found, sure, seconds, uncountable, timeSig } = recordOf(core);
      atWork = true;
      stopped = false;
      try {
        await held('drums.fromRecord');
      } finally {
        atWork = false;
        // The reading is over before the song has its drums, or the call its refusal.
        core.emit('reading', null);
      }
      if (stopped) throw new Error('Reading the record was stopped');
      const bpm: number = a.bpm ?? found;
      if (uncountable.includes(bpm)) throw new Error(`Its drums cannot be counted at ${bpm} bpm`);
      if (songDir() !== dir)
        throw new Error('Another song was opened meanwhile, so no drums were written');
      if (transport().recording) throw new Error('Stop recording first');

      const shift: number = a.shift ?? 0;
      const perBar = beatsPerBar(core.song.timeSig);
      // With a tempo of the player's own the bars are not in question.
      const fits = !timeSig || timeSig.join('/') === core.song.timeSig.join('/');
      const seemsIn = fits || a.bpm !== undefined ? null : timeSig;
      const bars = Math.max(1, Math.round((seconds * bpm) / 60 / perBar));
      const clip: DrumClip = {
        ...{ id: newId('c'), kind: 'drums', name: title, start: 0, length: bars * perBar },
        notes: [],
      };
      clip.notes = beatsOf(clip.length, a.feel === 'grid' ? 0 : 0.02, clip.id, shift);
      let trackId = '';
      let takesTempo = false;
      edit('Drums from a record', (song) => {
        const earlier = a.instead === undefined ? undefined : drumClip(song, a.instead);
        if (earlier) {
          clip.start = earlier.clip.start;
          earlier.track.clips = earlier.track.clips.filter((c) => c !== earlier.clip);
        }
        const empty = song.tracks.every((t) => t.clips.length === 0);
        takesTempo = a.tempo === undefined ? empty : a.tempo === 'record';
        if (takesTempo) song.tempo = bpm;
        const end = clip.start + clip.length;
        const track = target(song, end, clip.start, a.targetTrackId, earlier?.track);
        track.clips.push(clip);
        trackId = track.id;
      });
      const notes = clip.notes.length;
      const mine = a.bpm !== undefined || shift !== 0;
      return {
        ...{ trackId, clipId: clip.id, title, notes, bars, bpm, sure: mine ? 1 : sure, start: 2.1 },
        ...(seemsIn && { seemsIn }),
        // The core's shape (core/src/music/record-part.ts).
        summary:
          `The drums of ${title}: ${notes} hits in bars 1-${bars}. The record runs at ${bpm} bpm` +
          (takesTempo ? ', and so does the song now' : `, the song stays at ${core.song.tempo}`) +
          '. Its first bar with drums starts at 0:02.',
      };
    },
    'drums.stopReading': () => {
      if (!atWork) return { stopped: reading() !== null };
      stopped = true;
      core.holdCommand('drums.fromRecord', false);
      return { stopped: true };
    },
  };
}
