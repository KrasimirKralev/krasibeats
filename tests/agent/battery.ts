#!/usr/bin/env node
// The studio agent battery: real agent turns against a scratch core, each judged by what it did
// to the song (a check on the song before and after), never by what the agent said.
//
//   node tests/agent/battery.ts [--only id,id] [--label name] [--out-root dir] [--limit 40]
//                               [--gap 20] [--max-utilization 0.98] [--profile dir] [--list]
//
// --profile: the Claude Code config folder the turns sign in with (agent.claudeConfigDir); without
// it they use the default Claude Code sign-in. Only the folder is passed on.
//
// Every real turn is written to a ledger (`<out-root>/ledger.json`) BEFORE it starts and completed
// after it: the battery refuses to start a turn past the limit, keeps the gap between turns, and
// stops for good after a usage-limit or rate-limit error, or once the plan's allowance reads at or
// above --max-utilization (delete `stopped` from the ledger by hand once that is understood).
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { songSummary } from '../../core/src/agent/summary.ts';
import type { AgentEvent } from '../../core/src/core.ts';
import type { Song } from '../../core/src/model/types.ts';
import { diffPaths, withoutSession } from './battery-check.ts';
import { AFTER_CASES } from './battery-after.ts';
import { CASES, findCases, isRealTurn } from './battery-cases.ts';
import type {
  Case,
  CaseHelpers,
  History,
  StackKind,
  TurnRecord,
  Verdict,
} from './battery-cases.ts';
import { makeSongFolder } from './battery-songs.ts';
import type { SongTruth } from './battery-songs.ts';
import { agentEvents, readJsonLines, startStack, TRACE_WRAPPER } from './battery-stack.ts';
import type { Stack } from './battery-stack.ts';

const DEFAULT_OUT_ROOT = join(homedir(), '.cache', 'krasibeats', 'agent-battery');
/** From --profile; unset means the default Claude Code sign-in (never read its credentials). */
let profile: string | undefined;
/** --fake: run each case's `fake` commands instead of a real turn (plumbing only, no claude). */
let fakeMode = false;
const TURN_TIMEOUT_MS = 8 * 60_000;
/** After done: a tool call already on the wire may still land (after the group closed). */
const SETTLE_MS = 1500;
const SETTLE_AFTER_CANCEL_MS = 5000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- the raw stream -------------------------------------------------------------------------

interface RateReading {
  status: string | null;
  type: string | null;
  utilization: number | null;
  resetsAt: number | null;
  /** Each window the plan reports (seven_day, five_hour, …): status and utilization. */
  windows: Record<string, { status?: string; utilization?: number; resetsAt?: number }>;
}

interface Tokens {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

interface TraceFacts {
  file: string | null;
  init: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  costUsd: number | null;
  numTurns: number | null;
  durationMs: number | null;
  models: string[];
  /** Summed over the assistant messages (also when a cancelled turn has no result line). */
  tokens: Tokens;
  rate: RateReading | null;
  /** Why the battery must stop (usage or rate limit), else null. */
  limit: string | null;
}

const LIMIT_WORDS = /usage limit|rate.?limit|limit reached|limit will reset|quota|\b429\b/i;
const ALLOWED = new Set(['allowed', 'allowed_warning']);

function rateReading(events: Record<string, unknown>[]): RateReading | null {
  const last = events.at(-1) as
    | {
        rate_limit_info?: {
          status?: string;
          rateLimitType?: string;
          utilization?: number;
          resetsAt?: number;
          unifiedWindows?: RateReading['windows'];
        };
      }
    | undefined;
  const info = last?.rate_limit_info;
  if (!info) return null;
  return {
    status: info.status ?? null,
    type: info.rateLimitType ?? null,
    // The top-level number is only there with a warning; the window always carries it.
    utilization:
      typeof info.utilization === 'number'
        ? info.utilization
        : (info.unifiedWindows?.[info.rateLimitType ?? '']?.utilization ?? null),
    resetsAt: info.resetsAt ?? null,
    windows: info.unifiedWindows ?? {},
  };
}

/** A reason to stop before the plan's allowance runs out, else null. */
export function allowanceStop(rate: RateReading | null, maxUtilization: number): string | null {
  if (!rate) return null;
  const windows = { ...rate.windows };
  if (rate.type)
    windows[rate.type] ??= {
      status: rate.status ?? undefined,
      utilization: rate.utilization ?? undefined,
    };
  for (const [name, w] of Object.entries(windows)) {
    if (w.status && !ALLOWED.has(w.status)) return `${name} window status ${w.status}`;
    if (typeof w.utilization === 'number' && w.utilization >= maxUtilization) {
      return `${name} allowance at ${w.utilization} (stop at ${maxUtilization})`;
    }
  }
  return null;
}

async function traceFacts(file: string | null): Promise<TraceFacts> {
  const lines = file ? await readJsonLines(file) : [];
  const init = lines.find((l) => l.type === 'system' && l.subtype === 'init') ?? null;
  const result = lines.findLast((l) => l.type === 'result') ?? null;
  const rateEvents = lines.filter((l) => l.type === 'rate_limit_event');
  const rate = rateReading(rateEvents);
  let limit: string | null = null;
  if (rate?.status === 'rejected') limit = `rate_limit_event rejected (${rate.type})`;
  const tokens: Tokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const line of lines) {
    if (line.type !== 'assistant') continue;
    if (typeof line.error === 'string' && LIMIT_WORDS.test(line.error)) {
      limit = `assistant error ${line.error}`;
    }
    const usage = (line.message as { usage?: Record<string, number> } | undefined)?.usage;
    if (usage) {
      tokens.input += usage.input_tokens ?? 0;
      tokens.cacheWrite += usage.cache_creation_input_tokens ?? 0;
      tokens.cacheRead += usage.cache_read_input_tokens ?? 0;
      tokens.output += usage.output_tokens ?? 0;
    }
  }
  if (result?.is_error === true && LIMIT_WORDS.test(String(result.result ?? ''))) {
    limit = `result: ${String(result.result)}`;
  }
  const modelUsage = (result?.modelUsage ?? {}) as Record<string, unknown>;
  return {
    file,
    init,
    result,
    costUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    numTurns: typeof result?.num_turns === 'number' ? result.num_turns : null,
    durationMs: typeof result?.duration_ms === 'number' ? result.duration_ms : null,
    models: Object.keys(modelUsage),
    tokens,
    rate,
    limit,
  };
}

// ---- the ledger: every real turn of every run, the limit and the gap ------------------------

interface LedgerTurn {
  n: number;
  at: string;
  run: string;
  caseId: string;
  text: string;
  /** The Claude Code config folder the turn signed in with. */
  profile?: string;
  /** pending until the turn ended (a killed battery leaves it pending: it still counts). */
  state: 'pending' | 'done';
  seconds?: number;
  costUsd?: number | null;
  numTurns?: number | null;
  model?: string | null;
  tokens?: Tokens;
  rate?: RateReading | null;
  error?: string | null;
  /** False when claude never started (no stream): it does not count against the limit. */
  ranClaude?: boolean;
}

interface Ledger {
  limit: number;
  turns: LedgerTurn[];
  lastEndedAt: number;
  stopped?: string;
}

class BudgetRefused extends Error {}

class Budget {
  private ledger: Ledger = { limit: 40, turns: [], lastEndedAt: 0 };
  private readonly file: string;
  private readonly limit: number;
  private readonly gapMs: number;

  constructor(file: string, limit: number, gapMs: number) {
    this.file = file;
    this.limit = limit;
    this.gapMs = gapMs;
  }

  async load(): Promise<void> {
    try {
      this.ledger = JSON.parse(await readFile(this.file, 'utf8')) as Ledger;
    } catch {
      this.ledger = { limit: this.limit, turns: [], lastEndedAt: 0 };
    }
    this.ledger.limit = this.limit;
  }

  get used(): number {
    return this.ledger.turns.filter((t) => t.ranClaude !== false).length;
  }

  get stopped(): string | undefined {
    return this.ledger.stopped;
  }

  /** Waits out the gap, then writes a pending entry; refuses past the limit or after a stop. */
  async begin(entry: {
    run: string;
    caseId: string;
    text: string;
    profile: string;
  }): Promise<LedgerTurn> {
    if (this.ledger.stopped) throw new BudgetRefused(`stopped: ${this.ledger.stopped}`);
    if (this.used >= this.ledger.limit) {
      throw new BudgetRefused(`the limit of ${this.ledger.limit} real turns is spent`);
    }
    const wait = this.ledger.lastEndedAt + this.gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    const turn: LedgerTurn = {
      n: this.ledger.turns.length + 1,
      at: new Date().toISOString(),
      state: 'pending',
      ...entry,
    };
    this.ledger.turns.push(turn);
    await this.save();
    return turn;
  }

  async complete(turn: LedgerTurn, fields: Partial<LedgerTurn>, stop?: string): Promise<void> {
    Object.assign(turn, fields, { state: 'done' });
    this.ledger.lastEndedAt = Date.now();
    if (stop) this.ledger.stopped = stop;
    await this.save();
  }

  private async save(): Promise<void> {
    await writeFile(this.file, `${JSON.stringify(this.ledger, null, 2)}\n`);
  }

  totalCost(): number {
    return this.ledger.turns.reduce((sum, t) => sum + (t.costUsd ?? 0), 0);
  }
}

// ---- running one case -----------------------------------------------------------------------

interface TurnResult extends TurnRecord {
  trace: TraceFacts;
  done: AgentEvent | null;
  timedOut: boolean;
  fake: boolean;
}

const NO_TRACE: TraceFacts = {
  file: null,
  init: null,
  result: null,
  costUsd: null,
  numTurns: null,
  durationMs: null,
  models: [],
  tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
  rate: null,
  limit: null,
};

/** --fake: the case's own commands stand in for the agent (no claude, no turn spent). */
async function fakeTurn(h: CaseHelpers, c: Case, text: string, before: Song): Promise<TurnResult> {
  const started = Date.now();
  const ids = { conversationId: 'fake', turnId: `fake-${started}` };
  const events: AgentEvent[] = [];
  const errors: string[] = [];
  let reply = '';
  try {
    if (!c.fake) throw new Error('this case has no --fake steps');
    const out = await c.fake(h, before);
    for (const tool of out.tools) events.push({ ...ids, kind: 'tool', tool, summary: tool });
    reply = out.reply;
    if (reply) events.push({ ...ids, kind: 'text', text: reply });
  } catch (error) {
    errors.push((error as Error).message);
    events.push({ ...ids, kind: 'error', text: (error as Error).message });
  }
  events.push({ ...ids, kind: 'done' });
  return {
    text,
    ...ids,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    events,
    toolCalls: events.filter((e) => e.kind === 'tool').length,
    replies: reply ? [reply] : [],
    errors,
    cancelled: false,
    sawResult: true,
    trace: NO_TRACE,
    done: events.at(-1)!,
    timedOut: false,
    fake: true,
  };
}

/** sha1 of every file in the song's audio/ folder (peaks files aside: the core may redo them). */
async function audioHashes(songDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const dir = join(songDir, 'audio');
  for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
    if (name.endsWith('.peaks')) continue;
    const bytes = await readFile(join(dir, name)).catch(() => null);
    if (bytes) out[`audio/${name}`] = createHash('sha1').update(bytes).digest('hex');
  }
  return out;
}

interface CaseResult {
  id: string;
  item: string;
  verdict: Verdict | 'ERROR' | 'SKIPPED';
  why: string;
  undo: string;
  toolCalls: number;
  seconds: number;
  /** null when a turn had no result line (cancelled): its cost is not known. */
  costUsd: number | null;
  said: string;
  summaryChars: number;
  songDir?: string;
  turns: Omit<TurnResult, 'events'>[];
}

async function newTraceFile(dir: string, before: Set<string>): Promise<string | null> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl') && !before.has(f));
  files.sort();
  return files.length ? join(dir, files.at(-1)!) : null;
}

async function runTurn(
  stack: Stack,
  c: Case,
  text: string,
  conversationId: string | undefined,
): Promise<TurnResult> {
  const traceBefore = new Set(await readdir(stack.traceDir));
  const from = stack.events.length;
  const started = Date.now();
  const sent = await stack.call<{ conversationId: string; turnId: string }>('agent.send', {
    text,
    ...(conversationId ? { conversationId } : {}),
  });
  let cancelled = false;
  let timedOut = false;
  let done: AgentEvent | null = null;
  for (;;) {
    const events = agentEvents(stack.events.slice(from), sent.turnId);
    done = events.find((e) => e.kind === 'done') ?? null;
    if (done) break;
    const tools = events.filter((e) => e.kind === 'tool').length;
    if (c.cancelAfterTools !== undefined && !cancelled && tools >= c.cancelAfterTools) {
      cancelled = true;
      await stack.call('agent.cancel', { conversationId: sent.conversationId });
    }
    const elapsed = Date.now() - started;
    if (elapsed > TURN_TIMEOUT_MS && !timedOut) {
      timedOut = true;
      await stack.call('agent.cancel', { conversationId: sent.conversationId });
    }
    // A lost event stream must not hold the battery (and the machine lock) forever.
    if (elapsed > TURN_TIMEOUT_MS + 60_000) throw new Error(`no done event for ${sent.turnId}`);
    await sleep(100);
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  await sleep(cancelled ? SETTLE_AFTER_CANCEL_MS : SETTLE_MS);
  const events = agentEvents(stack.events.slice(from), sent.turnId);
  const trace = await traceFacts(await newTraceFile(stack.traceDir, traceBefore));
  return {
    text,
    conversationId: sent.conversationId,
    turnId: sent.turnId,
    seconds,
    events,
    toolCalls: events.filter((e) => e.kind === 'tool').length,
    replies: events.filter((e) => e.kind === 'text').map((e) => e.text ?? ''),
    errors: events.filter((e) => e.kind === 'error').map((e) => e.text ?? ''),
    cancelled,
    sawResult: trace.result !== null,
    trace,
    done,
    timedOut,
    fake: false,
  };
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function runCase(
  stack: Stack,
  c: Case,
  budget: Budget,
  runName: string,
  outDir: string,
  maxUtilization: number,
): Promise<CaseResult> {
  const dir = join(outDir, 'turns', c.id);
  await mkdir(dir, { recursive: true });
  const songDir = join(stack.songsDir, `${c.id}-${Date.now()}`);
  await makeSongFolder(songDir, c.song);
  await stack.call('song.open', { path: songDir });
  const helpers: CaseHelpers = { call: stack.call, song: stack.song, songDir };
  if (c.setup) await c.setup(helpers);
  const truth = await readFile(join(songDir, 'truth.json'), 'utf8')
    .then((text) => JSON.parse(text) as SongTruth)
    .catch(() => null);
  if (truth) await writeFile(join(dir, 'truth.json'), json(truth));
  const before = await stack.song();
  const histBefore = await stack.call<History>('history');
  const filesBefore = await audioHashes(songDir);
  await writeFile(join(dir, 'before.json'), json(before));
  const turns: TurnResult[] = [];
  const songs: Song[] = [];
  const histories: History[] = [];
  let conversationId: string | undefined;
  const real = isRealTurn(c) && !fakeMode;
  let stopReason: string | null = null;
  for (const [i, text] of c.turns.entries()) {
    const entry = real
      ? await budget.begin({
          run: runName,
          caseId: c.id,
          text,
          profile:
            c.stack === 'logged-out' ? 'empty scratch profile' : (profile ?? 'default sign-in'),
        })
      : null;
    const turn = fakeMode
      ? await fakeTurn(helpers, c, text, before)
      : await runTurn(stack, c, text, conversationId);
    conversationId = turn.conversationId;
    turns.push(turn);
    const song = await stack.song();
    songs.push(song);
    histories.push(await stack.call<History>('history'));
    await writeFile(join(dir, `song-after-turn-${i + 1}.json`), json(song));
    const limitFromEvents = turn.errors.find((e) => LIMIT_WORDS.test(e)) ?? null;
    stopReason =
      turn.trace.limit ??
      (limitFromEvents ? `agent error: ${limitFromEvents}` : null) ??
      allowanceStop(turn.trace.rate, maxUtilization);
    if (entry) {
      await budget.complete(
        entry,
        {
          seconds: turn.seconds,
          costUsd: turn.trace.costUsd,
          numTurns: turn.trace.numTurns,
          model: turn.trace.models.join(', ') || String(turn.trace.init?.model ?? '') || null,
          tokens: turn.trace.tokens,
          rate: turn.trace.rate,
          error: turn.errors.join(' | ') || null,
          ranClaude: turn.trace.file !== null,
        },
        stopReason ?? undefined,
      );
    }
    const r = turn.trace.rate;
    log(
      `  turn "${text.slice(0, 50)}": ${turn.seconds} s, ${turn.toolCalls} tool calls, ` +
        `$${turn.trace.costUsd ?? '?'}, allowance ${r?.type ?? '?'} ${r?.utilization ?? '?'} ` +
        `${r?.status ?? ''}${turn.errors.length ? `, error: ${turn.errors.join(' | ')}` : ''}`,
    );
    if (stopReason) break;
  }
  const after = songs.at(-1) ?? before;
  const histAfter = histories.at(-1) ?? histBefore;
  let extra: Record<string, unknown> = {};
  if (c.collect) {
    try {
      extra = await c.collect(helpers, after);
    } catch (error) {
      extra = { collectError: (error as Error).message };
    }
  }
  await writeFile(join(dir, 'extra.json'), json(extra));
  let check: { verdict: CaseResult['verdict']; why: string };
  try {
    check = await c.check({
      before,
      after,
      histBefore,
      histAfter,
      turns,
      songs,
      songDir,
      truth,
      extra,
    });
  } catch (error) {
    check = { verdict: 'FAIL', why: `check threw: ${(error as Error).message}` };
  }
  // Recordings are never rewritten: every file that was there must be there, byte for byte.
  const filesAfter = await audioHashes(songDir);
  const touched = Object.keys(filesBefore).filter((f) => filesAfter[f] !== filesBefore[f]);
  if (touched.length) {
    check = { verdict: 'FAIL', why: `recordings rewritten or gone on disk: ${touched.join(', ')}` };
  }
  // One UNDO after the last turn must give back the song before that turn (session aside).
  let undo = 'n/a (no undo step)';
  const lastBefore = songs.length >= 2 ? songs.at(-2)! : before;
  const histLastBefore = histories.length >= 2 ? histories.at(-2)! : histBefore;
  if (c.undo !== false && histAfter.undo.length > histLastBefore.undo.length) {
    const added = histAfter.undo.length - histLastBefore.undo.length;
    await stack.call('undo');
    const undone = await stack.song();
    const diffs = diffPaths(withoutSession(lastBefore), withoutSession(undone));
    undo = diffs.length
      ? `FAIL (${added} steps added): ${diffs.slice(0, 6).join('; ')}`
      : `PASS${added > 1 ? ` but ${added} steps were added` : ''}`;
    if (added > 1 && check.verdict === 'PASS') check = { ...check, why: `${check.why}; ${undo}` };
    if (undo.startsWith('FAIL') && check.verdict !== 'FAIL') {
      check = { verdict: 'FAIL', why: `one undo did not restore the song: ${undo}` };
    }
    await writeFile(join(dir, 'after-undo.json'), json(undone));
  } else if (c.undo === false) {
    undo = 'n/a (session setting, not undoable by design)';
  }
  if (stopReason) check = { verdict: check.verdict, why: `STOPPED (${stopReason}); ${check.why}` };
  const missed = turns.find((t) => t.trace.file === null && !t.fake);
  if ((c.stack ?? 'main') !== 'missing-claude' && c.stack !== 'claude-is-a-folder' && missed) {
    // A verdict on a song nobody touched would be a false PASS.
    check = {
      verdict: 'ERROR',
      why: `the turn never reached claude: ${missed.errors.join(' | ')}`,
    };
  }

  await writeFile(join(dir, 'after.json'), json(after));
  await writeFile(
    join(dir, 'history.json'),
    json({ before: histBefore, afterEachTurn: histories }),
  );
  await writeFile(join(dir, 'events.json'), json(turns.map((t) => t.events)));
  for (const [i, t] of turns.entries()) {
    if (!t.trace.file) continue;
    await copyFile(t.trace.file, join(dir, `trace-${i + 1}.jsonl`));
    await copyFile(
      t.trace.file.replace(/\.jsonl$/, '.argv.json'),
      join(dir, `argv-${i + 1}.json`),
    ).catch(() => {});
  }
  const costs = turns.map((t) => t.trace.costUsd);
  const result: CaseResult = {
    id: c.id,
    item: c.item,
    verdict: check.verdict,
    why: check.why,
    undo,
    toolCalls: turns.reduce((s, t) => s + t.toolCalls, 0),
    seconds: Math.round(turns.reduce((s, t) => s + t.seconds, 0) * 10) / 10,
    costUsd: costs.some((x) => x === null) ? null : costs.reduce<number>((s, x) => s + (x ?? 0), 0),
    said: turns
      .map((t) => [...t.replies, ...t.errors.map((e) => `[error] ${e}`)].join(' / '))
      .join(' || '),
    summaryChars: songSummary(before).length,
    songDir,
    turns: turns.map(({ events: _events, ...rest }) => rest),
  };
  await writeFile(join(dir, 'result.json'), json(result));
  return result;
}

// ---- stacks ---------------------------------------------------------------------------------

async function openStack(kind: StackKind, outDir: string, stamp: string): Promise<Stack> {
  const root = join(outDir, `stack-${kind}`);
  await mkdir(root, { recursive: true });
  const agent: { claudePath?: string; claudeConfigDir?: string } =
    kind === 'main'
      ? { claudePath: TRACE_WRAPPER, claudeConfigDir: profile }
      : kind === 'missing-claude'
        ? { claudePath: join(root, 'no-such-claude'), claudeConfigDir: profile }
        : kind === 'claude-is-a-folder'
          ? { claudePath: root, claudeConfigDir: profile }
          : { claudePath: TRACE_WRAPPER, claudeConfigDir: join(root, 'empty-claude-profile') };
  if (kind === 'logged-out') await mkdir(join(root, 'empty-claude-profile'), { recursive: true });
  const seed = join(root, 'songs', 'seed');
  await mkdir(join(root, 'songs'), { recursive: true, mode: 0o700 });
  await makeSongFolder(seed, 'made');
  return startStack({ root, unit: `kb-battery-${stamp}-${kind}`, agent, lastSong: seed });
}

// ---- report ---------------------------------------------------------------------------------

const cell = (text: string, max = 140) => {
  const one = text.replace(/\s+/g, ' ').replaceAll('|', '/').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

function table(results: CaseResult[]): string {
  const rows = results.map(
    (r) =>
      `| ${r.id} | ${r.verdict} | ${cell(r.why, 120)} | ${cell(r.undo, 40)} | ${r.toolCalls} | ` +
      `${r.seconds} | ${r.costUsd === null ? '?' : r.costUsd.toFixed(3)} | ${cell(r.said)} |`,
  );
  return [
    '| case | verdict (song check) | why | one undo | tool calls | s | $ | what it said |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

function skipped(c: Case, why: string): CaseResult {
  return {
    id: c.id,
    item: c.item,
    verdict: 'SKIPPED',
    why,
    undo: 'n/a',
    toolCalls: 0,
    seconds: 0,
    costUsd: 0,
    said: '',
    summaryChars: 0,
    turns: [],
  };
}

const readJson = async <T>(file: string): Promise<T> =>
  JSON.parse(await readFile(file, 'utf8')) as T;

/**
 * Runs the checks again on a run's saved songs, without a turn: a check that was wrong is fixed
 * and re-judged, never paid for with another turn. Writes results-rejudged.json beside them.
 */
async function rejudge(runDir: string, cases: Case[]): Promise<void> {
  const old = await readJson<CaseResult[]>(join(runDir, 'results.json'));
  const out: CaseResult[] = [];
  for (const result of old) {
    const c = cases.find((x) => x.id === result.id);
    const dir = join(runDir, 'turns', result.id);
    if (!c || result.verdict === 'SKIPPED' || result.verdict === 'ERROR') {
      out.push(result);
      continue;
    }
    const before = await readJson<Song>(join(dir, 'before.json'));
    const after = await readJson<Song>(join(dir, 'after.json'));
    const history = await readJson<{ before: History; afterEachTurn: History[] }>(
      join(dir, 'history.json'),
    );
    const events = await readJson<AgentEvent[][]>(join(dir, 'events.json'));
    const songs: Song[] = [];
    for (let i = 1; i <= events.length; i++) {
      songs.push(await readJson<Song>(join(dir, `song-after-turn-${i}.json`)).catch(() => after));
    }
    const turns: TurnRecord[] = result.turns.map((t, i) => ({
      ...t,
      events: events[i] ?? [],
    }));
    const check = await c.check({
      before,
      after,
      histBefore: history.before,
      histAfter: history.afterEachTurn.at(-1) ?? history.before,
      turns,
      songs,
      songDir: result.songDir ?? '',
      truth: await readJson<SongTruth>(join(dir, 'truth.json')).catch(() => null),
      extra: await readJson<Record<string, unknown>>(join(dir, 'extra.json')).catch(() => ({})),
    });
    const keep = result.why.startsWith('STOPPED') ? `STOPPED; ${check.why}` : check.why;
    if (check.verdict !== result.verdict) log(`${result.id}: ${result.verdict} → ${check.verdict}`);
    out.push({ ...result, verdict: check.verdict, why: keep });
  }
  await writeFile(join(runDir, 'results-rejudged.json'), json(out));
  log(table(out));
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      only: { type: 'string' },
      label: { type: 'string', default: 'run' },
      'out-root': { type: 'string', default: DEFAULT_OUT_ROOT },
      limit: { type: 'string', default: '40' },
      gap: { type: 'string', default: '20' },
      'max-utilization': { type: 'string', default: '0.98' },
      profile: { type: 'string' },
      list: { type: 'boolean', default: false },
      rejudge: { type: 'string' },
      phase: { type: 'string' },
      fake: { type: 'boolean', default: false },
    },
  });
  const all = [...CASES, ...AFTER_CASES];
  const phase = values.phase ?? 'baseline';
  // after = the newer cases first (a stop on the allowance still leaves them), then the
  // baseline cases marked for a second look.
  const byPhase =
    phase === 'all'
      ? all
      : phase === 'after'
        ? [...AFTER_CASES, ...CASES.filter((c) => c.regression)]
        : all.filter((c) => (c.phase ?? 'baseline') === 'baseline');
  const chosen = values.only
    ? findCases(
        all,
        values.only.split(',').map((s) => s.trim()),
      )
    : byPhase;
  // --fake can only run the cases that say which commands stand in for the agent.
  const cases = values.fake && !values.only ? chosen.filter((c) => c.fake) : chosen;
  fakeMode = values.fake;
  if (values.rejudge) {
    await rejudge(values.rejudge, all);
    return;
  }
  if (values.list) {
    for (const c of cases) log(`${c.id}\t${c.item}\t${c.stack ?? 'main'}\t${c.turns.join(' → ')}`);
    return;
  }
  const outRoot = values['out-root'];
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  // Local time, so the folder names read as the clock did.
  const stamp =
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const runName = `${stamp}-${values.label}`;
  const outDir = join(outRoot, 'runs', runName);
  await mkdir(outDir, { recursive: true });
  // git may drop the bit; the core spawns the wrapper directly.
  await chmod(TRACE_WRAPPER, 0o755);
  const budget = new Budget(
    join(outRoot, 'ledger.json'),
    Number(values.limit),
    Number(values.gap) * 1000,
  );
  await budget.load();
  if (budget.stopped) throw new Error(`The battery is stopped: ${budget.stopped}`);
  const maxUtilization = Number(values['max-utilization']);
  profile = values.profile;
  log(
    `battery ${runName}: ${cases.length} cases, ${budget.used} real turns used so far, ` +
      `profile ${profile ?? 'default sign-in'}, stop at ${maxUtilization}`,
  );

  const stacks = new Map<StackKind, Stack>();
  const results: CaseResult[] = [];
  try {
    for (const c of cases) {
      const kind = c.stack ?? 'main';
      let stack = stacks.get(kind);
      if (!stack) {
        stack = await openStack(kind, outDir, stamp);
        stacks.set(kind, stack);
      }
      log(`case ${c.id}`);
      try {
        const result = await runCase(stack, c, budget, runName, outDir, maxUtilization);
        results.push(result);
        log(`  → ${result.verdict}: ${cell(result.why, 200)} | undo ${result.undo}`);
        if (result.why.startsWith('STOPPED')) break;
      } catch (error) {
        if (error instanceof BudgetRefused) {
          results.push(skipped(c, error.message));
          log(`  → not run: ${error.message}`);
          break;
        }
        results.push({
          ...skipped(c, `harness error: ${(error as Error).message}`),
          verdict: 'ERROR',
        });
        log(`  → ERROR ${(error as Error).stack}`);
      }
    }
  } finally {
    for (const stack of stacks.values()) await stack.stop();
  }
  await writeFile(join(outDir, 'results.json'), json(results));
  await writeFile(
    join(outDir, 'table.md'),
    `${table(results)}\n\nReal turns used in total: ${budget.used}; ` +
      `notional cost in total: $${budget.totalCost().toFixed(3)}\n`,
  );
  log(`\n${table(results)}\n`);
  log(`results: ${join(outDir, 'results.json')}`);
  log(`real turns used: ${budget.used}, notional cost so far $${budget.totalCost().toFixed(3)}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`battery failed: ${(error as Error).stack ?? String(error)}\n`);
  process.exitCode = 1;
});
