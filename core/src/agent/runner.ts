// Agent turns: one headless Claude Code run per message. Its stream-json output becomes
// `agent` events; every edit it makes through `kb mcp` carries the turn's undo group, so the whole
// turn is one undo step.
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { COMMANDS, labelFor } from '../commands/registry.ts';
import type { AgentEvent, AgentService, Core } from '../core.ts';
import type { AgentFocus, AgentStatus } from '../core-types.ts';
import { UserError } from '../errors.ts';
import { findExecutable, isProgram } from '../locations.ts';
import { log } from '../log.ts';
import { findTool, SUMMARY_TOOL } from '../mcp/tools.ts';
import { newId } from '../model/ids.ts';
import { nodeChildEnv } from './node-child.ts';
import { focusLine, STUDIO_PROMPT } from './prompt.ts';

export interface AgentRunnerOptions {
  core: Core;
  /** bin/kb.ts: the MCP server the turn's claude starts. */
  kbScript: string;
  /** Another node binary for the MCP server than the one this core runs on. */
  nodePath?: string;
  /** Per-turn MCP configs live here; it is also claude's fixed cwd, which `--resume` needs. */
  workDir: string;
  /** Default: settings.agent.claudePath, else the first `claude` found, looked up at each turn. */
  claudePath?: string;
  /** Only set CLAUDE_CONFIG_DIR when the settings ask for it. */
  claudeConfigDir?: string;
  /** Environment for claude (tests pass a throwaway one). */
  env?: NodeJS.ProcessEnv;
  turnTimeoutMs?: number;
}

type Child = ChildProcessByStdio<null, Readable, Readable>;

interface Turn {
  conversationId: string;
  turnId: string;
  groupId: string;
  configFile: string;
  child: Child | null;
  timer: ReturnType<typeof setTimeout> | null;
  sawResult: boolean;
  errored: boolean;
  cancelled: boolean;
  finished: boolean;
  resumed: boolean;
  /** claude's own failure notice (no login, usage limit, API error), kept for the error event. */
  apiError: { code: string; text: string } | null;
  stderr: string;
  ended: Promise<void>;
  markEnded: () => void;
}

interface StreamBlock {
  type?: string;
  text?: string;
  name?: string;
  input?: unknown;
}

interface StreamMessage {
  type?: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  result?: unknown;
  /** Set on claude's own failure notices, which it dresses as an assistant message. */
  is_api_error_message?: boolean;
  error?: string;
  message?: { model?: string; content?: StreamBlock[] };
}

const KILL_GRACE_MS = 3000;

/** Plain words for a tool call: the command's undo label ("Add marker"), else its description. */
export function describeTool(name: string, input: unknown): { tool: string; summary: string } {
  const tool = findTool(name);
  if (!tool) return { tool: name, summary: name };
  if (!tool.command) return { tool: SUMMARY_TOOL, summary: 'Read the song' };
  const def = COMMANDS.get(tool.command);
  if (!def) return { tool: tool.command, summary: tool.command };
  let summary = def.description;
  try {
    // Labels may read the arguments, which the core has not checked yet.
    if (def.label !== undefined) summary = labelFor(def, input ?? {});
  } catch {
    // Keep the description.
  }
  return { tool: def.name, summary };
}

/**
 * The window shows the agent's words as they are, so a model that writes Markdown anyway would
 * show its marks ("**bold**", "- item", `code`). Takes the marks off and keeps the words.
 */
export function plainText(text: string): string {
  return text
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*[-*•][ \t]+/gm, '')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .trim();
}

/** Claude's option parser would take a leading '-' as a flag; a space keeps it a prompt. */
export function promptArg(text: string): string {
  const clean = text.replaceAll('\0', '');
  return clean.startsWith('-') ? ` ${clean}` : clean;
}

function groupLabel(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return `Agent: ${oneLine.length > 40 ? `${oneLine.slice(0, 39)}…` : oneLine}`;
}

const NOT_SIGNED_IN =
  'Claude is not signed in for the studio. Run `claude` in a terminal and sign in, or set ' +
  'agent.claudeConfigDir in settings.json to a profile that is signed in.';

/** "It resets Dec 25, 6pm." from claude's notice ("… · resets Dec 25, 6pm" or "…|<epoch s>"). */
function resetWords(reason: string): string {
  const epoch = /\|(\d{10})\b/.exec(reason)?.[1];
  if (epoch) {
    const when = new Date(Number(epoch) * 1000).toLocaleString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    return ` It resets ${when}.`;
  }
  const when = /\bresets?\s+(?:at\s+)?([^|·∙]+)/i
    .exec(reason)?.[1]
    ?.trim()
    .replace(/[.\s]+$/, '');
  return when ? ` It resets ${when}.` : '';
}

/**
 * Plain words for a turn claude could not finish. claude's own ("API Error: 529 {…}", "Not
 * logged in · Please run /login") say nothing the player can act on; they go to the log as they
 * are.
 * `code` is the `error` of claude's failure notice (authentication_failed, rate_limit, …).
 */
export function friendlyFailure(reason: string, code?: string): string {
  if (
    code === 'authentication_failed' ||
    /not logged in|please run \/login|invalid api key/i.test(reason)
  ) {
    return NOT_SIGNED_IN;
  }
  if (
    code === 'rate_limit' ||
    /usage limit|hit your (?:\w+ )?limit|limit reached|rate.?limit|\b429\b/i.test(reason)
  ) {
    return (
      'The Claude account the studio signs in with has reached its usage limit, so the agent ' +
      `cannot answer for now.${resetWords(reason)} Recording and editing work as usual.`
    );
  }
  if (code === 'billing_error' || /credit balance|billing/i.test(reason)) {
    return (
      'The Claude account the studio signs in with has no credit left, so the agent cannot ' +
      'answer. Recording and editing work as usual.'
    );
  }
  if (
    /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|connection error|fetch failed/i.test(
      reason,
    )
  ) {
    return 'Claude could not be reached. Check the internet connection and try again.';
  }
  if (
    code === 'server_error' ||
    /overloaded|API Error: 5\d\d|internal server error/i.test(reason)
  ) {
    return 'Claude is busy right now; try again in a minute.';
  }
  if (/^API Error/i.test(reason)) {
    return 'Claude could not answer this message (the details are in the core log). Try again.';
  }
  return reason || 'The agent could not finish';
}

// Node's own words ("spawn /x EACCES") tell the player nothing; the details go to the log.
function spawnFailure(error: NodeJS.ErrnoException, claude: string): string {
  if (error.code === 'ENOENT') {
    return `Claude Code was not found (${claude}); install it or set agent.claudePath in settings`;
  }
  if (error.code === 'EACCES' || error.code === 'ENOTDIR' || error.code === 'EISDIR') {
    return (
      `Claude Code could not be started: ${claude} is not a program this computer can run. ` +
      'Set agent.claudePath in settings.json to the claude program.'
    );
  }
  return 'Claude Code could not be started (see the core log)';
}

export class AgentRunner implements AgentService {
  private readonly opts: AgentRunnerOptions;
  /** Our conversation id → Claude Code session id, for --resume. */
  private readonly sessions = new Map<string, string>();
  private turn: Turn | null = null;

  constructor(opts: AgentRunnerOptions) {
    this.opts = opts;
  }

  send(
    text: string,
    conversationId?: string,
    focus?: AgentFocus,
  ): { conversationId: string; turnId: string } {
    if (this.turn) throw new UserError('The agent is still answering the last message');
    // The song as the player sees it now; and nothing may fail once the turn is taken.
    const selected = focusLine(this.opts.core.song, focus);
    const prompt = selected ? `${text}\n\n${selected}` : text;
    let markEnded = () => {};
    const ended = new Promise<void>((resolve) => (markEnded = resolve));
    const turnId = newId('turn');
    const turn: Turn = {
      conversationId: conversationId ?? newId('conv'),
      turnId,
      groupId: `agent-${turnId}`,
      configFile: join(this.opts.workDir, `mcp-${turnId}.json`),
      child: null,
      timer: null,
      sawResult: false,
      errored: false,
      cancelled: false,
      finished: false,
      resumed: false,
      apiError: null,
      stderr: '',
      ended,
      markEnded,
    };
    this.turn = turn;
    const { core } = this.opts;
    core.beginGroup(turn.groupId, groupLabel(text));
    // Read now: a model chosen while this turn starts is for the next one.
    const model = core.settings.agent?.model ?? 'sonnet';
    this.start(turn, prompt, model).catch((error: unknown) => {
      log.error('Could not start the agent', error);
      this.fail(turn, 'The agent could not start (see the core log)');
      void this.finish(turn);
    });
    return { conversationId: turn.conversationId, turnId };
  }

  /** The claude program a turn would start now; undefined when this computer has none. */
  private async claude(): Promise<string | undefined> {
    const { core, claudePath, env } = this.opts;
    return (
      claudePath ??
      core.settings.agent?.claudePath ??
      (await findExecutable('claude', env ?? process.env))
    );
  }

  async status(): Promise<AgentStatus> {
    const claude = await this.claude();
    if (claude === undefined) {
      return {
        available: false,
        why: 'The agent runs on Claude Code, which is not on this computer: install it and sign in.',
      };
    }
    if (await isProgram(claude)) return { available: true };
    return {
      available: false,
      why:
        `The agent cannot start: agent.claudePath in settings.json names ${claude}, which is not ` +
        'a program this computer can run.',
    };
  }

  cancel(conversationId: string): void {
    const turn = this.turn;
    if (!turn || turn.conversationId !== conversationId || turn.finished) return;
    turn.cancelled = true;
    if (turn.child) this.kill(turn);
    else void this.finish(turn);
  }

  interrupt(why: string): void {
    if (!this.turn) return;
    this.fail(this.turn, why);
    this.cancel(this.turn.conversationId);
  }

  async close(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    this.cancel(turn.conversationId);
    await Promise.race([turn.ended, new Promise((r) => setTimeout(r, KILL_GRACE_MS + 1000))]);
  }

  private async start(turn: Turn, prompt: string, model: string): Promise<void> {
    const { core, workDir } = this.opts;
    const claude = (await this.claude()) ?? 'claude';
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    // The MCP server finds the core through XDG_CONFIG_HOME; the token stays in its 0600 file.
    const config = {
      mcpServers: {
        krasibeats: {
          type: 'stdio',
          command: this.opts.nodePath ?? process.execPath,
          args: [this.opts.kbScript, 'mcp'],
          env: {
            KB_AGENT_GROUP: turn.groupId,
            XDG_CONFIG_HOME: dirname(core.configDir),
            ...nodeChildEnv(),
          },
        },
      },
    };
    await writeFile(turn.configFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    if (turn.cancelled) {
      await unlink(turn.configFile).catch(() => {});
      return;
    }
    const args = [
      '-p',
      promptArg(prompt),
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      model,
      '--mcp-config',
      turn.configFile,
      '--strict-mcp-config',
      // Without this claude loads the user's own hooks, plugins and CLAUDE.md into every studio
      // turn (measured: a 250 000-token first message instead of 5 000). Sign-in is not a setting.
      '--setting-sources',
      'project',
      '--tools',
      '',
      '--allowedTools',
      'mcp__krasibeats',
      '--append-system-prompt',
      STUDIO_PROMPT,
    ];
    const session = this.sessions.get(turn.conversationId);
    if (session) {
      args.push('--resume', session);
      turn.resumed = true;
    }
    const env = { ...(this.opts.env ?? process.env) };
    delete env.KB_AGENT_GROUP;
    // Ours, not claude's: a program it starts may be an Electron one.
    delete env.ELECTRON_RUN_AS_NODE;
    // `--setting-sources` leaves out ~/.claude, but claude also reads the CLAUDE.md of every folder
    // above its own, so one in the home folder came along with each message.
    env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1';
    if (this.opts.claudeConfigDir) env.CLAUDE_CONFIG_DIR = this.opts.claudeConfigDir;
    const child = spawn(claude, args, { cwd: workDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    turn.child = child;
    turn.timer = setTimeout(
      () => {
        this.fail(turn, 'The agent took too long and was stopped');
        this.kill(turn);
      },
      this.opts.turnTimeoutMs ?? 10 * 60_000,
    );
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      turn.stderr = (turn.stderr + chunk).slice(-4000);
    });
    createInterface({ input: child.stdout }).on('line', (line) => this.onLine(turn, line));
    child.on('error', (error: NodeJS.ErrnoException) => {
      log.error(`Could not start ${claude}`, error);
      this.fail(turn, spawnFailure(error, claude));
      void this.finish(turn);
    });
    child.on('close', (code, signal) => {
      if (!turn.sawResult && !turn.cancelled && !turn.errored) {
        log.error(`claude ended (${signal ?? `exit ${code}`}) without a result`, turn.stderr);
        this.fail(
          turn,
          turn.apiError
            ? friendlyFailure(turn.apiError.text, turn.apiError.code)
            : 'The agent stopped unexpectedly (see the core log)',
        );
      }
      void this.finish(turn);
    });
  }

  private onLine(turn: Turn, line: string): void {
    let msg: StreamMessage;
    try {
      msg = JSON.parse(line) as StreamMessage;
    } catch {
      return;
    }
    if (typeof msg.session_id === 'string' && !turn.cancelled) {
      this.sessions.set(turn.conversationId, msg.session_id);
    }
    if (
      msg.type === 'assistant' &&
      (msg.is_api_error_message || msg.message?.model === '<synthetic>')
    ) {
      // Not the agent's words ("Not logged in · Please run /login"): the error result reports it,
      // in plain words, once.
      const text = (msg.message?.content ?? [])
        .map((block) => (block.type === 'text' ? (block.text ?? '') : ''))
        .join(' ')
        .trim();
      turn.apiError = { code: msg.error ?? 'unknown', text };
    } else if (msg.type === 'assistant') {
      for (const block of msg.message?.content ?? []) {
        const words = block.type === 'text' ? plainText(block.text ?? '') : '';
        if (words) {
          this.emit(turn, { kind: 'text', text: words });
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          this.emit(turn, { kind: 'tool', ...describeTool(block.name, block.input) });
        }
      }
    } else if (msg.type === 'result') {
      turn.sawResult = true;
      if (msg.is_error) {
        const reason =
          typeof msg.result === 'string' && msg.result.trim()
            ? msg.result.trim()
            : (turn.apiError?.text ?? '');
        log.warn(
          `Agent turn ended with an error (${msg.subtype ?? 'unknown'}, ` +
            `${turn.apiError?.code ?? 'no api error'})`,
          reason,
        );
        this.fail(turn, friendlyFailure(reason, turn.apiError?.code));
      }
    }
  }

  private emit(turn: Turn, event: Omit<AgentEvent, 'conversationId' | 'turnId'>): void {
    const { conversationId, turnId } = turn;
    this.opts.core.emit('agent', { conversationId, turnId, ...event });
  }

  private fail(turn: Turn, text: string): void {
    if (turn.finished || turn.errored || turn.cancelled) return;
    turn.errored = true;
    this.emit(turn, { kind: 'error', text });
  }

  private kill(turn: Turn): void {
    const child = turn.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, KILL_GRACE_MS).unref();
  }

  /** Ends the turn once (child closed, failed to start, or cancelled before it started). */
  private async finish(turn: Turn): Promise<void> {
    if (turn.finished) return;
    turn.finished = true;
    if (turn.timer) clearTimeout(turn.timer);
    // A resumed session that died without a result is likely gone: start fresh next time.
    if (turn.resumed && !turn.sawResult && !turn.cancelled) {
      this.sessions.delete(turn.conversationId);
    }
    await unlink(turn.configFile).catch(() => {});
    const { core } = this.opts;
    // Edits already queued land inside the group before it closes.
    const { changed, focus } = await core.queue.run(() => core.endGroup(turn.groupId));
    if (this.turn === turn) this.turn = null;
    this.emit(turn, {
      kind: 'done',
      ...(changed ? { groupId: turn.groupId } : {}),
      ...(focus ? { focus } : {}),
    });
    turn.markEnded();
  }
}
