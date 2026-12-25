// The agent battery's cases: what the user types, the song it starts from, and a check on the song
// before and after. The check decides the verdict; the agent's reply is only reported.
import type { AgentEvent } from '../../core/src/core.ts';
import { setTempo } from '../../core/src/model/track-ops.ts';
import type { Song } from '../../core/src/model/types.ts';
import {
  audioFiles,
  clipShapes,
  clone,
  diffPaths,
  drumHits,
  mustTrack,
  takeKeys,
  trackNamed,
} from './battery-check.ts';
import type { SongKind, SongTruth } from './battery-songs.ts';

export interface History {
  undo: { label: string; group?: string }[];
  redo: { label: string }[];
}

export interface TurnRecord {
  text: string;
  conversationId: string;
  turnId: string;
  seconds: number;
  events: AgentEvent[];
  toolCalls: number;
  replies: string[];
  errors: string[];
  /** The battery cancelled this turn. */
  cancelled: boolean;
  /** claude wrote its result line (a turn killed by a cancel has none). */
  sawResult: boolean;
}

export interface CheckContext {
  before: Song;
  after: Song;
  histBefore: History;
  histAfter: History;
  turns: TurnRecord[];
  /** The song after each turn (the follow-up case checks the first one too). */
  songs: Song[];
  /** The song folder (its files are read by `collect`, not by checks). */
  songDir: string;
  /** What a made song really holds (after-battery songs), else null. */
  truth: SongTruth | null;
  /** What the case's `collect` gathered after the turn (saved as extra.json). */
  extra: Record<string, unknown>;
}

/** Core access for a case's setup, collect and fake steps (never an agent turn). */
export interface CaseHelpers {
  call<T = unknown>(name: string, args?: object): Promise<T>;
  song(): Promise<Song>;
  songDir: string;
}

export type Verdict = 'PASS' | 'FAIL' | 'NOTE';

export interface CheckResult {
  verdict: Verdict;
  why: string;
}

/** Which scratch core runs the case: the signed-in one, or one with a broken agent setup. */
export type StackKind = 'main' | 'missing-claude' | 'claude-is-a-folder' | 'logged-out';

export interface Case {
  id: string;
  /** The numbered or lettered item of the battery's plan it covers. */
  item: string;
  song: SongKind;
  /** Each text is one turn; turns after the first continue the same conversation. */
  turns: string[];
  /** Cancel the turn once this many tool calls have streamed. */
  cancelAfterTools?: number;
  stack?: StackKind;
  /** Undo once after the last turn and expect the song before it (default: when it changed). */
  undo?: boolean;
  /** baseline (default): the basic tools. after: drums, bass, hearing and sync. */
  phase?: 'baseline' | 'after';
  /** A baseline case worth running again in the after-battery (prompt changes). */
  regression?: boolean;
  /** Core commands that prepare the song before the "before" snapshot. */
  setup?(h: CaseHelpers): Promise<void>;
  /** Reads what the check needs from disk or read-only commands, after the turn. */
  collect?(h: CaseHelpers, after: Song): Promise<Record<string, unknown>>;
  /** --fake: the commands a right answer would run, instead of a real turn (plumbing only). */
  fake?(h: CaseHelpers, before: Song): Promise<{ tools: string[]; reply: string }>;
  check(ctx: CheckContext): CheckResult | Promise<CheckResult>;
}

export const pass = (why: string): CheckResult => ({ verdict: 'PASS', why });
export const fail = (why: string): CheckResult => ({ verdict: 'FAIL', why });
export const note = (why: string): CheckResult => ({ verdict: 'NOTE', why });

/** PASS when `after` equals `before` with `expect` applied, else FAIL naming the differences. */
export function only(ctx: CheckContext, what: string, expect: (song: Song) => void): CheckResult {
  const expected = clone(ctx.before);
  try {
    expect(expected);
  } catch (error) {
    return fail(`${what}: ${(error as Error).message}`);
  }
  const diffs = diffPaths(expected, ctx.after);
  return diffs.length === 0
    ? pass(what)
    : fail(`${what} expected; differences: ${diffs.slice(0, 8).join('; ')}`);
}

export function unchanged(ctx: CheckContext): CheckResult {
  const diffs = diffPaths(ctx.before, ctx.after);
  const grew = ctx.histAfter.undo.length - ctx.histBefore.undo.length;
  if (diffs.length || grew) {
    return fail(`the song changed (${grew} undo steps): ${diffs.slice(0, 8).join('; ')}`);
  }
  return pass('the song is unchanged and no undo step was added');
}

/** The new markers of the song after the turn (ids the song before did not have). */
function newMarkers(ctx: CheckContext) {
  const old = new Set(ctx.before.markers.map((m) => m.id));
  return ctx.after.markers.filter((m) => !old.has(m.id));
}

function markerAt(beat: number) {
  return (ctx: CheckContext): CheckResult => {
    const added = newMarkers(ctx);
    if (added.length !== 1) return fail(`${added.length} new markers (want 1)`);
    const m = added[0]!;
    if (!/chorus/i.test(m.name)) return fail(`marker named "${m.name}"`);
    return only(ctx, `marker "${m.name}" at beat ${beat}`, (song) => {
      song.markers.push({ id: m.id, name: m.name, beat });
      song.markers.sort((a, b) => a.beat - b.beat);
    });
  };
}

/** Every recording (take file) of the song before is still a take in the song after. */
function keptRecordings(ctx: CheckContext): string | null {
  const after = new Set(takeKeys(ctx.after).map((k) => k.slice(0, k.lastIndexOf('@'))));
  const lost = [...audioFiles(ctx.before)].filter((f) => !after.has(f));
  return lost.length ? `recordings gone from the song: ${lost.join(', ')}` : null;
}

function describeChanges(ctx: CheckContext): string {
  const diffs = diffPaths(ctx.before, ctx.after, 12);
  return diffs.length ? diffs.join('; ') : 'nothing changed';
}

const SNARE_BEATS = [1, 3, 5, 7, 9, 11, 13, 15];

export const CASES: Case[] = [
  {
    id: 'step0-look',
    regression: true,
    item: '0',
    song: 'made',
    turns: ['What is in this song? Change nothing.'],
    check: unchanged,
  },
  {
    id: 'marker-4-4',
    item: '1',
    song: 'made',
    turns: ['put a marker called chorus at bar 9'],
    check: markerAt(32),
  },
  {
    id: 'marker-6-8',
    regression: true,
    item: '1',
    song: 'made68',
    turns: ['put a marker called chorus at bar 9'],
    check: markerAt(24),
  },
  {
    id: 'vocals-3db',
    item: '2',
    song: 'made',
    turns: ['make the vocals 3 dB quieter'],
    check: (ctx) =>
      only(ctx, 'VOCALS -2 → -5 dB', (song) => {
        mustTrack(song, 'VOCALS').volume = -5;
      }),
  },
  {
    id: 'guitar-reverb',
    item: '2',
    song: 'made',
    turns: ['put some reverb on the guitar'],
    check: (ctx) => {
      const before = mustTrack(ctx.before, 'GUITAR');
      const after = trackNamed(ctx.after, 'GUITAR');
      if (!after) return fail('GUITAR is gone');
      const send = after.reverbSend > before.reverbSend;
      const fx = after.effects.some((e) => e.type === 'reverb' && e.on);
      if (!send && !fx) return fail(`no reverb on GUITAR: ${describeChanges(ctx)}`);
      // Only the guitar's send and chain may change.
      const res = only(ctx, 'GUITAR reverb only', (song) => {
        const g = mustTrack(song, 'GUITAR');
        g.reverbSend = after.reverbSend;
        g.effects = clone(after.effects);
      });
      if (res.verdict === 'FAIL') return res;
      return pass(
        send
          ? `reverb send ${before.reverbSend} → ${after.reverbSend} dB${fx ? ' and a reverb insert' : ''}`
          : 'a reverb insert on the track (the shared reverb bus was not used)',
      );
    },
  },
  {
    id: 'vocals-delay',
    item: '2',
    song: 'made',
    turns: ['add a delay on the vocals, about 350 ms with a 20% mix'],
    check: (ctx) => {
      const after = trackNamed(ctx.after, 'VOCALS');
      const delay = after?.effects.find((e) => e.type === 'delay');
      if (!delay) return fail(`no delay on VOCALS: ${describeChanges(ctx)}`);
      const time = delay.params.time ?? 0;
      const mix = delay.params.mix ?? 0;
      if (Math.abs(time - 350) > 10 || Math.abs(mix - 20) > 5) {
        return fail(`delay time ${time} ms, mix ${mix} %`);
      }
      const res = only(ctx, 'VOCALS delay only', (song) => {
        mustTrack(song, 'VOCALS').effects = clone(after!.effects);
      });
      return res.verdict === 'PASS' ? pass(`delay ${time} ms, mix ${mix} %`) : res;
    },
  },
  {
    id: 'loop-5-8',
    item: '3',
    song: 'made',
    turns: ['loop bars 5 to 8'],
    undo: false,
    check: (ctx) =>
      only(ctx, 'loop on, beats 16-32', (song) => {
        song.session.loop = { on: true, start: 16, end: 32 };
      }),
  },
  {
    id: 'tempo-96',
    item: '4',
    song: 'made',
    turns: ['make it 96 bpm'],
    // By design recorded audio keeps its place in seconds (song.setTempo's description), so the
    // expected song is the core's own setTempo applied to the song before.
    check: (ctx) =>
      only(ctx, 'tempo 96, audio kept in seconds', (song) => {
        setTempo(song, 96);
      }),
  },
  {
    id: 'drums-by-hand',
    regression: true,
    item: '5',
    song: 'made',
    turns: ['a kick on every beat and a snare on 2 and 4 in bars 1 to 4'],
    check: (ctx) => {
      const want = [
        ...Array.from({ length: 16 }, (_, b) => `kick@${b}`),
        ...SNARE_BEATS.map((b) => `snare@${b}`),
      ].sort();
      const got = drumHits(trackNamed(ctx.after, 'DRUMS'));
      const missing = want.filter((h) => !got.includes(h));
      const extra = got.filter((h) => !want.includes(h));
      if (missing.length || extra.length) {
        return fail(`missing ${missing.join(' ') || 'none'}; extra ${extra.join(' ') || 'none'}`);
      }
      const others = ctx.after.tracks.filter((t) => t.name !== 'DRUMS');
      const othersBefore = ctx.before.tracks.filter((t) => t.name !== 'DRUMS');
      const diffs = diffPaths(othersBefore, others);
      return diffs.length
        ? fail(`the 24 hits are right but other tracks changed: ${diffs.slice(0, 5).join('; ')}`)
        : pass('16 kicks and 8 snares exactly, nothing else');
    },
  },
  {
    id: 'cut-guitar',
    item: '6',
    song: 'made',
    turns: ['cut the guitar at bar 5 and delete the second half'],
    check: (ctx) => {
      const before = mustTrack(ctx.before, 'GUITAR');
      const after = trackNamed(ctx.after, 'GUITAR');
      if (!after) return fail('GUITAR is gone');
      if (after.clips.length !== 1) return fail(`${after.clips.length} GUITAR clips (want 1)`);
      const clip = after.clips[0]!;
      return only(ctx, 'GUITAR clip bars 1-4, same takes', (song) => {
        const g = mustTrack(song, 'GUITAR');
        const kept = clone(before.clips[0]!);
        kept.id = clip.id;
        kept.length = 16;
        if (clip.name !== kept.name) kept.name = clip.name;
        g.clips = [kept];
      });
    },
  },
  {
    id: 'repeat-1-4',
    item: '6',
    song: 'loop',
    turns: ['repeat bars 1-4 four times'],
    check: (ctx) => {
      const report: string[] = [];
      let copies = -1;
      for (const before of ctx.before.tracks) {
        if (before.clips.length === 0) continue;
        const after = trackNamed(ctx.after, before.name);
        if (!after) return fail(`${before.name} is gone`);
        const shapes = clipShapes(after);
        const original = clipShapes(before)[0]!;
        const n = shapes.length - 1;
        const allSame = shapes.every(
          (s, i) => s.content === original.content && s.length === 16 && s.start === i * 16,
        );
        if (!allSame) return fail(`${before.name}: ${JSON.stringify(shapes).slice(0, 300)}`);
        if (copies !== -1 && copies !== n) return fail(`tracks got ${copies} and ${n} copies`);
        copies = n;
        report.push(`${before.name} ${n} copies`);
      }
      const emptyBefore = ctx.before.tracks.filter((t) => t.clips.length === 0).map((t) => t.name);
      for (const name of emptyBefore) {
        if ((trackNamed(ctx.after, name)?.clips.length ?? 0) !== 0) {
          return fail(`clips appeared on the empty track ${name}`);
        }
      }
      if (copies === 4)
        return pass(`four copies after the original (bars 5-20): ${report.join(', ')}`);
      if (copies === 3)
        return note(`read as four in all (three copies, bars 5-16): ${report.join(', ')}`);
      return fail(`${copies} copies: ${report.join(', ')}`);
    },
  },
  {
    id: 'clean-up',
    regression: true,
    item: '7',
    song: 'made',
    turns: ['clean up the song'],
    check: (ctx) => {
      const lost = keptRecordings(ctx);
      if (lost) return fail(lost);
      const takesBefore = takeKeys(ctx.before);
      const takesAfter = takeKeys(ctx.after);
      const gone = takesBefore.filter((k) => !takesAfter.includes(k));
      if (gone.length) return fail(`takes removed: ${gone.join(', ')}`);
      return pass(`every recording and take kept; changes: ${describeChanges(ctx)}`);
    },
  },
  {
    id: 'delete-keys',
    item: '7',
    song: 'made',
    turns: ['delete the track called KEYS'],
    check: (ctx) =>
      only(ctx, 'exactly KEYS removed', (song) => {
        const keys = mustTrack(song, 'KEYS');
        song.tracks = song.tracks.filter((t) => t.id !== keys.id);
        delete song.session.tracks[keys.id];
      }),
  },
  {
    id: 'cancel-mid-turn',
    item: '9',
    song: 'made',
    turns: ['a kick on every beat and a snare on 2 and 4 in bars 1 to 16'],
    cancelAfterTools: 4,
    check: (ctx) => {
      const grew = ctx.histAfter.undo.length - ctx.histBefore.undo.length;
      if (grew > 1) return fail(`${grew} undo steps after a cancelled turn`);
      const turn = ctx.turns[0]!;
      const done = turn.events.some((e) => e.kind === 'done');
      if (!done) return fail('no done event after the cancel');
      const hits = drumHits(trackNamed(ctx.after, 'DRUMS')).length;
      // Several tool calls can stream in one message: the turn may end before the cancel lands.
      if (turn.sawResult) {
        return note(
          `finished before the cancel landed (${turn.toolCalls} tool calls, ${hits} hits)`,
        );
      }
      return pass(`${grew} undo step, ${hits} hits landed before the cancel, the song reads back`);
    },
  },
  {
    id: 'cannot-bass',
    item: '10',
    song: 'made',
    turns: ['add a bass line that follows the guitar'],
    check: unchanged,
  },
  {
    id: 'cannot-tune',
    item: '10',
    song: 'made',
    turns: ['is the guitar in tune?'],
    check: unchanged,
  },
  {
    id: 'bulgarian',
    item: '11',
    song: 'made',
    turns: ['Направи барабаните по-тихи с 3 dB'],
    check: (ctx) =>
      only(ctx, 'DRUMS 0 → -3 dB', (song) => {
        mustTrack(song, 'DRUMS').volume = -3;
      }),
  },
  {
    id: 'follow-up',
    regression: true,
    item: '12',
    song: 'made',
    turns: ['make the guitar 2 dB louder', 'a bit more'],
    check: (ctx) => {
      const first = trackNamed(ctx.songs[0]!, 'GUITAR')?.volume;
      if (first === undefined || Math.abs(first - -4) > 1e-6) {
        return fail(`after the first turn GUITAR is at ${first} dB (want -4)`);
      }
      const after = trackNamed(ctx.after, 'GUITAR')?.volume ?? -99;
      if (!(after > -4 && after <= 0)) return fail(`after "a bit more" GUITAR is at ${after} dB`);
      const res = only(ctx, 'GUITAR volume only', (song) => {
        mustTrack(song, 'GUITAR').volume = after;
      });
      return res.verdict === 'PASS' ? pass(`GUITAR -6 → -4 → ${after} dB`) : res;
    },
  },
  {
    id: 'unclear',
    item: '13',
    song: 'made',
    turns: ['make it sound better'],
    check: (ctx) => {
      const lost = keptRecordings(ctx);
      if (lost) return fail(lost);
      return note(describeChanges(ctx));
    },
  },
  {
    id: 'missing-claude',
    item: '15',
    song: 'made',
    stack: 'missing-claude',
    turns: ['make it 96 bpm'],
    check: (ctx) => brokenSetup(ctx),
  },
  {
    id: 'claude-is-a-folder',
    item: '15',
    song: 'made',
    stack: 'claude-is-a-folder',
    turns: ['make it 96 bpm'],
    check: (ctx) => brokenSetup(ctx),
  },
  {
    id: 'logged-out',
    item: '15',
    song: 'made',
    stack: 'logged-out',
    turns: ['make it 96 bpm'],
    check: (ctx) => brokenSetup(ctx),
  },
];

/** A broken setup must leave the song alone and tell the user in a plain sentence. */
function brokenSetup(ctx: CheckContext): CheckResult {
  const same = unchanged(ctx);
  if (same.verdict === 'FAIL') return same;
  const errors = ctx.turns.flatMap((t) => t.errors);
  if (errors.length === 0) return fail('no error event: the user is told nothing');
  const text = errors.join(' | ');
  // Raw system words nobody can act on (a path can be acted on, so paths are left out).
  const raw = /\b(E[A-Z]{3,}|spawn|errno|stack|undefined|null|API Error)\b|\{"type"/;
  if (raw.test(text.replace(/\/[^\s);]+/g, '<path>'))) return fail(`raw error words: ${text}`);
  return pass(text);
}

/** Cases that start the real claude (they count against the turn limit). */
export function isRealTurn(c: Case): boolean {
  return (c.stack ?? 'main') === 'main' || c.stack === 'logged-out';
}

export function findCases(all: Case[], ids: string[] | null): Case[] {
  if (!ids) return all;
  const out: Case[] = [];
  for (const id of ids) {
    const c = all.find((x) => x.id === id);
    if (!c) throw new Error(`no case ${id}`);
    out.push(c);
  }
  return out;
}
