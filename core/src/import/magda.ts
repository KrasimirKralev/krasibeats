// Plans a MAGDA project (a .mgd file) as a song of this program. Pure: reading the
// file, checking the recordings and copying them is magda-files.ts. Which clip plays where follows
// MAGDA's own rules (its ClipOcclusion.cpp and ClipSnapshotCompiler.cpp); the notes of a
// drum grid become hits on the drums of this program's kit (its MidiEventList.cpp places them).
import { basename, extname, isAbsolute, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { UserError } from '../errors.ts';
import { cutRange, placeClip } from '../model/clip-core.ts';
import { GM_TO_DRUM } from '../model/drum-ops.ts';
import { newId } from '../model/ids.ts';
import { isTimeSig, MAX_BEAT, TEMPO } from '../model/limits.ts';
import { clipEnd } from '../model/lookup.ts';
import { cutToBytes, isSafeTakeFile } from '../model/paths.ts';
import {
  createSong,
  defaultInput,
  defaultTrackSession,
  makeTrack,
  tidySong,
} from '../model/song-factory.ts';
import { EPS, MIN_CLIP_BEATS, secondsPerBeat } from '../model/time.ts';
import { SILENT_DB, TRACK_COLORS } from '../model/types.ts';
import type {
  AudioClip,
  DrumClip,
  DrumId,
  DrumNote,
  Song,
  Track,
  TrackInput,
} from '../model/types.ts';

/** A project file is a few hundred kB; anything near this is something else. */
export const MAX_PROJECT_BYTES = 64 * 1024 * 1024;

// The ranges the commands allow (song-defs.ts, clip-defs.ts): a plan is saved past them.
const MAX_TRACK_DB = 6;
const CLIP_DB = { min: -60, max: 12 };
const MAX_FADE_SECONDS = 600;
const MAX_NAME = 100;
/** MAGDA's offsets are whole samples: within two, the same audio simply goes on. */
const SEAM_SECONDS = 2 / 48000;
const FALLBACK_RATE = 48000;

// Track and clip kinds of MAGDA.
const MEDIA_TRACK = 0;
const GROUP_TRACK = 3;
const AUDIO_CLIP = 0;
const ARRANGEMENT = 0;
const DRUM_GRID = 'drumgrid';

export interface ImportFile {
  /** The recording of the MAGDA project (absolute). */
  path: string;
  /** Where it goes in the new song, e.g. "audio/Track 1_13.wav". */
  file: string;
  /** What the MAGDA project says its sample rate is; clip offsets were worked out with it. */
  sampleRate: number;
}

export interface ImportPlan {
  song: Song;
  /** Only the recordings something audible plays. */
  files: ImportFile[];
  /** What did not come over, in plain words. */
  warnings: string[];
  counts: { tracks: number; clips: number; files: number };
}

type Rec = Record<string, unknown>;

const rec = (value: unknown): Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));
const label = (value: unknown, fallback: string): string =>
  text(value)
    .replace(/[\u0000-\u001f]+/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
    .trim() || fallback;
const quoted = (names: Iterable<string>): string => [...names].map((n) => `"${n}"`).join(', ');
/** `track "A"` / `tracks "A", "B"`. */
const tracksNamed = (names: string[]): string =>
  `${names.length === 1 ? 'track' : 'tracks'} ${quoted(names)}`;
/** "1 clip is" / "3 clips are". */
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const notAProject = (): UserError => new UserError('That file is not a MAGDA project (.mgd)');

/** The project as saved: zlib-compressed JSON (a plain JSON file is read too). */
export function decodeMagdaProject(bytes: Buffer, maxBytes = MAX_PROJECT_BYTES): unknown {
  let json: string;
  try {
    json = inflateSync(bytes, { maxOutputLength: maxBytes }).toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new UserError('That project file is too big to import');
    }
    json = bytes.toString('utf8');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw notAProject();
  }
  const doc = rec(raw);
  const shaped =
    typeof doc.project === 'object' &&
    doc.project !== null &&
    Array.isArray(doc.tracks) &&
    Array.isArray(doc.clips);
  if (!shaped) throw notAProject();
  return raw;
}

interface Source {
  path: string;
  sampleRate: number;
  /** Why it cannot be used, or null. */
  problem: string | null;
}

/** One audio piece on its way through the stack: which recording, and what the report needs. */
interface Ticket {
  source: Source;
  clipName: string;
  /** Stretched, pitched, reversed or looped in MAGDA: plays plain here. */
  plain: boolean;
  /** Uses a clip setting this program does not have. */
  odd: boolean;
}

function inputOf(device: unknown): TrackInput {
  const name = text(device);
  if (name === 'stereo:Input 1') return 'in12';
  if (name === 'Input 2') return 'in2';
  return 'in1';
}

function hasNotes(clip: Rec): boolean {
  if (list(clip.midiNotes).length > 0) return true;
  return list(rec(clip.midi).takes).some((take) => list(rec(take).notes).length > 0);
}

/** Bottom to top: stack order, then clip id (MAGDA's clipSitsBelow). */
function bottomToTop(a: Rec, b: Rec): number {
  return num(a.stackOrder, 0) - num(b.stackOrder, 0) || num(a.id, 0) - num(b.id, 0);
}

function audioBeatsOn(track: Track): number {
  return track.clips.reduce((sum, clip) => sum + (clip.kind === 'audio' ? clip.length : 0), 0);
}

/** One pad of MAGDA's drum grid. */
interface Pad {
  /** The name of its sample, e.g. "HiHatClosed-3". */
  name: string;
  /** False when it is muted, or when another pad is soloed. */
  sounds: boolean;
}

interface DrumGrid {
  pads: Map<number, Pad>;
  /** Switched off (bypassed): MAGDA plays none of its notes. */
  off: boolean;
}

const isDrumGrid = (element: unknown): boolean =>
  text(rec(rec(element).device).pluginId) === DRUM_GRID;

/** The drum grid on a MAGDA track: which note plays which pad. */
function drumGridOf(track: Rec): DrumGrid | null {
  const element = list(track.chainElements).find(isDrumGrid);
  if (element === undefined) return null;
  const device = rec(rec(element).device);
  const chains = list(rec(device.pads).chains).map(rec);
  const solo = chains.some((chain) => chain.solo === true);
  const pads = new Map<number, Pad>();
  for (const chain of chains) {
    const low = num(chain.lowNote, Number.NaN);
    const high = num(chain.highNote, low);
    const sample = rec(rec(list(chain.elements)[0]).device);
    const pad: Pad = {
      name: label(sample.name, label(chain.name, `note ${low}`)),
      sounds: chain.muted !== true && (!solo || chain.solo === true),
    };
    for (let note = Math.max(0, Math.ceil(low)); note <= Math.min(127, high); note++) {
      if (!pads.has(note)) pads.set(note, pad);
    }
  }
  return { pads, off: device.bypassed === true };
}

/** The drum a pad plays, by the name of its sound. In this order: a "CrashRide" is a ride. */
const PAD_DRUMS: [RegExp, DrumId][] = [
  [/kick|bass ?drum/i, 'kick'],
  [/hat.*(closed|foot|pedal)|(closed|foot|pedal).*hat/i, 'hatClosed'],
  [/hat/i, 'hatOpen'],
  [/tom.*high|high ?tom/i, 'tomHigh'],
  [/tom.*mid|mid ?tom/i, 'tomMid'],
  [/tom.*(low|floor)|(low|floor) ?tom/i, 'tomFloor'],
  [/ride/i, 'ride'],
  [/snare|rim/i, 'snare'],
  [/crash|splash|china/i, 'crash'],
];
/** Sounds this kit does not have, the drum that stands in for each, and what to call it. */
const STAND_INS: [RegExp, DrumId, string][] = [[/clave|stick/i, 'hatClosed', 'closed hi-hat']];

interface StandIn {
  pad: string;
  as: string;
}

interface DrumReport {
  /** By note id: hits that play on another drum than the old pad's sound. */
  standIns: Map<string, StandIn>;
  /** By pad name: hits whose sound has no drum in this kit. */
  noDrum: Map<string, number>;
}

/**
 * A MIDI clip on a drum grid track as a drum clip: its [from, to), each note on the drum its pad
 * is named after. A note without a pad or on a silent pad plays nothing in MAGDA either.
 */
function drumClipOf(
  clip: Rec,
  grid: DrumGrid,
  name: string,
  span: { start: number; from: number; to: number },
  report: DrumReport,
): DrumClip {
  const length = span.to - span.from;
  // Where content beat 0 lies, seen from the clip's left edge (the old MidiEventList.cpp).
  const shift =
    span.start - Math.max(0, num(clip.midiTrimOffset, 0)) - num(clip.midiOffset, 0) - span.from;
  const notes: DrumNote[] = [];
  for (const old of list(clip.midiNotes).map(rec)) {
    const number = num(old.noteNumber, Number.NaN);
    const beat = num(old.startBeat, Number.NaN) + shift;
    const pad = grid.pads.get(number);
    if (!pad?.sounds || !(beat >= -EPS && beat < length - EPS)) continue;
    const named = PAD_DRUMS.find(([sound]) => sound.test(pad.name));
    const standIn = named ? undefined : STAND_INS.find(([sound]) => sound.test(pad.name));
    const drum = named?.[1] ?? standIn?.[1] ?? GM_TO_DRUM[number];
    if (!drum) {
      report.noDrum.set(pad.name, (report.noDrum.get(pad.name) ?? 0) + 1);
      continue;
    }
    const at = Math.max(0, beat);
    const velocity = clamp(Math.round(num(old.velocity, 100)), 1, 127);
    // Two pads of one drum on one beat (two strengths of a kick): one hit, the louder.
    const same = notes.find((n) => n.drum === drum && Math.abs(n.beat - at) < EPS);
    if (same) {
      same.velocity = Math.max(same.velocity, velocity);
      continue;
    }
    const note: DrumNote = { id: newId('note'), beat: at, drum, velocity };
    notes.push(note);
    if (standIn) report.standIns.set(note.id, { pad: pad.name, as: standIn[2] });
  }
  return {
    id: newId('clip'),
    kind: 'drums',
    name: label(clip.name, name),
    start: span.from,
    length,
    notes,
  };
}

function isPlain(clip: Rec, event: Rec): boolean {
  return (
    Math.abs(num(event.speedRatio, 1) - 1) > 1e-9 ||
    num(event.pitchChange, 0) !== 0 ||
    num(event.transpose, 0) !== 0 ||
    event.reversed === true ||
    event.warpEnabled === true ||
    event.autoTempo === true ||
    event.analogPitch === true ||
    clip.loopEnabled === true
  );
}

function isOdd(clip: Rec, event: Rec): boolean {
  return (
    num(clip.pan, 0) !== 0 ||
    list(event.gainEnvelope).length > 0 ||
    event.leftChannelActive === false ||
    event.rightChannelActive === false
  );
}

/** A plain, unused file name for audio/: no path pieces, at most 200 bytes. */
function takeFileName(path: string, taken: Set<string>): string {
  const tidy = (part: string) => part.replace(/[\u0000-\u001f/\\:*?"<>|]/g, '_');
  const ext = cutToBytes(tidy(extname(path)), 16);
  const stem = tidy(basename(path, extname(path))).trim() || 'audio';
  const base = cutToBytes(stem, 190 - Buffer.byteLength(ext));
  let name = base + ext;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}${ext}`;
  taken.add(name.toLowerCase());
  return `audio/${name}`;
}

/** Joins pieces that follow each other in time and in the same recording, with nothing between. */
function joinPieces(clips: AudioClip[], tempo: number): AudioClip[] {
  const spb = secondsPerBeat(tempo);
  const out: AudioClip[] = [];
  for (const clip of clips) {
    const prev = out.at(-1);
    const a = prev?.takes[0];
    const b = clip.takes[0]!;
    const goesOn =
      prev !== undefined &&
      a !== undefined &&
      a.file === b.file &&
      Math.abs(clipEnd(prev) - clip.start) <= EPS &&
      prev.gain === clip.gain &&
      prev.fadeOut === 0 &&
      clip.fadeIn === 0 &&
      Math.abs(a.offset + prev.length * spb - b.offset) <= SEAM_SECONDS;
    if (goesOn) {
      prev.length = clipEnd(clip) - prev.start;
      prev.fadeOut = clip.fadeOut;
    } else {
      out.push(clip);
    }
  }
  return out;
}

/**
 * The song a project becomes. `fileProblem` says why a recording cannot be used (null = fine);
 * clips that play such a recording are left out and named in `warnings`.
 */
export function planMagdaImport(
  raw: unknown,
  projectDir: string,
  fileProblem: (path: string) => string | null,
): ImportPlan {
  const doc = rec(raw);
  const info = rec(doc.project);
  const warnings: string[] = [];

  const song = createSong(label(info.name, 'Imported song'));
  const tempo = num(info.tempo, 120);
  song.tempo = clamp(tempo, TEMPO.min, TEMPO.max);
  if (song.tempo !== tempo) {
    warnings.push(`The MAGDA project runs at ${tempo} BPM; this song is set to ${song.tempo}`);
  }
  if (info.timeSignature !== undefined) {
    const [beats, value] = list(info.timeSignature);
    const timeSig = [beats, value];
    if (isTimeSig(timeSig)) song.timeSig = timeSig;
    else {
      warnings.push(
        `Time signature ${String(beats)}/${String(value)} is not possible here; the song is in 4/4`,
      );
    }
  }
  song.tracks = [];
  song.session.tracks = {};
  const spb = secondsPerBeat(song.tempo);

  const sources = new Map<number, Source>();
  for (const entry of list(doc.sources).map(rec)) {
    const filePath = text(entry.filePath);
    if (!filePath || typeof entry.id !== 'number') continue;
    const path = isAbsolute(filePath) ? resolve(filePath) : resolve(projectDir, filePath);
    const rate = num(entry.sampleRate, 0);
    sources.set(entry.id, {
      path,
      sampleRate: rate > 0 ? rate : FALLBACK_RATE,
      problem: fileProblem(path),
    });
  }

  const allTracks = list(doc.tracks).map(rec);
  const allClips = list(doc.clips).map(rec);
  const tickets: Ticket[] = [];
  let noteClips = 0;
  const noteOnlyTracks: string[] = [];
  let midiCovers = 0;
  const midiCovered = new Set<string>();
  let playTogether = 0;
  let noSource = 0;
  const withEffects: string[] = [];
  const drumTracks: string[] = [];
  const gridsOff: string[] = [];
  const loopedDrums: string[] = [];
  const drumReport: DrumReport = { standIns: new Map(), noDrum: new Map() };
  const isAudio = (clip: Rec): boolean => num(clip.type, AUDIO_CLIP) === AUDIO_CLIP;

  for (const old of allTracks) {
    if (num(old.type, MEDIA_TRACK) !== MEDIA_TRACK) continue;
    const lane = allClips
      .filter((c) => c.trackId === old.id && num(c.view, ARRANGEMENT) === ARRANGEMENT)
      .sort(bottomToTop);
    const name = label(old.name, `Track ${song.tracks.length + 1}`);
    const grid = drumGridOf(old);
    const hasAudio = lane.some(isAudio);
    const notes = lane.filter((c) => !isAudio(c) && hasNotes(c)).length;
    if (!grid) {
      noteClips += notes;
      if (notes > 0 && !hasAudio) {
        // Notes for an instrument this program does not have: an empty audio track would mislead.
        noteOnlyTracks.push(name);
        continue;
      }
    }

    // Recordings and drum clips share one lane while the stack is flattened: the clip on top
    // silences what is under it, whatever the two hold.
    const stack = makeTrack('audio', name, TRACK_COLORS[0]!);
    for (const clip of lane) {
      if (clip.enabled === false) continue;
      const placement = rec(clip.placement);
      const start = num(placement.startBeat, Number.NaN);
      const from = Math.max(0, start);
      const to = Math.min(MAX_BEAT, start + num(placement.lengthBeats, Number.NaN));
      // Shorter than a tick cannot be kept; cutting its hole would only leave a click.
      if (!(to - from >= MIN_CLIP_BEATS)) continue;
      if (clip.overlapPlaysBoth === true) playTogether += 1;

      // The clip on top owns its whole span, whatever it holds (a MIDI clip, a lost file).
      const before = audioBeatsOn(stack);
      cutRange(stack, from, to, song.tempo);
      if (!isAudio(clip)) {
        if (audioBeatsOn(stack) < before - EPS) {
          midiCovers += 1;
          midiCovered.add(name);
        }
        if (grid && hasNotes(clip)) {
          const drums = drumClipOf(clip, grid, name, { start, from, to }, drumReport);
          if (clip.loopEnabled === true) loopedDrums.push(drums.name);
          placeClip(stack, drums, song.tempo);
        }
        continue;
      }

      for (const event of list(rec(clip.audio).events).map(rec)) {
        const eventStart = start + num(event.startBeat, 0);
        const pieceFrom = Math.max(from, eventStart);
        const pieceTo = Math.min(to, eventStart + num(event.lengthBeats, 0));
        if (!(pieceTo - pieceFrom >= MIN_CLIP_BEATS)) continue;
        const source = sources.get(num(event.sourceId, Number.NaN));
        if (!source) {
          noSource += 1;
          continue;
        }
        tickets.push({
          source,
          clipName: label(clip.name, basename(source.path, extname(source.path))),
          plain: isPlain(clip, event),
          odd: isOdd(clip, event),
        });
        const seconds = (pieceTo - pieceFrom) * spb;
        const fadeIn = clamp(num(event.fadeInSeconds, 0), 0, Math.min(seconds, MAX_FADE_SECONDS));
        const anchor = Number(event.anchorSamples ?? 0);
        const piece: AudioClip = {
          id: newId('clip'),
          kind: 'audio',
          name: tickets.at(-1)!.clipName,
          start: pieceFrom,
          length: pieceTo - pieceFrom,
          gain: clamp(
            num(clip.volumeDB, 0) + num(clip.gainDB, 0) + num(event.gainDB, 0),
            CLIP_DB.min,
            CLIP_DB.max,
          ),
          fadeIn,
          fadeOut: clamp(
            num(event.fadeOutSeconds, 0),
            0,
            Math.min(seconds - fadeIn, MAX_FADE_SECONDS),
          ),
          takes: [
            {
              id: newId('take'),
              // A ticket number until the stack is flat; the real file name follows below.
              file: `#${tickets.length - 1}`,
              offset:
                (Number.isFinite(anchor) ? anchor : 0) / source.sampleRate +
                (pieceFrom - eventStart) * spb,
            },
          ],
          activeTake: 0,
        };
        placeClip(stack, piece, song.tempo);
      }
    }

    // The lane becomes a track for its recordings, a drum track for its hits, or both.
    const gain = num(old.volume, 1);
    const db = gain > 0 ? 20 * Math.log10(gain) : SILENT_DB;
    if (db > MAX_TRACK_DB + 0.005) {
      warnings.push(
        `Track "${name}" was at +${db.toFixed(1)} dB; the fader here stops at +${MAX_TRACK_DB} dB`,
      );
    }
    const add = (kind: Track['kind'], trackName: string, input: TrackInput, mute: boolean) => {
      const color = TRACK_COLORS[song.tracks.length % TRACK_COLORS.length]!;
      const track = makeTrack(kind, trackName, color);
      track.volume = Math.round(clamp(db, SILENT_DB, MAX_TRACK_DB) * 100) / 100;
      track.pan = clamp(num(old.pan, 0), -1, 1);
      track.clips = stack.clips.filter((clip) => clip.kind === kind);
      song.tracks.push(track);
      song.session.tracks[track.id] = {
        ...defaultTrackSession(input),
        mute,
        solo: old.soloed === true,
      };
    };
    const muted = old.muted === true;
    const audioToo = hasAudio || !grid;
    if (audioToo) add('audio', name, inputOf(old.audioInputDevice), muted);
    if (grid && (notes > 0 || !hasAudio)) {
      const drumsName = audioToo ? `${name.slice(0, MAX_NAME - 6).trim()} drums` : name;
      add('drums', drumsName, defaultInput('drums'), muted || grid.off);
      if (notes > 0) drumTracks.push(name);
      if (grid.off) gridsOff.push(name);
    }
    const chain = list(old.chainElements).filter((element) => !isDrumGrid(element));
    const extras = [chain, old.postFxChainElements, old.sends];
    if (extras.some((e) => list(e).length > 0)) withEffects.push(name);
  }

  // What is left on the tracks is what MAGDA plays. Give it its files and its report.
  const ticketOf = (clip: AudioClip): Ticket => tickets[Number(clip.takes[0]!.file.slice(1))]!;
  // Counted by ticket: a clip cut in two by one on top of it is still one clip in MAGDA.
  const lost = new Map<Source, Set<Ticket>>();
  const plain = new Set<string>();
  const oddOnes = new Set<Ticket>();
  const used = new Set<Source>();
  for (const track of song.tracks) {
    if (track.kind !== 'audio') continue;
    track.clips = (track.clips as AudioClip[]).filter((clip) => {
      const ticket = ticketOf(clip);
      if (ticket.source.problem !== null) {
        if (!lost.has(ticket.source)) lost.set(ticket.source, new Set());
        lost.get(ticket.source)!.add(ticket);
        return false;
      }
      if (ticket.plain) plain.add(ticket.clipName);
      if (ticket.odd) oddOnes.add(ticket);
      used.add(ticket.source);
      return true;
    });
  }
  const odd = oddOnes.size;
  const names = new Map<Source, string>();
  const taken = new Set<string>();
  const files: ImportFile[] = [];
  for (const source of sources.values()) {
    if (!used.has(source) || names.has(source)) continue;
    const file = takeFileName(source.path, taken);
    names.set(source, file);
    files.push({ path: source.path, file, sampleRate: source.sampleRate });
  }
  for (const track of song.tracks) {
    if (track.kind !== 'audio') continue;
    for (const clip of track.clips as AudioClip[]) {
      clip.takes[0]!.file = names.get(ticketOf(clip).source)!;
    }
    track.clips = joinPieces(track.clips as AudioClip[], song.tempo);
  }
  tidySong(song);
  const everyClip = song.tracks.flatMap((t) => t.clips);
  const stray = everyClip.find((c) => c.kind === 'audio' && !isSafeTakeFile(c.takes[0]?.file));
  if (stray) throw new Error(`Import left clip ${stray.name} without a file`);
  // Counted on what is left: a hit under a clip on top of it does not play, so it is not named.
  const standIns = new Map<string, { hits: number; as: string }>();
  for (const clip of everyClip) {
    if (clip.kind !== 'drums') continue;
    for (const note of clip.notes) {
      const standIn = drumReport.standIns.get(note.id);
      if (!standIn) continue;
      const seen = standIns.get(standIn.pad) ?? { hits: 0, as: standIn.as };
      seen.hits += 1;
      standIns.set(standIn.pad, seen);
    }
  }

  for (const [source, hit] of lost) {
    const n = hit.size;
    warnings.push(
      `"${basename(source.path)}" ${source.problem}: ` +
        `${count(n, 'clip that plays it is', 'clips that play it are')} left out`,
    );
  }
  if (noSource > 0) {
    warnings.push(
      `${count(noSource, 'clip names', 'clips name')} a recording the MAGDA project does not list ` +
        `and ${noSource === 1 ? 'is' : 'are'} left out`,
    );
  }
  if (noteClips > 0) {
    const leftOut =
      noteOnlyTracks.length > 0
        ? ` (${tracksNamed(noteOnlyTracks)} ${noteOnlyTracks.length === 1 ? 'is' : 'are'} left out)`
        : '';
    warnings.push(
      `${count(noteClips, 'clip with notes that are not drums is', 'clips with notes that are not drums are')} ` +
        `not brought over${leftOut}`,
    );
  }
  if (drumTracks.length > 0) {
    warnings.push(
      `The drums of ${quoted(drumTracks)} play on the drum kit of this program: they sound ` +
        'different, and the levels of single pads are not brought over',
    );
  }
  for (const name of gridsOff) {
    warnings.push(
      `The drum grid of "${name}" is switched off in the MAGDA project: its track is muted here`,
    );
  }
  for (const [pad, { hits, as }] of standIns) {
    warnings.push(
      `${count(hits, 'hit', 'hits')} of "${pad}" ${hits === 1 ? 'plays' : 'play'} as ${as}: ` +
        'this kit has no such sound',
    );
  }
  for (const [pad, hits] of drumReport.noDrum) {
    warnings.push(
      `${count(hits, 'hit', 'hits')} of "${pad}" ${hits === 1 ? 'has' : 'have'} no drum in this ` +
        `kit and ${hits === 1 ? 'is' : 'are'} left out`,
    );
  }
  if (loopedDrums.length > 0) {
    warnings.push(
      loopedDrums.length === 1
        ? `Drum clip ${quoted(loopedDrums)} is looped in MAGDA; here its hits play once`
        : `Drum clips ${quoted(loopedDrums)} are looped in MAGDA; ` + 'here their hits play once',
    );
  }
  if (midiCovers > 0) {
    warnings.push(
      `${count(midiCovers, 'MIDI clip lies', 'MIDI clips lie')} over audio on ` +
        `${quoted(midiCovered)}: MAGDA keeps that audio silent, so it is silent here too`,
    );
  }
  if (plain.size > 0) {
    const shown = quoted([...plain].slice(0, 5)) + (plain.size > 5 ? ' and more' : '');
    warnings.push(
      plain.size === 1
        ? `Clip ${shown} is stretched, pitched, reversed or looped in MAGDA; ` +
            'here it plays at its recorded speed, straight through'
        : `Clips ${shown} are stretched, pitched, reversed or looped in MAGDA; ` +
            'here they play at their recorded speed, straight through',
    );
  }
  if (playTogether > 0) {
    warnings.push(
      `${count(playTogether, 'clip is', 'clips are')} set to play together with what lies under ` +
        'it; here only the clip on top plays',
    );
  }
  if (odd > 0) {
    warnings.push(
      `${count(odd, 'clip uses', 'clips use')} a clip pan, a volume curve or one channel only; ` +
        `here ${odd === 1 ? 'it plays' : 'they play'} plain`,
    );
  }
  if (withEffects.length > 0) {
    warnings.push(
      `Effects, instruments and sends are not brought over (${tracksNamed(withEffects)})`,
    );
  }
  if (allTracks.some((t) => t.type === GROUP_TRACK)) {
    warnings.push(
      'Group tracks are not brought over; the tracks inside them play at their own volume',
    );
  }
  if (list(rec(doc.automation).lanes).length > 0) warnings.push('Automation is not brought over');

  const clips = song.tracks.reduce((sum, track) => sum + track.clips.length, 0);
  return {
    song,
    files,
    warnings,
    counts: { tracks: song.tracks.length, clips, files: files.length },
  };
}
