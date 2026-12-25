// The agent runner with a fake `claude` (core/test/fixtures/fake-claude.ts) that starts the real
// `kb mcp` from the generated config: events stream, edits land, one undo step, UNDO reverts.
import { chmod, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../core.ts';
import { startServer } from '../server/http.ts';
import type { CoreServer } from '../server/http.ts';
import { ensureToken } from '../store/settings.ts';
import { startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { makeTestEnv, waitFor } from '../../test/helpers.ts';
import { KB, REPO_DIR } from '../../test/spawn.ts';
import { AgentRunner, describeTool, friendlyFailure, plainText, promptArg } from './runner.ts';
import type { AgentRunnerOptions } from './runner.ts';

const FAKE_CLAUDE = join(REPO_DIR, 'core', 'test', 'fixtures', 'fake-claude.ts');

let h: Harness;
let server: CoreServer;
let token: string;
let logFile: string;
let runnerOpts: AgentRunnerOptions;
let events: AgentEvent[];

interface LogEntry {
  event: string;
  argv?: string[];
  cwd?: string;
  claudeConfigDir?: string | null;
  noInstructionFiles?: string | null;
  config?: { mcpServers: { krasibeats: { command: string; args: string[]; env: object } } };
  pid?: number;
}

async function readLog(): Promise<LogEntry[]> {
  const text = await readFile(logFile, 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogEntry);
}

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(async () => {
  await chmod(FAKE_CLAUDE, 0o755);
  const env = await makeTestEnv('agent');
  logFile = join(env.root, 'fake-claude.log');
  events = [];
  h = await startHarness(
    {
      agent: (core) => {
        runnerOpts = {
          core,
          kbScript: KB,
          workDir: join(env.configDir, 'agent'),
          claudePath: FAKE_CLAUDE,
          env: { ...env.env, KB_FAKE_CLAUDE_LOG: logFile },
        };
        return new AgentRunner(runnerOpts);
      },
    },
    true,
    env,
  );
  h.core.on('agent', (e) => events.push(e));
  token = await ensureToken(env.configDir);
  server = await startServer({
    core: h.core,
    token,
    port: 0,
    distDir: join(env.root, 'no-dist'),
    configDir: env.configDir,
  });
});

afterEach(async () => {
  await server?.close();
  await h?.close();
});

const doneOf = (turnId: string) =>
  waitFor(() => events.find((e) => e.turnId === turnId && e.kind === 'done'), {
    timeout: 20_000,
    what: `done of ${turnId}`,
  });

describe('agent runner', () => {
  it('streams a turn, applies its edits as ONE undo step, and UNDO reverts the turn', async () => {
    const undoBefore = h.core.undo.history().undo.length;
    const sent = await h.run<{ conversationId: string; turnId: string }>('agent.send', {
      text: 'Mark the verse and the chorus',
    });
    const done = await doneOf(sent.turnId);
    const turn = events.filter((e) => e.turnId === sent.turnId);
    expect(turn.every((e) => e.conversationId === sent.conversationId)).toBe(true);
    expect(turn.map((e) => e.kind)).toEqual(['text', 'tool', 'tool', 'tool', 'text', 'done']);
    expect(turn.filter((e) => e.kind === 'tool').map((e) => [e.tool, e.summary])).toEqual([
      ['song_summary', 'Read the song'],
      ['marker.add', 'Add marker'],
      ['marker.add', 'Add marker'],
    ]);
    expect(turn[4]).toMatchObject({
      kind: 'text',
      text: 'Added VERSE at bar 3 and CHORUS at bar 5.',
    });
    expect(done).toMatchObject({ groupId: expect.any(String), focus: { start: 8, end: 16 } });

    expect(h.core.song.markers.map((m) => [m.name, m.beat])).toEqual([
      ['VERSE', 8],
      ['CHORUS', 16],
    ]);
    const undo = h.core.undo.history().undo;
    expect(undo.length).toBe(undoBefore + 1);
    expect(undo.at(-1)).toEqual({
      label: 'Agent: Mark the verse and the chorus',
      group: done.groupId,
    });
    await h.run('undo');
    expect(h.core.song.markers).toEqual([]);

    const [start] = (await readLog()).filter((e) => e.event === 'start');
    expect(start!.argv!.slice(0, 2)).toEqual(['-p', 'Mark the verse and the chorus']);
    expect(start!.argv).toContain('--strict-mcp-config');
    // The user's own Claude Code hooks, plugins and CLAUDE.md stay out of the studio agent: a probe
    // with them loaded made a 250 000-token first message; without them 5 000.
    expect(start!.argv![start!.argv!.indexOf('--setting-sources') + 1]).toBe('project');
    expect(start!.noInstructionFiles).toBe('1');
    expect(start!.argv).not.toContain('--resume');
    expect(start!.cwd).toBe(runnerOpts.workDir);
    expect(start!.claudeConfigDir).toBeNull();
    expect(start!.config!.mcpServers.krasibeats).toEqual({
      type: 'stdio',
      command: process.execPath,
      args: [KB, 'mcp'],
      env: { KB_AGENT_GROUP: done.groupId, XDG_CONFIG_HOME: h.env.xdgConfigHome },
    });
    // The token stays in its file: not in claude's argv, the MCP config or anything it logged.
    expect(await readFile(logFile, 'utf8')).not.toContain(token);
    // The per-turn MCP config is removed after the turn.
    const configFile = start!.argv![start!.argv!.indexOf('--mcp-config') + 1]!;
    await expect(stat(configFile)).rejects.toThrow();
  });

  it('a follow-up resumes the Claude session; a turn without edits has no group', async () => {
    const first = await h.run<{ conversationId: string; turnId: string }>('agent.send', {
      text: 'chat about the mix',
    });
    const firstDone = await doneOf(first.turnId);
    expect(firstDone.groupId).toBeUndefined();
    expect(firstDone.focus).toBeUndefined();
    const second = await h.run<{ conversationId: string; turnId: string }>('agent.send', {
      text: 'chat again',
      conversationId: first.conversationId,
    });
    await doneOf(second.turnId);
    const starts = (await readLog()).filter((e) => e.event === 'start');
    expect(starts).toHaveLength(2);
    expect(starts[0]!.argv).not.toContain('--resume');
    const resumeAt = starts[1]!.argv!.indexOf('--resume');
    expect(resumeAt).toBeGreaterThan(0);
    expect(starts[1]!.argv![resumeAt + 1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.core.undo.history().undo).toEqual([]);
  });

  it('what is selected in the window is said to claude under the words, and only for that turn', async () => {
    const [guitar] = h.core.song.tracks;
    const focus = { trackIds: [guitar!.id], start: 16, end: 32 };
    const first = await h.run<{ conversationId: string; turnId: string }>('agent.send', {
      text: 'Mark this',
      focus,
    });
    // Said as the song was when the message left, not as it is when claude has started.
    await h.run('track.rename', { trackId: guitar!.id, name: 'LEAD' });
    await doneOf(first.turnId);
    const { conversationId } = first;
    const second = await h.run<{ turnId: string }>('agent.send', { text: 'chat', conversationId });
    await doneOf(second.turnId);
    const prompts = (await readLog()).filter((e) => e.event === 'start').map((e) => e.argv![1]);
    expect(prompts).toEqual([
      'Mark this\n\nSelected in the window ("this" and "here" mean it): ' +
        `"GUITAR" [${guitar!.id}], bars 5-8 (beats 16-32).`,
      'chat',
    ]);
    // The window names the undo step after what was typed.
    expect(h.core.undo.history().undo.at(-1)!.label).toBe('Agent: Mark this');
  });

  it('refuses a selection that is none, in the words of every command', async () => {
    const bad = (focus: unknown, reason: RegExp) =>
      expect(h.run('agent.send', { text: 'chat', focus })).rejects.toThrow(reason);
    await bad({ clipIds: 'c1' }, /args\.focus\.clipIds must be a list/);
    await bad({ start: -4 }, /args\.focus\.start must be between 0 and/);
    await bad({ track: 'x' }, /Unknown argument 'track' in args\.focus/);
  });

  it('a model chosen while a turn starts is used from the next one, in the same conversation', async () => {
    const first = await h.run<{ conversationId: string; turnId: string }>('agent.send', {
      text: 'chat about the mix',
    });
    await h.run('agent.setModel', { model: 'opus' });
    await doneOf(first.turnId);
    const second = await h.run<{ turnId: string }>('agent.send', {
      text: 'chat again',
      conversationId: first.conversationId,
    });
    await doneOf(second.turnId);
    const starts = (await readLog()).filter((e) => e.event === 'start');
    expect(starts.map((e) => e.argv![e.argv!.indexOf('--model') + 1])).toEqual(['sonnet', 'opus']);
    expect(starts[1]!.argv).toContain('--resume');
  });

  it('reports an error result, then ends the turn with done', async () => {
    const sent = await h.run<{ turnId: string }>('agent.send', { text: 'fail please' });
    await doneOf(sent.turnId);
    const turn = events.filter((e) => e.turnId === sent.turnId);
    expect(turn.map((e) => e.kind)).toEqual(['error', 'done']);
    // The player must never read the raw `API Error: 529 {"type":"overloaded_error"}`.
    expect(turn[0]!.text).toMatch(/busy right now/);
    expect(turn[0]!.text).not.toMatch(/API Error|\{/);
  });

  it('says plainly that the usage limit is reached, and when it resets', async () => {
    // An account can be close to its weekly allowance: this is what the next message meets.
    const sent = await h.run<{ turnId: string }>('agent.send', { text: 'usage limit now' });
    await doneOf(sent.turnId);
    const turn = events.filter((e) => e.turnId === sent.turnId);
    expect(turn.map((e) => e.kind)).toEqual(['error', 'done']);
    expect(turn[0]!.text).toMatch(/usage limit/);
    expect(turn[0]!.text).toMatch(/6pm/);
    expect(turn[0]!.text).not.toMatch(/·/);
  });

  it('puts claude failures in plain words and keeps unknown ones readable', () => {
    const limit = /reached its usage limit/;
    expect(friendlyFailure("You've hit your limit · resets Dec 25, 6pm", 'rate_limit')).toMatch(
      /usage limit.*resets Dec 25, 6pm/,
    );
    expect(friendlyFailure('Claude AI usage limit reached|1798214400')).toMatch(limit);
    expect(friendlyFailure('5-hour limit reached ∙ resets 3am')).toMatch(/resets 3am/);
    expect(friendlyFailure('API Error: 429 {"type":"rate_limit_error"}')).toMatch(limit);
    expect(friendlyFailure('Not logged in · Please run /login')).toMatch(/not signed in/);
    expect(friendlyFailure('Invalid API key · Please run /login')).toMatch(/not signed in/);
    expect(friendlyFailure('x', 'authentication_failed')).toMatch(/not signed in/);
    expect(friendlyFailure('API Error: 500 {"type":"api_error","message":"Internal"}')).toMatch(
      /busy right now/,
    );
    expect(friendlyFailure('API Error: Connection error. (ECONNREFUSED)')).toMatch(
      /could not be reached/,
    );
    const odd = friendlyFailure('API Error: 400 {"type":"invalid_request_error"}');
    expect(odd).toMatch(/could not answer/);
    expect(odd).not.toMatch(/\{|API Error/);
    expect(friendlyFailure('')).toBe('The agent could not finish');
    // Words claude meant for the player stay as they are.
    expect(friendlyFailure('Prompt is too long')).toBe('Prompt is too long');
  });

  // claude 2.1.340 also sends its failure notice as an assistant message (model "<synthetic>"):
  // battery case logged-out showed "Not logged in · Please run /login" as the agent's reply.
  it('says how to sign in when claude is logged out', async () => {
    const sent = await h.run<{ turnId: string }>('agent.send', { text: 'logged out' });
    await doneOf(sent.turnId);
    const turn = events.filter((e) => e.turnId === sent.turnId);
    expect(turn.map((e) => e.kind)).toEqual(['error', 'done']);
    expect(turn[0]!.text).toMatch(/not signed in/);
    expect(turn[0]!.text).toMatch(/agent\.claudeConfigDir/);
  });

  it('a crash without a result is an error too', async () => {
    const sent = await h.run<{ turnId: string }>('agent.send', { text: 'crash now' });
    await doneOf(sent.turnId);
    const kinds = events.filter((e) => e.turnId === sent.turnId).map((e) => e.kind);
    expect(kinds).toEqual(['error', 'done']);
  });

  it('refuses a second message mid-turn; cancel kills claude and its MCP server', async () => {
    const sent = await h.run<{ conversationId: string; turnId: string }>('agent.send', {
      text: 'hang for a while',
    });
    await waitFor(() => events.find((e) => e.turnId === sent.turnId && e.kind === 'text'), {
      timeout: 15_000,
      what: 'first text',
    });
    await expect(h.run('agent.send', { text: 'another' })).rejects.toThrow(/still answering/);
    const mcpPid = (await readLog()).find((e) => e.event === 'mcp')!.pid!;
    expect(isRunning(mcpPid)).toBe(true);
    await h.run('agent.cancel', { conversationId: sent.conversationId });
    await doneOf(sent.turnId);
    expect(events.filter((e) => e.turnId === sent.turnId).map((e) => e.kind)).toEqual([
      'text',
      'done',
    ]);
    await waitFor(() => !isRunning(mcpPid), { timeout: 5000, what: 'kb mcp gone' });
    // The runner takes new messages again.
    const next = await h.run<{ turnId: string }>('agent.send', { text: 'chat' });
    await doneOf(next.turnId);
  });

  it('opening another song ends the turn: nothing of it lands there, and the reply says why', async () => {
    const first = h.core.songDir;
    const { songDir: other } = await h.run<{ songDir: string }>('song.new', { name: 'Other' });
    await h.run('song.open', { path: first });
    const reads = new Promise<void>((resolve) =>
      h.core.on('agent', (e) => {
        if (e.tool === 'song_summary') resolve();
      }),
    );
    const { turnId } = await h.run<{ turnId: string }>('agent.send', {
      text: 'Mark the verse and the chorus',
    });
    await reads;
    await h.run('song.open', { path: other });
    const done = await doneOf(turnId);
    expect(h.core.song.markers).toEqual([]);
    expect(h.core.undo.history()).toEqual({ undo: [], redo: [] });
    expect(events.find((e) => e.kind === 'error')?.text).toBe(
      'Another song was opened, so the agent stopped. What it had changed by then is in the song ' +
        'before.',
    );
    expect(done).toEqual({ conversationId: expect.any(String) as string, turnId, kind: 'done' });
    // The runner takes new messages again, now about this song.
    const next = await h.run<{ turnId: string }>('agent.send', { text: 'Mark them here' });
    await doneOf(next.turnId);
    expect(h.core.song.markers.map((m) => m.name)).toEqual(['VERSE', 'CHORUS']);
  });

  it('says plainly when claude is missing', async () => {
    runnerOpts.claudePath = join(h.env.root, 'no-such-claude');
    const sent = await h.run<{ turnId: string }>('agent.send', { text: 'hello' });
    await doneOf(sent.turnId);
    const turn = events.filter((e) => e.turnId === sent.turnId);
    expect(turn.map((e) => e.kind)).toEqual(['error', 'done']);
    expect(turn[0]!.text).toMatch(/Claude Code was not found/);
  });

  it('says plainly when agent.claudePath is not a program (a folder): no spawn or EACCES', async () => {
    // Battery case claude-is-a-folder: the reply was
    // "Could not start Claude Code: spawn <path> EACCES".
    runnerOpts.claudePath = h.env.root;
    const sent = await h.run<{ turnId: string }>('agent.send', { text: 'hello' });
    await doneOf(sent.turnId);
    const turn = events.filter((e) => e.turnId === sent.turnId);
    expect(turn.map((e) => e.kind)).toEqual(['error', 'done']);
    expect(turn[0]!.text).toMatch(/not a program/);
    expect(turn[0]!.text).toMatch(/agent\.claudePath/);
    expect(turn[0]!.text).not.toMatch(/spawn|EACCES/);
  });

  it('keeps a message that starts with "-" a prompt and labels tool calls in plain words', () => {
    expect(promptArg('-5 dB on the guitar')).toBe(' -5 dB on the guitar');
    expect(promptArg('louder\0')).toBe('louder');
    expect(describeTool('mcp__krasibeats__clip_move', { clipIds: ['a'], delta: 4 })).toEqual({
      tool: 'clip.move',
      summary: 'Move clip',
    });
    expect(describeTool('mcp__krasibeats__effect_add', { target: 'master', type: 'eq' }).tool).toBe(
      'effect.add',
    );
    expect(describeTool('mcp__other__thing', {})).toEqual({
      tool: 'mcp__other__thing',
      summary: 'mcp__other__thing',
    });
  });
});

describe('plainText (the window shows words, not Markdown: no raw ** in a reply)', () => {
  it('takes the marks off and keeps the words', () => {
    const marked =
      "I didn't move anything.\n\n**What I found**\n- Track 1 is about `42 ms` early\n" +
      '* Drums sit at bar 1\n## Next\nSee [the grid](https://example.com) for tool_name.';
    expect(plainText(marked)).toBe(
      "I didn't move anything.\n\nWhat I found\nTrack 1 is about 42 ms early\n" +
        'Drums sit at bar 1\nNext\nSee the grid for tool_name.',
    );
    expect(plainText('**bold, never closed')).toBe('bold, never closed');
    expect(plainText('```\nclip_move\n```')).toBe('clip_move');
  });

  it('leaves plain words alone: sentences, numbers, snake_case names, a times sign', () => {
    for (const plain of [
      'Added VERSE at bar 3 and CHORUS at bar 5.',
      'Use sync_check, then mcp__krasibeats__clip_move.',
      '2 * 3 = 6 and 1. one, 2. two',
      'Moved by -5 beats, not -10: a clip cannot start before the song start.',
    ]) {
      expect(plainText(plain)).toBe(plain);
    }
  });
});
