// Opening a song file: what it must hold before the program trusts it. The folder may come from
// somebody else, or from another program (docs/song-format.md). What is missing gets what a new
// song has there; what cannot be is refused in a sentence that names the place. Numbers are checked
// against their ranges only where a wild one would do harm.
import { UserError } from '../errors.ts';
import { defaultParams } from './effects.ts';
import { isId, newId } from './ids.ts';
import {
  isBeat,
  isLength,
  isSampleRate,
  isTempo,
  isTimeSig,
  MAX_BEAT,
  SAMPLE_RATE,
  TEMPO,
} from './limits.ts';
import { tidyGroups } from './groups.ts';
import { isSafeTakeFile } from './paths.ts';
import {
  createSong,
  defaultGroupSession,
  defaultInput,
  defaultTrackSession,
  reconcileSession,
} from './song-factory.ts';
import { EPS } from './time.ts';
import { EFFECT_TYPES, INPUTS, SILENT_DB, TRACK_COLORS } from './types.ts';
import type { AudioClip, Clip, DrumClip, Effect, Song, Track } from './types.ts';

interface Rule {
  /** The field in words. */
  label: string;
  ok: (value: unknown) => boolean;
  /** What it must be, in words. */
  wanted: string;
  /** What a file without it gets; without this, such a file is refused. */
  or?: (() => unknown) | undefined;
}
type Rules = Record<string, Rule>;

const isThing = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const rule = (label: string, ok: Rule['ok'], wanted: string, or?: () => unknown): Rule => ({
  label,
  ok,
  wanted,
  or,
});
const given = (value: unknown) => (value === undefined ? undefined : () => value);
const number = (label: string, or?: number) =>
  rule(label, (v) => Number.isFinite(v), 'a number', given(or));
// An export writes up to the end of the last clip: with one far enough out, until the disk is full.
const A_BEAT = `a beat from 0 to ${MAX_BEAT}`;
const beat = (label: string, or?: number) => rule(label, isBeat, A_BEAT, given(or));
const text = (label: string, or?: string) =>
  rule(label, (v) => typeof v === 'string', 'a text', given(or));
const yesNo = (label: string, or: boolean) =>
  rule(label, (v) => typeof v === 'boolean', 'true or false', given(or));
const list = (label: string, or?: () => unknown[]) => rule(label, Array.isArray, 'a list', or);
const object = (label: string, or: () => object) => rule(label, isThing, 'an object', or);
const oneOf = (label: string, words: readonly unknown[], or?: unknown) =>
  rule(
    label,
    (v) => words.includes(v),
    `${words.slice(0, -1).join(', ')} or ${String(words.at(-1))}`,
    given(or),
  );
// Ids become words the agent reads and the names of entries, so any text will not do.
const id = (prefix: string) =>
  rule('id', isId, 'up to 64 letters, digits, - and _', () => newId(prefix));

const TRACK: Rules = {
  id: id('trk'),
  name: text('name', 'TRACK'),
  kind: oneOf('kind', ['audio', 'drums']),
  color: oneOf('color', TRACK_COLORS, TRACK_COLORS[0]),
  volume: number('volume', 0),
  pan: number('pan', 0),
  reverbSend: number('reverb send', SILENT_DB),
  effects: list('list of effects', () => []),
  clips: list('list of clips', () => []),
};
/** Commands take these where they take a track or a group. */
const NOT_A_TRACK = ['reverb', 'master', 'grid'];
const OWN_ID: Rules = {
  id: rule(
    'id',
    (v) => !NOT_A_TRACK.includes(v as string),
    'one of its own: that word names something else',
  ),
};
/** Asked only of a track that names one. A group that is not there is left out later. */
const IN_GROUP: Rules = {
  groupId: rule('group', (v) => typeof v === 'string', 'the id of a group'),
};
const GROUP: Rules = {
  id: id('grp'),
  name: text('name', 'GROUP'),
  color: oneOf('color', TRACK_COLORS, TRACK_COLORS[0]),
};
const EFFECT: Rules = {
  id: id('fx'),
  type: oneOf('type', EFFECT_TYPES),
  on: yesNo('switch', true),
  params: object('list of settings', () => ({})),
};
const CLIP: Rules = {
  id: id('clip'),
  kind: oneOf('kind', ['audio', 'drums']),
  name: text('name', 'Clip'),
  start: beat('start'),
  length: rule('length', isLength, `more than 0 and at most ${MAX_BEAT} beats`),
};
const AUDIO_CLIP: Rules = {
  gain: number('gain', 0),
  fadeIn: number('fade-in', 0),
  fadeOut: number('fade-out', 0),
  takes: rule(
    'list of takes',
    (v) => Array.isArray(v) && v.length > 0,
    'a list with at least one take',
  ),
};
const TAKE: Rules = { id: id('take'), offset: number('offset', 0) };
const HIT: Rules = {
  id: id('note'),
  // Older files can have a hit on the line of a cut a rounding error before its clip.
  beat: rule('beat', (v) => isBeat(typeof v === 'number' && v > -EPS ? Math.max(0, v) : v), A_BEAT),
  // A drum this version does not know stays in the song and is not played.
  drum: text('drum'),
  velocity: number('velocity', 100),
};
const MARKER: Rules = { id: id('mark'), beat: beat('beat'), name: text('name', 'MARKER') };

/** A value as it stands in the file, short enough for a message. */
function shown(value: unknown): string {
  const words = typeof value === 'number' ? String(value) : JSON.stringify(value);
  return words.length > 60 ? `${words.slice(0, 60)}…` : words;
}

function refuse(what: string, value: unknown, wanted: string): never {
  const is = value === undefined ? 'missing' : `${shown(value)}, not ${wanted}`;
  throw new UserError(`song.json cannot be right: ${what} is ${is}`);
}

/** Checks the fields of one thing and gives it what it lacks (JSON has null for "no number"). */
function fill(thing: unknown, where: string, rules: Rules): void {
  if (!isThing(thing)) refuse(where, thing, 'an object');
  for (const [key, { label, ok, wanted, or }] of Object.entries(rules)) {
    if (or && (thing[key] === undefined || thing[key] === null)) thing[key] = or();
    else if (!ok(thing[key])) refuse(`the ${label} of ${where}`, thing[key], wanted);
  }
}

function checkEffects(effects: Effect[], where: string): void {
  effects.forEach((effect, i) => {
    const at = `effect ${i + 1} of ${where}`;
    fill(effect, at, EFFECT);
    for (const [name, value] of Object.entries(defaultParams(effect.type))) {
      effect.params[name] ??= value;
    }
    for (const [name, value] of Object.entries(effect.params)) {
      if (!Number.isFinite(value)) refuse(`the setting ${shown(name)} of ${at}`, value, 'a number');
    }
  });
}

function checkAudioClip(clip: AudioClip, where: string): void {
  fill(clip, where, AUDIO_CLIP);
  const { takes } = clip;
  takes.forEach((take, i) => {
    fill(take, `take ${i + 1} of ${where}`, TAKE);
    if (isSafeTakeFile(take.file)) return;
    throw new UserError(
      `song.json has a take file that is not a plain file name inside audio/: ` +
        JSON.stringify(String(take.file)).slice(0, 80),
    );
  });
  const isTake = (v: unknown) => Number.isInteger(v) && takes[v as number] !== undefined;
  fill(clip, where, {
    activeTake: rule('active take', isTake, 'the number of one of its takes, from 0', () => 0),
  });
}

function checkDrumClip(clip: DrumClip, where: string): void {
  fill(clip, where, { notes: list('list of hits', () => []) });
  clip.notes.forEach((hit, i) => {
    fill(hit, `hit ${i + 1} of ${where}`, HIT);
    hit.beat = Math.max(0, hit.beat);
  });
}

function checkTrack(track: Track, where: string): void {
  fill(track, where, TRACK);
  fill(track, where, OWN_ID);
  if (track.groupId != null) fill(track, where, IN_GROUP);
  checkEffects(track.effects, where);
  track.clips.forEach((clip: Clip, i) => {
    const at = `clip ${i + 1} of ${where}`;
    fill(clip, at, CLIP);
    if (clip.kind === 'audio') checkAudioClip(clip, at);
    else checkDrumClip(clip, at);
  });
}

function checkSession({ session, tracks, groups }: Song, fresh: Song['session']): void {
  fill(session, 'the session', {
    loop: object('loop', () => fresh.loop),
    click: yesNo('click', fresh.click),
    countInBars: oneOf('count-in', [0, 1, 2], fresh.countInBars),
    tracks: object('list of switches', () => ({})),
    groups: object('list of group switches', () => ({})),
  });
  fill(session.loop, 'the loop', {
    on: yesNo('switch', fresh.loop.on),
    start: beat('start', fresh.loop.start),
    end: beat('end', fresh.loop.end),
  });
  tracks.forEach((track, i) => {
    const switches = session.tracks[track.id];
    if (switches === undefined) return;
    const off = defaultTrackSession(defaultInput(track.kind));
    fill(switches, `the switches of track ${i + 1}`, {
      input: oneOf('input', INPUTS, off.input),
      armed: yesNo('arm switch', off.armed),
      monitor: yesNo('monitor switch', off.monitor),
      mute: yesNo('mute switch', off.mute),
      solo: yesNo('solo switch', off.solo),
    });
  });
  groups.forEach((group, i) => {
    const switches = session.groups[group.id];
    if (switches === undefined) return;
    const off = defaultGroupSession();
    fill(switches, `the switches of group ${i + 1}`, {
      open: yesNo('open switch', off.open),
      mute: yesNo('mute switch', off.mute),
      solo: yesNo('solo switch', off.solo),
    });
  });
}

/** A parsed song.json as a song: checked, and filled where something is missing. */
export function loadSong(raw: unknown): Song {
  if (!isThing(raw)) throw new UserError('song.json is not an object');
  if (raw.format !== 'krasibeats-song') throw new UserError('Not a KrasiBeats song');
  if (raw.version !== 1) throw new UserError(`Unsupported song version ${String(raw.version)}`);
  const fresh = createSong('New Song');
  fill(raw, 'the song', {
    id: id('song'),
    name: text('name', fresh.name),
    tempo: rule('tempo', isTempo, `${TEMPO.min} to ${TEMPO.max} BPM`),
    // The window draws a line for every bar: one of almost no beats, or of a billion, never ends.
    timeSig: rule('time signature', isTimeSig, 'two whole numbers such as 4 and 4'),
    // It goes into the text of ffmpeg's filters, where more than a number would be more filters.
    sampleRate: rule(
      'sample rate',
      isSampleRate,
      `a whole number from ${SAMPLE_RATE.min} to ${SAMPLE_RATE.max}`,
    ),
    tracks: list('list of tracks'),
    groups: list('list of groups', () => []),
    reverb: object('reverb', () => fresh.reverb),
    master: object('master', () => fresh.master),
    markers: list('list of markers', () => []),
    session: object('session', () => ({})),
  });
  const song = raw as unknown as Song;
  for (const bus of ['reverb', 'master'] as const) {
    fill(song[bus], `the ${bus}`, {
      volume: number('volume', 0),
      effects: list('list of effects', () => fresh[bus].effects),
    });
    checkEffects(song[bus].effects, `the ${bus}`);
  }
  song.markers.forEach((marker, i) => fill(marker, `marker ${i + 1}`, MARKER));
  song.groups.forEach((group, i) => {
    fill(group, `group ${i + 1}`, GROUP);
    fill(group, `group ${i + 1}`, OWN_ID);
  });
  song.tracks.forEach((track, i) => checkTrack(track, `track ${i + 1}`));
  checkSession(song, fresh.session);
  tidyGroups(song);
  reconcileSession(song);
  return song;
}
