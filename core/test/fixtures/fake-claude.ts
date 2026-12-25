#!/usr/bin/env node
// Stand-in for `claude -p <text> --output-format stream-json ...` in tests. It checks the flags the
// agent runner must pass, starts the MCP server from --mcp-config the way Claude Code does, makes
// real tool calls through it, and prints realistic stream-json lines.
// The prompt picks the behaviour: "hang", "fail", "crash", "chat", else two markers are added.
// Writes what it saw to $KB_FAKE_CLAUDE_LOG (one JSON object per line).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { JsonRpcClient } from '../json-rpc.ts';
import type { ToolCallResult } from '../json-rpc.ts';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const record = (entry: Record<string, unknown>) => {
  const file = process.env.KB_FAKE_CLAUDE_LOG;
  if (file) appendFileSync(file, `${JSON.stringify(entry)}\n`);
};
const fatal = (message: string, code = 2): never => {
  process.stderr.write(`fake-claude: ${message}\n`);
  process.exit(code);
};

const configFile = flag('--mcp-config');
let config: { mcpServers?: Record<string, { command: string; args?: string[]; env?: object }> } =
  {};
try {
  config = JSON.parse(readFileSync(configFile ?? '', 'utf8')) as typeof config;
} catch {
  fatal(`cannot read --mcp-config ${configFile}`);
}
record({
  event: 'start',
  argv,
  cwd: process.cwd(),
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null,
  noInstructionFiles: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null,
  config,
});

if (argv[0] !== '-p' || argv[1] === undefined || argv[1].startsWith('-'))
  fatal('-p <prompt> first');
const prompt = argv[1]!;
if (flag('--output-format') !== 'stream-json') fatal('needs --output-format stream-json');
for (const needed of ['--verbose', '--strict-mcp-config', '--append-system-prompt', '--model']) {
  if (!argv.includes(needed)) fatal(`needs ${needed}`);
}
if (flag('--tools') !== '') fatal('needs --tools ""');
if (flag('--allowedTools') !== 'mcp__krasibeats') fatal('needs --allowedTools mcp__krasibeats');
const server = config.mcpServers?.krasibeats;
if (!server) fatal('no krasibeats server in the MCP config');

const sessionId = flag('--resume') ?? randomUUID();
const model = flag('--model')!;
let messageNumber = 0;
const out = (msg: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const assistant = (content: Record<string, unknown>[]) =>
  out({
    type: 'assistant',
    message: {
      id: `msg_fake_${++messageNumber}`,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    },
    parent_tool_use_id: null,
    session_id: sessionId,
  });
const result = (text: string, isError = false) =>
  out({
    type: 'result',
    subtype: 'success',
    is_error: isError,
    duration_ms: 1200,
    duration_api_ms: 1000,
    num_turns: 3,
    result: text,
    session_id: sessionId,
    total_cost_usd: 0,
  });
// claude 2.1.340 dresses its own failures (no login, usage limit, API errors) as an assistant
// message from model "<synthetic>" marked is_api_error_message, then an error result.
const apiError = (text: string, error: string) => {
  out({
    type: 'assistant',
    message: {
      id: randomUUID(),
      type: 'message',
      role: 'assistant',
      model: '<synthetic>',
      content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence',
      usage: { input_tokens: 0, output_tokens: 0 },
    },
    parent_tool_use_id: null,
    session_id: sessionId,
    error,
    is_api_error_message: true,
  });
  result(text, true);
};

out({
  type: 'system',
  subtype: 'init',
  cwd: process.cwd(),
  session_id: sessionId,
  tools: ['mcp__krasibeats__song_summary', 'mcp__krasibeats__marker_add'],
  mcp_servers: [{ name: 'krasibeats', status: 'connected' }],
  model,
  permissionMode: 'default',
  apiKeySource: 'none',
});

async function startMcp(): Promise<JsonRpcClient> {
  const child = spawn(server!.command, server!.args ?? [], {
    env: { ...process.env, ...(server!.env as Record<string, string>) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  record({ event: 'mcp', pid: child.pid });
  const mcp = new JsonRpcClient(child);
  await mcp.handshake('fake-claude');
  const { tools } = await mcp.request<{ tools: { name: string }[] }>('tools/list');
  for (const name of ['song_summary', 'marker_add']) {
    if (!tools.some((t) => t.name === name)) fatal(`MCP server lacks ${name}`, 4);
  }
  return mcp;
}

let toolNumber = 0;
async function useTool(mcp: JsonRpcClient, name: string, input: Record<string, unknown>) {
  const id = `toolu_fake_${++toolNumber}`;
  assistant([{ type: 'tool_use', id, name: `mcp__krasibeats__${name}`, input }]);
  const res = await mcp.request<ToolCallResult>('tools/call', { name, arguments: input });
  out({
    type: 'user',
    message: {
      role: 'user',
      content: [
        { tool_use_id: id, type: 'tool_result', content: res.content, is_error: !!res.isError },
      ],
    },
    parent_tool_use_id: null,
    session_id: sessionId,
  });
  if (res.isError) fatal(`tool ${name} failed: ${res.content[0]?.text}`, 5);
  return res;
}

async function main(): Promise<void> {
  if (prompt.includes('crash')) fatal('crashed on purpose', 3);
  if (prompt.includes('logged out')) {
    // What claude 2.1.340 prints for a profile with no login (battery case logged-out).
    apiError('Not logged in · Please run /login', 'authentication_failed');
    process.exit(1);
  }
  if (prompt.includes('limit')) {
    apiError("You've hit your limit · resets 6pm", 'rate_limit');
    process.exit(1);
  }
  if (prompt.includes('fail')) {
    apiError('API Error: 529 {"type":"overloaded_error"}', 'unknown');
    process.exit(1);
  }
  if (prompt.includes('chat')) {
    assistant([{ type: 'text', text: 'Nothing to change; the song looks good.' }]);
    result('Nothing to change; the song looks good.');
    return;
  }
  const mcp = await startMcp();
  if (prompt.includes('hang')) {
    assistant([{ type: 'text', text: 'Working on it.' }]);
    setInterval(() => {}, 1000);
    return;
  }
  assistant([{ type: 'text', text: 'Let me look at the song.' }]);
  await useTool(mcp, 'song_summary', {});
  await useTool(mcp, 'marker_add', { beat: 8, name: 'VERSE' });
  await useTool(mcp, 'marker_add', { beat: 16, name: 'CHORUS' });
  const reply = 'Added VERSE at bar 3 and CHORUS at bar 5.';
  assistant([{ type: 'text', text: reply }]);
  result(reply);
  mcp.child.stdin.end();
}

main().catch((error: unknown) => fatal(String(error), 6));
