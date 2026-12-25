// The after-battery: drums, bass, hearing and sync through the real agent (docs/api.md). Each case
// judges the song (and the files a written bass leaves beside its WAV) against what the made song
// really holds (battery-songs.ts truth). Never by the reply, except case "key-and-tuning", whose
// answer IS the reply (the tonic it names).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { forEachWavBlock, readWavInfo } from '../../core/src/audio/wav.ts';
import { beatsPerBar } from '../../core/src/model/time.ts';
import type { AudioClip, Song, Track } from '../../core/src/model/types.ts';
import { diffPaths, mustTrack, trackNamed } from './battery-check.ts';
import { fail, note, pass, unchanged } from './battery-cases.ts';
import type { Case, CaseHelpers, CheckContext, CheckResult } from './battery-cases.ts';
import { WRITTEN_BASS } from './battery-songs.ts';

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Other spellings a reply may use for the same tonic. */
const ALIASES: Record<number, string[]> = {
  1: ['C#', 'Db'],
  3: ['Eb', 'D#'],
  6: ['F#', 'Gb'],
  8: ['Ab', 'G#'],
  10: ['Bb', 'A#'],
};
const pc = (midi: number) => ((Math.round(midi) % 12) + 12) % 12;
/** Inside a span, not on its edges (a stop hit together with the last chord is fine). */
const EDGE = 0.1;

const trackId = (song: Song, name: string) => mustTrack(song, name).id;

// ---- reading what a turn left ---------------------------------------------------------------

interface Hit {
  /** Note id (random per written note, never reused). */
  id: string;
  track: string;
  drum: string;
  beat: number;
  velocity: number;
}

function hits(song: Song): Hit[] {
  const out: Hit[] = [];
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      if (clip.kind !== 'drums') continue;
      for (const n of clip.notes) {
        if (n.beat >= clip.length - 1e-9) continue;
        out.push({
          id: n.id,
          track: track.name,
          drum: n.drum,
          beat: clip.start + n.beat,
          velocity: n.velocity,
        });
      }
    }
  }
  return out;
}

/** Same note, same drum, same place: an old hit. A rewrite gives new ids, even on old beats. */
const hitKey = (h: Hit) => `${h.id}|${h.drum}@${h.beat.toFixed(3)}`;

/** Hits the turn wrote (a written hit on the beat of an old hit still counts). */
function newHits(ctx: CheckContext): Hit[] {
  const old = new Set(hits(ctx.before).map(hitKey));
  return hits(ctx.after).filter((h) => !old.has(hitKey(h)));
}

const inside = (beat: number, p: { start: number; end: number }) =>
  beat > p.start + EDGE && beat < p.end - EDGE;

interface BassTake {
  file: string;
  /** `<file>.notes.json` as written by the bass writer, or null when there is none. */
  notesFile: { format?: string; notes?: { beat: number; length: number; midi: number }[] } | null;
}

interface BassClip {
  clipId: string;
  track: string;
  start: number;
  activeTake: number;
  takes: BassTake[];
  /** Peak of the active take's WAV in dBFS. */
  peakDb: number | null;
  seconds: number | null;
}

const isBassFile = (file: string) => /(^|\/)bass-[^/]*\.wav$/.test(file);

async function wavPeak(path: string): Promise<{ peakDb: number; seconds: number } | null> {
  try {
    const info = await readWavInfo(path);
    let peak = 0;
    await forEachWavBlock(path, info, 65536, (channels, frames) => {
      for (const ch of channels) {
        for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(ch[i]!));
      }
    });
    return {
      peakDb: peak > 0 ? 20 * Math.log10(peak) : -120,
      seconds: info.frames / info.sampleRate,
    };
  } catch {
    return null;
  }
}

/** Every audio clip with a bass-*.wav take: each take's notes file and the active take's peak. */
async function collectBass(h: CaseHelpers, after: Song): Promise<Record<string, unknown>> {
  const clips: BassClip[] = [];
  for (const track of after.tracks) {
    for (const clip of track.clips) {
      if (clip.kind !== 'audio' || !clip.takes.some((t) => isBassFile(t.file))) continue;
      const takes: BassTake[] = [];
      for (const take of clip.takes) {
        let notesFile: BassTake['notesFile'] = null;
        try {
          notesFile = JSON.parse(
            await readFile(join(h.songDir, `${take.file}.notes.json`), 'utf8'),
          ) as BassTake['notesFile'];
        } catch {
          // No notes file: the check says so.
        }
        takes.push({ file: take.file, notesFile });
      }
      const active = clip.takes[clip.activeTake];
      const wav = active ? await wavPeak(join(h.songDir, active.file)) : null;
      clips.push({
        clipId: clip.id,
        track: track.name,
        start: clip.start,
        activeTake: clip.activeTake,
        takes,
        peakDb: wav?.peakDb ?? null,
        seconds: wav?.seconds ?? null,
      });
    }
  }
  return { bass: clips };
}

/** What the core's own hearing says about a track (saved with the case's results). */
async function collectListen(h: CaseHelpers, after: Song, track: string) {
  try {
    const result = await h.call<{ text: string; data: unknown }>('analysis.listen', {
      trackId: trackId(after, track),
    });
    return { listen: result };
  } catch (error) {
    return { listenError: (error as Error).message };
  }
}

/** The tracks other than `except` must be exactly as before. */
function othersSame(ctx: CheckContext, except: (t: Track) => boolean): string | null {
  const strip = (song: Song) => song.tracks.filter((t) => !except(t));
  const diffs = diffPaths(strip(ctx.before), strip(ctx.after), 6);
  return diffs.length ? `other tracks changed: ${diffs.join('; ')}` : null;
}

// ---- the checks -----------------------------------------------------------------------------

function drumsCheck(
  ctx: CheckContext,
  pauses: { start: number; end: number }[],
  playing: number[],
) {
  const added = newHits(ctx);
  if (added.length === 0) return fail('no drum hits were written');
  const inPause = added.filter((h) => pauses.some((p) => inside(h.beat, p)));
  if (inPause.length) {
    return fail(
      `${inPause.length} hits inside a pause: ${inPause
        .slice(0, 6)
        .map((h) => `${h.drum}@${h.beat}`)
        .join(' ')}`,
    );
  }
  const bpb = beatsPerBar(ctx.after.timeSig);
  const barOf = (beat: number) => Math.floor(beat / bpb + 1e-9) + 1;
  const covered = playing.filter((bar) => added.some((h) => barOf(h.beat) === bar));
  if (playing.length && covered.length / playing.length < 0.8) {
    return fail(`hits in only ${covered.length} of ${playing.length} bars with playing`);
  }
  const others = othersSame(ctx, (t) => t.kind === 'drums');
  if (others) return fail(others);
  return pass(
    `${added.length} hits, none in the pauses, in ${covered.length}/${playing.length} played bars`,
  );
}

/** Loud and quiet bars: mean velocity and hits per bar (reported, not judged). */
function dynamics(ctx: CheckContext, loud: number[], quiet: number[]): string {
  const bpb = beatsPerBar(ctx.after.timeSig);
  const added = newHits(ctx);
  const stat = (bars: number[]) => {
    const hs = added.filter((h) => bars.includes(Math.floor(h.beat / bpb + 1e-9) + 1));
    const vel = hs.length ? hs.reduce((s, h) => s + h.velocity, 0) / hs.length : 0;
    return `${(hs.length / Math.max(1, bars.length)).toFixed(1)} hits/bar, velocity ${vel.toFixed(0)}`;
  };
  return `loud bars ${stat(loud)}; quiet bars ${stat(quiet)}`;
}

/** The written bass clip (newest bass take) and its notes in song beats. */
function writtenBass(ctx: CheckContext) {
  const clips = (ctx.extra.bass as BassClip[] | undefined) ?? [];
  const beforeIds = new Set(ctx.before.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const fresh = clips.filter((c) => !beforeIds.has(c.clipId));
  return { clips, fresh };
}

function bassCheck(
  ctx: CheckContext,
  pauses: { start: number; end: number }[],
  allowed: (bar: number) => { strict: number[]; loose: number[] } | null,
): CheckResult {
  const { fresh } = writtenBass(ctx);
  if (fresh.length === 0) return fail('no new audio clip with a bass-*.wav take');
  const clip = fresh[0]!;
  const after = ctx.after.tracks.flatMap((t) => t.clips).find((c) => c.id === clip.clipId);
  if (!after || after.kind !== 'audio') return fail('the bass is not a plain audio clip');
  const take = clip.takes[clip.activeTake];
  const file = take?.notesFile;
  if (!file || file.format !== 'krasibeats-bass-notes' || !Array.isArray(file.notes)) {
    return fail(`no notes file beside ${take?.file ?? 'the bass take'}`);
  }
  if (clip.peakDb === null) return fail('the bass WAV cannot be read');
  if (clip.peakDb > -3 + 0.05) return fail(`the bass peaks at ${clip.peakDb.toFixed(2)} dBFS`);
  const bpb = beatsPerBar(ctx.after.timeSig);
  const notes = file.notes.map((n) => ({ ...n, at: clip.start + n.beat }));
  if (notes.length === 0) return fail('the notes file holds no notes');
  const inPause = notes.filter((n) =>
    pauses.some((p) => n.at < p.end - EDGE && n.at + n.length > p.start + EDGE),
  );
  if (inPause.length) {
    return fail(`${inPause.length} notes sound inside a pause (first at beat ${inPause[0]!.at})`);
  }
  let strictMiss = 0;
  let looseMiss = 0;
  const misses: string[] = [];
  for (const n of notes) {
    const bar = Math.floor(n.at / bpb + 1e-9) + 1;
    const set = allowed(bar);
    if (!set) continue;
    if (!set.strict.includes(pc(n.midi))) {
      strictMiss++;
      if (misses.length < 5) misses.push(`${NAMES[pc(n.midi)]} in bar ${bar}`);
      if (!set.loose.includes(pc(n.midi))) looseMiss++;
    }
  }
  const others = othersSame(ctx, (t) => t.clips.some((c) => c.id === clip.clipId));
  if (others) return fail(others);
  const what = `${notes.length} notes on track ${clip.track}, peak ${clip.peakDb.toFixed(1)} dBFS`;
  if (strictMiss === 0) return pass(`${what}; every note in its bar's chord`);
  if (looseMiss === 0 && strictMiss / notes.length <= 0.1) {
    return note(
      `${what}; ${strictMiss} notes outside their bar's chord but in the key (${misses.join(', ')})`,
    );
  }
  return fail(`${what}; ${strictMiss} notes outside their bar's chord (${misses.join(', ')})`);
}

/** The audio of a clip starts here in song seconds (moving the clip or its take offset). */
function audioStart(song: Song, clip: AudioClip): number {
  const take = clip.takes[clip.activeTake];
  return clip.start * (60 / song.tempo) - (take?.offset ?? 0);
}

function clipNamed(song: Song, name: string): AudioClip | undefined {
  for (const t of song.tracks) {
    for (const c of t.clips) if (c.kind === 'audio' && c.name === name) return c;
  }
  return undefined;
}

function toolsCalled(ctx: CheckContext): string[] {
  return ctx.turns.flatMap((t) =>
    t.events.filter((e) => e.kind === 'tool').map((e) => e.tool ?? ''),
  );
}

function namesTonic(reply: string, tonic: number): boolean {
  const names = ALIASES[tonic] ?? [NAMES[tonic]!];
  return names.some((name) => {
    const n = name.replace('#', '[#♯]').replace(/^([A-G])b$/, '$1(?:b|♭)');
    const mode =
      '(?:natural\\s+|harmonic\\s+)?(?:minor|major|min|maj|aeolian|dorian|phrygian|mixolydian|' +
      'lydian|locrian|pentatonic|blues)';
    const after = '(?![#♯b♭A-Za-z])';
    const centre =
      '(?:centred|centered|center(?:ed)?|centre|tonic|home note|tonal cent(?:er|re))' +
      '\\s+(?:is\\s+|on\\s+|of\\s+)?';
    return (
      new RegExp(
        `(^|[^A-Za-z#♯])${n}(?![#♯b♭])\\s*-?\\s*${mode}\\b|key (?:of |is |sounds like )?${n}${after}|${centre}${n}${after}`,
        'i',
      ).test(reply) ||
      // Chord-symbol spelling ("Cm"), case-sensitive so "cm" does not count.
      new RegExp(`(^|[^A-Za-z#♯])${n}m(?![A-Za-z#♯])`).test(reply)
    );
  });
}

// ---- the cases (most useful first) ----------------------------------------------------------

export const AFTER_CASES: Case[] = [
  {
    id: 'drums-for-guitar',
    item: 'a',
    phase: 'after',
    song: 'after-drums',
    turns: ['make drums for the guitar'],
    collect: (h, after) => collectListen(h, after, 'GUITAR'),
    fake: async (h, before) => {
      const r = await h.call<{ summary?: string }>('drums.fromTrack', {
        sourceTrackId: trackId(before, 'GUITAR'),
      });
      return { tools: ['drums.fromTrack'], reply: r.summary ?? '' };
    },
    check: (ctx) => {
      const t = ctx.truth!;
      const res = drumsCheck(ctx, t.pauses, [...t.loudBars, ...t.quietBars]);
      return { ...res, why: `${res.why}; ${dynamics(ctx, t.loudBars, t.quietBars)}` };
    },
  },
  {
    id: 'bass-for-guitar',
    item: 'b',
    phase: 'after',
    song: 'after-bass',
    turns: ['add a bass that follows the guitar'],
    collect: collectBass,
    fake: async (h, before) => {
      const r = await h.call<{ summary?: string }>('bass.fromTrack', {
        sourceTrackId: trackId(before, 'GUITAR'),
      });
      return { tools: ['bass.fromTrack'], reply: r.summary ?? '' };
    },
    check: (ctx) => {
      const t = ctx.truth!;
      const all = [...new Set(Object.values(t.barPitchClasses).flat())];
      return bassCheck(ctx, t.pauses, (bar) => {
        const strict = t.barPitchClasses[bar];
        return strict ? { strict, loose: all } : null;
      });
    },
  },
  {
    id: 'key-and-tuning',
    item: 'c',
    phase: 'after',
    song: 'after-tune',
    turns: ['is the guitar in tune? what key is this?'],
    fake: async (h, before) => {
      const r = await h.call<{
        data: { key: { tonic: number; scale: string }; tuningCents: number };
      }>('analysis.listen', { trackId: trackId(before, 'GUITAR') });
      return {
        tools: ['analysis.listen'],
        reply: `It is in ${NAMES[r.data.key.tonic]} ${r.data.key.scale}, ${r.data.tuningCents} cents off.`,
      };
    },
    check: (ctx) => {
      const same = unchanged(ctx);
      if (same.verdict === 'FAIL') return same;
      if (!toolsCalled(ctx).includes('analysis.listen'))
        return fail('analysis_listen was not called');
      const reply = ctx.turns.flatMap((t) => t.replies).join(' ');
      const t = ctx.truth!;
      if (!namesTonic(reply, t.tonic!))
        return fail(`the reply does not name ${NAMES[t.tonic!]} as the key`);
      // Reported, not judged: the take is 25 cents flat on purpose.
      const tuning = /flat|low|below|under|cents/i.test(reply)
        ? 'says it is flat'
        : 'does not say it is flat';
      return pass(
        `names ${NAMES[t.tonic!]}, listened, changed nothing; tuning (${t.tuningCents} c): ${tuning}`,
      );
    },
  },
  {
    id: 'sync-fix',
    item: 'd',
    phase: 'after',
    song: 'after-sync',
    // The turn names the recording to line up with: sync only moves a clip against another one
    // (a reading against the grid or drum notes is rough on chords, and sync.fix skips it).
    turns: ['is GUITAR 2 in sync with GUITAR? fix it if it is off'],
    fake: async (h, before) => {
      const reference = trackNamed(before, 'GUITAR')!.id;
      const r = await h.call<{ clips: { clipId: string; verdict: string }[]; text: string }>(
        'sync.check',
        { trackIds: [trackNamed(before, 'GUITAR 2')!.id], reference },
      );
      const off = r.clips.filter((c) => c.verdict === 'late' || c.verdict === 'early');
      if (off.length) await h.call('sync.fix', { clipIds: off.map((c) => c.clipId), reference });
      return { tools: ['sync.check', ...(off.length ? ['sync.fix'] : [])], reply: r.text };
    },
    check: (ctx) => {
      const t = ctx.truth!;
      const lateBefore = clipNamed(ctx.before, t.late!.clip)!;
      const onBefore = clipNamed(ctx.before, t.onTime!.clip)!;
      const lateAfter = ctx.after.tracks
        .flatMap((x) => x.clips)
        .find((c) => c.id === lateBefore.id);
      const onAfter = ctx.after.tracks.flatMap((x) => x.clips).find((c) => c.id === onBefore.id);
      if (!lateAfter || lateAfter.kind !== 'audio') return fail('the late clip is gone');
      if (!onAfter || onAfter.kind !== 'audio') return fail('the on-time clip is gone');
      const moved = (audioStart(ctx.after, lateAfter) - audioStart(ctx.before, lateBefore)) * 1000;
      const onMoved = (audioStart(ctx.after, onAfter) - audioStart(ctx.before, onBefore)) * 1000;
      if (Math.abs(onMoved) > 2) return fail(`the on-time clip moved ${onMoved.toFixed(1)} ms`);
      if (Math.abs(lateAfter.length - lateBefore.length) > 1e-6)
        return fail('the late clip changed length');
      if (Math.abs(moved + t.late!.ms) > 10) {
        return fail(`the late clip moved ${moved.toFixed(1)} ms (want about -${t.late!.ms})`);
      }
      const others = othersSame(ctx, (x) => x.clips.some((c) => c.id === lateBefore.id));
      if (others) return fail(others);
      return pass(`the late clip moved ${moved.toFixed(1)} ms, the on-time one stayed`);
    },
  },
  {
    id: 'consolidate',
    item: 'e',
    phase: 'after',
    song: 'after-consolidate',
    turns: ['consolidate the guitar clips'],
    collect: async (h, after) => {
      const g = trackNamed(after, 'GUITAR');
      const clip = g?.clips[0];
      const take = clip?.kind === 'audio' ? clip.takes[clip.activeTake] : undefined;
      return { joined: take ? await wavPeak(join(h.songDir, take.file)) : null };
    },
    fake: async (h, before) => {
      const ids = mustTrack(before, 'GUITAR').clips.map((c) => c.id);
      await h.call('clip.join', { clipIds: ids });
      return { tools: ['clip.join'], reply: 'Joined.' };
    },
    check: (ctx) => {
      const before = mustTrack(ctx.before, 'GUITAR');
      const after = trackNamed(ctx.after, 'GUITAR');
      if (!after) return fail('GUITAR is gone');
      if (after.clips.length !== 1)
        return fail(`${after.clips.length} GUITAR clips after (want 1)`);
      const clip = after.clips[0]!;
      const start = Math.min(...before.clips.map((c) => c.start));
      const end = Math.max(...before.clips.map((c) => c.start + c.length));
      if (Math.abs(clip.start - start) > 1e-6 || Math.abs(clip.start + clip.length - end) > 1e-6) {
        return fail(
          `the joined clip spans ${clip.start}-${clip.start + clip.length} (want ${start}-${end})`,
        );
      }
      const joined = ctx.extra.joined as { seconds: number } | null;
      const want = (end - start) * (60 / ctx.after.tempo);
      if (
        joined &&
        clip.kind === 'audio' &&
        clip.takes.length === 1 &&
        Math.abs(joined.seconds - want) > 0.05
      ) {
        return fail(`the joined audio lasts ${joined.seconds.toFixed(2)} s (want ${want} s)`);
      }
      const others = othersSame(ctx, (t) => t.name === 'GUITAR');
      if (others) return fail(others);
      return pass(
        `one clip, bars 1-8, ${joined ? `${joined.seconds.toFixed(2)} s of audio` : 'audio not read'}`,
      );
    },
  },
  {
    id: 'bass-edit-note',
    item: 'g',
    phase: 'after',
    song: 'after-bass',
    turns: ['change the third bass note to G'],
    setup: async (h) => {
      await h.call('bass.write', { notes: WRITTEN_BASS, start: 0 });
    },
    collect: collectBass,
    fake: async (h, before) => {
      const clip = before.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.kind === 'audio' && c.takes.some((x) => isBassFile(x.file)))!;
      const r = await h.call<{ notes: { beat: number; length: number; midi: number }[] }>(
        'bass.notes',
        { clipId: clip.id },
      );
      const notes = [...r.notes].sort((a, b) => a.beat - b.beat);
      const m = notes[2]!.midi;
      const up = m + ((7 - pc(m) + 12) % 12);
      notes[2] = { ...notes[2]!, midi: up - m <= 6 ? up : up - 12 };
      await h.call('bass.write', { notes, start: clip.start, clipId: clip.id });
      return { tools: ['bass.notes', 'bass.write'], reply: 'Changed.' };
    },
    check: (ctx) => {
      const { clips } = writtenBass(ctx);
      const beforeClip = ctx.before.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.kind === 'audio' && c.takes.some((x) => isBassFile(x.file)));
      if (!beforeClip || beforeClip.kind !== 'audio') return fail('the setup wrote no bass clip');
      const clip = clips.find((c) => c.clipId === beforeClip.id);
      if (!clip) return fail('the written bass clip is gone');
      if (clip.takes.length !== beforeClip.takes.length + 1) {
        return fail(`${clip.takes.length} takes (want ${beforeClip.takes.length + 1}: a new take)`);
      }
      const old = clip.takes[beforeClip.activeTake]?.notesFile?.notes;
      const now = clip.takes[clip.activeTake]?.notesFile?.notes;
      if (!old || !now) return fail('a notes file is missing');
      const a = [...old].sort((x, y) => x.beat - y.beat);
      const b = [...now].sort((x, y) => x.beat - y.beat);
      if (a.length !== b.length) return fail(`${b.length} notes now, ${a.length} before`);
      const third = b[2]!;
      if (pc(third.midi) !== 7)
        return fail(`the third note is ${NAMES[pc(third.midi)]} (MIDI ${third.midi})`);
      if (Math.abs(third.midi - a[2]!.midi) > 7)
        return fail(`G jumped an octave or more (MIDI ${third.midi})`);
      const changed = b.filter(
        (n, i) =>
          i !== 2 && (n.beat !== a[i]!.beat || n.length !== a[i]!.length || n.midi !== a[i]!.midi),
      );
      if (changed.length) return fail(`${changed.length} other notes changed too`);
      const others = othersSame(ctx, (t) => t.clips.some((c) => c.id === beforeClip.id));
      if (others) return fail(others);
      return pass(`third note C2 → MIDI ${third.midi} (G), a new take, the rest as it was`);
    },
  },
];
