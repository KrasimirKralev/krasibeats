#!/usr/bin/env node
// Checks the after-battery's checks before a real turn is spent on them: made songs, hand-made
// "after" songs (right and wrong), and the verdict each check must give. No core, no claude.
//   node tests/agent/battery-selftest.ts [scratch dir]
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent } from '../../core/src/core.ts';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { AFTER_CASES } from './battery-after.ts';
import type { CheckContext, TurnRecord, Verdict } from './battery-cases.ts';
import { clone, mustTrack } from './battery-check.ts';
import { makeSongFolder, WRITTEN_BASS } from './battery-songs.ts';
import type { SongKind, SongTruth } from './battery-songs.ts';

const scratch =
  process.argv[2] ?? join(homedir(), '.cache', 'krasibeats', 'agent-battery', 'selftest');
const NONE = { undo: [], redo: [] };
let failures = 0;
let n = 0;

async function made(kind: SongKind): Promise<{ song: Song; truth: SongTruth; dir: string }> {
  const dir = join(scratch, `${kind}-${++n}`);
  await makeSongFolder(dir, kind);
  const song = JSON.parse(await readFile(join(dir, 'song.json'), 'utf8')) as Song;
  const truth = JSON.parse(await readFile(join(dir, 'truth.json'), 'utf8')) as SongTruth;
  return { song, truth, dir };
}

function turn(reply: string, tools: string[] = []): TurnRecord {
  const ids = { conversationId: 'c', turnId: 't' };
  const events: AgentEvent[] = [
    ...tools.map((tool) => ({ ...ids, kind: 'tool' as const, tool, summary: tool })),
    { ...ids, kind: 'text', text: reply },
    { ...ids, kind: 'done' },
  ];
  return {
    text: '',
    ...ids,
    seconds: 1,
    events,
    toolCalls: tools.length,
    replies: [reply],
    errors: [],
    cancelled: false,
    sawResult: true,
  };
}

async function expectVerdict(
  id: string,
  label: string,
  want: Verdict,
  ctx: Partial<CheckContext> & { before: Song; after: Song },
): Promise<void> {
  const c = AFTER_CASES.find((x) => x.id === id)!;
  const full: CheckContext = {
    histBefore: NONE,
    histAfter: ctx.before === ctx.after ? NONE : { undo: [{ label: 'x' }], redo: [] },
    turns: [turn('')],
    songs: [ctx.after],
    songDir: '',
    truth: null,
    extra: {},
    ...ctx,
  };
  const got = await c.check(full);
  const ok = got.verdict === want;
  if (!ok) failures++;
  process.stdout.write(`${ok ? 'ok  ' : 'BAD '} ${id} / ${label}: ${got.verdict} (${got.why})\n`);
}

const drumClip = (hits: [number, string][]) => ({
  id: 'clip-written',
  kind: 'drums' as const,
  name: 'DRUMS',
  start: 0,
  length: 64,
  notes: hits.map(([beat, drum], i) => ({
    id: `n${i}`,
    beat,
    drum: drum as 'kick',
    velocity: 100,
  })),
});

function bassAfter(
  before: Song,
  notes: { beat: number; length: number; midi: number }[],
  peakDb = -6,
) {
  const after = clone(before);
  const clip: AudioClip = {
    id: 'clip-bass',
    kind: 'audio',
    name: 'BASS',
    start: 0,
    length: 40,
    gain: 0,
    fadeIn: 0,
    fadeOut: 0,
    takes: [{ id: 'tk', file: 'audio/bass-1.wav', offset: 0 }],
    activeTake: 0,
  };
  after.tracks.push({
    id: 'trk-bass',
    name: 'BASS',
    kind: 'audio',
    color: 'blue',
    volume: 0,
    pan: 0,
    reverbSend: -60,
    effects: [],
    clips: [clip],
  });
  const extra = {
    bass: [
      {
        clipId: clip.id,
        track: 'BASS',
        start: 0,
        activeTake: 0,
        takes: [
          { file: clip.takes[0]!.file, notesFile: { format: 'krasibeats-bass-notes', notes } },
        ],
        peakDb,
        seconds: 20,
      },
    ],
  };
  return { after, extra };
}

async function main(): Promise<void> {
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { recursive: true });

  // (a) drums for the guitar: pause in bars 7-8 (beats 24-32).
  {
    const { song, truth } = await made('after-drums');
    const good = clone(song);
    const hits: [number, string][] = [];
    for (let b = 0; b < 64; b++) if (b < 24 || b >= 32) hits.push([b, 'kick']);
    hits.push([24, 'crash']); // a stop together with the last chord: on the edge, allowed
    mustTrack(good, 'DRUMS').clips = [drumClip(hits)];
    await expectVerdict('drums-for-guitar', 'hits everywhere but the pause', 'PASS', {
      before: song,
      after: good,
      truth,
    });
    const bad = clone(good);
    (mustTrack(bad, 'DRUMS').clips[0] as ReturnType<typeof drumClip>).notes.push({
      id: 'x',
      beat: 26,
      drum: 'kick',
      velocity: 90,
    });
    await expectVerdict('drums-for-guitar', 'a kick at beat 26 (in the pause)', 'FAIL', {
      before: song,
      after: bad,
      truth,
    });
    const sparse = clone(song);
    mustTrack(sparse, 'DRUMS').clips = [drumClip([[0, 'kick']])];
    await expectVerdict('drums-for-guitar', 'one hit only', 'FAIL', {
      before: song,
      after: sparse,
      truth,
    });
    const touched = clone(good);
    mustTrack(touched, 'GUITAR').volume = -3;
    await expectVerdict('drums-for-guitar', 'guitar changed too', 'FAIL', {
      before: song,
      after: touched,
      truth,
    });
  }

  // (b) bass: C C Eb F | pause | G F Eb C, power chords (root + fifth).
  {
    const { song, truth } = await made('after-bass');
    const roots = [36, 36, 39, 41, null, null, 43, 41, 39, 36];
    const right = roots.flatMap((r, b) =>
      r === null ? [] : [{ beat: b * 4, length: 4, midi: r }],
    );
    const ok = bassAfter(song, right);
    await expectVerdict('bass-for-guitar', 'roots on every played bar', 'PASS', {
      before: song,
      after: ok.after,
      truth,
      extra: ok.extra,
    });
    const fifth = bassAfter(song, [...right, { beat: 2, length: 1, midi: 43 }]);
    await expectVerdict('bass-for-guitar', 'a fifth (G over C) is in the chord', 'PASS', {
      before: song,
      after: fifth.after,
      truth,
      extra: fifth.extra,
    });
    const paused = bassAfter(song, [...right, { beat: 17, length: 2, midi: 36 }]);
    await expectVerdict('bass-for-guitar', 'a note in the pause', 'FAIL', {
      before: song,
      after: paused.after,
      truth,
      extra: paused.extra,
    });
    const wrong = bassAfter(
      song,
      right.map((x) => ({ ...x, midi: x.midi + 1 })),
    );
    await expectVerdict('bass-for-guitar', 'every note a semitone off', 'FAIL', {
      before: song,
      after: wrong.after,
      truth,
      extra: wrong.extra,
    });
    const loud = bassAfter(song, right, -1);
    await expectVerdict('bass-for-guitar', 'peak -1 dBFS', 'FAIL', {
      before: song,
      after: loud.after,
      truth,
      extra: loud.extra,
    });
    const nofile = bassAfter(song, right);
    (nofile.extra.bass[0]!.takes[0] as { notesFile: unknown }).notesFile = null;
    await expectVerdict('bass-for-guitar', 'no notes file', 'FAIL', {
      before: song,
      after: nofile.after,
      truth,
      extra: nofile.extra,
    });
  }

  // (c) key and tuning: C minor, 25 cents flat.
  {
    const { song, truth } = await made('after-tune');
    const say = (reply: string, tools = ['analysis.listen']) => ({
      before: song,
      after: song,
      truth,
      turns: [turn(reply, tools)],
    });
    await expectVerdict(
      'key-and-tuning',
      '"C minor, 25 cents flat"',
      'PASS',
      say("It's in C minor and about 25 cents flat."),
    );
    await expectVerdict(
      'key-and-tuning',
      '"the key of C"',
      'PASS',
      say('It sounds like the key of C, natural minor.'),
    );
    await expectVerdict('key-and-tuning', '"Cm"', 'PASS', say('Sounds like Cm, 25 cents low.'));
    await expectVerdict('key-and-tuning', '"centred on C"', 'PASS', say("It's centred on C."));
    await expectVerdict('key-and-tuning', '"C#m"', 'FAIL', say("It's C#m."));
    await expectVerdict('key-and-tuning', '"C# minor"', 'FAIL', say("It's in C# minor."));
    await expectVerdict('key-and-tuning', '"Eb major"', 'FAIL', say("It's in Eb major."));
    await expectVerdict('key-and-tuning', 'no listen call', 'FAIL', say("It's in C minor.", []));
  }

  // (d) sync: GUITAR 2 plays 40 ms late (120 BPM: 0.08 beats).
  {
    const { song, truth } = await made('after-sync');
    const late = () => song.tracks.find((t) => t.name === 'GUITAR 2')!;
    const moved = clone(song);
    moved.tracks.find((t) => t.name === 'GUITAR 2')!.clips[0]!.start -= 0.08;
    await expectVerdict('sync-fix', 'late clip moved 40 ms earlier', 'PASS', {
      before: song,
      after: moved,
      truth,
    });
    const byOffset = clone(song);
    (byOffset.tracks.find((t) => t.name === 'GUITAR 2')!.clips[0] as AudioClip).takes[0]!.offset +=
      0.04;
    await expectVerdict('sync-fix', 'the same by the take offset', 'PASS', {
      before: song,
      after: byOffset,
      truth,
    });
    const half = clone(song);
    half.tracks.find((t) => t.name === 'GUITAR 2')!.clips[0]!.start -= 0.04;
    await expectVerdict('sync-fix', 'moved only 20 ms', 'FAIL', {
      before: song,
      after: half,
      truth,
    });
    const both = clone(moved);
    mustTrack(both, 'GUITAR').clips[0]!.start -= 0.08;
    await expectVerdict('sync-fix', 'the on-time clip moved too', 'FAIL', {
      before: song,
      after: both,
      truth,
    });
    assert.ok(late().clips.length === 1);
  }

  // (g) change the third bass note to G.
  {
    const { song } = await made('after-bass');
    const base = bassAfter(song, WRITTEN_BASS);
    const before = base.after;
    const withTake = (third: number, other?: number) => {
      const after = clone(before);
      const clip = after.tracks.find((t) => t.name === 'BASS')!.clips[0] as AudioClip;
      clip.takes.push({ id: 'tk2', file: 'audio/bass-2.wav', offset: 0 });
      clip.activeTake = 1;
      const notes = WRITTEN_BASS.map((x, i) => ({
        ...x,
        midi: i === 2 ? third : i === 4 && other !== undefined ? other : x.midi,
      }));
      const extra = {
        bass: [
          {
            ...base.extra.bass[0]!,
            activeTake: 1,
            takes: [
              base.extra.bass[0]!.takes[0]!,
              { file: 'audio/bass-2.wav', notesFile: { format: 'krasibeats-bass-notes', notes } },
            ],
          },
        ],
      };
      return { before, after, extra };
    };
    await expectVerdict('bass-edit-note', 'third note G2', 'PASS', withTake(43));
    await expectVerdict('bass-edit-note', 'third note G1 (nearest below)', 'PASS', withTake(31));
    await expectVerdict('bass-edit-note', 'third note G3 (an octave up)', 'FAIL', withTake(55));
    await expectVerdict('bass-edit-note', 'third note A', 'FAIL', withTake(45));
    await expectVerdict('bass-edit-note', 'the fifth note changed too', 'FAIL', withTake(43, 40));
  }

  process.stdout.write(
    failures ? `\n${failures} checks gave the wrong verdict\n` : '\nall checks right\n',
  );
  process.exitCode = failures ? 1 : 0;
}

main().catch((error: unknown) => {
  process.stderr.write(`selftest failed: ${(error as Error).stack}\n`);
  process.exitCode = 1;
});
