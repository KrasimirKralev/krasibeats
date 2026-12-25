// `kb mcp`: the MCP server on stdio, for the studio agent and for any other agent program. Each tool
// call is one core command over the HTTP API, so agent edits are ordinary commands (shown live) and,
// through X-KB-Group, one undo step per turn of the studio agent. Stdout carries the protocol only;
// logs go to stderr.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { songSummary } from '../agent/summary.ts';
import { callCore, connectCore, CoreUnavailable } from '../client/core-client.ts';
import type { Song } from '../model/types.ts';
import { AGENT_TOOLS, findTool } from './tools.ts';

export const MCP_INSTRUCTIONS =
  'Tools for the KrasiBeats studio. Positions are beats: quarter notes from the song start. ' +
  'Humans count bars from 1, so bar n starts at beat (n - 1) * beats per bar. ' +
  'Call song_summary first to get ids, bars and beats.';

/**
 * The group of an agent the studio did not start. It names no open turn, so each call stays its own
 * undo step, but the core knows that an agent is calling: it may not stop the player's take.
 */
const OUTSIDE_AGENT = 'outside-agent';

export interface McpServerOptions {
  /** `$XDG_CONFIG_HOME/krasibeats`: where core.json and the token are. */
  configDir: string;
  /** The studio agent's turn (env KB_AGENT_GROUP); left out by every other agent. */
  group?: string;
  version: string;
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError: true } : {}),
});

function resultText(result: unknown): string {
  const isEmpty =
    result === undefined ||
    result === null ||
    (typeof result === 'object' && Object.keys(result).length === 0);
  return isEmpty ? 'Done.' : JSON.stringify(result);
}

async function callTool(name: string, args: unknown, opts: McpServerOptions): Promise<ToolResult> {
  const tool = findTool(name);
  if (!tool) return text(`Unknown tool ${name}`, true);
  try {
    const conn = await connectCore(opts.configDir);
    if (!tool.command) {
      const out = await callCore(conn, 'song.get', {});
      if (!out.ok) return text(out.error, true);
      return text(songSummary((out.result as { song: Song }).song));
    }
    const out = await callCore(conn, tool.command, args ?? {}, opts.group ?? OUTSIDE_AGENT);
    return out.ok ? text(resultText(out.result)) : text(out.error, true);
  } catch (error) {
    if (error instanceof CoreUnavailable) return text(error.message, true);
    process.stderr.write(`kb mcp: ${name} failed: ${String(error)}\n`);
    return text('The tool failed inside kb mcp (see its log)', true);
  }
}

export async function runMcpServer(opts: McpServerOptions): Promise<void> {
  const server = new Server(
    { name: 'krasibeats', version: opts.version },
    { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
  );
  const tools = AGENT_TOOLS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, (request) =>
    callTool(request.params.name, request.params.arguments, opts),
  );
  // The agent going away closes our stdin: exit instead of lingering as an orphan.
  const quit = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.stdin.once('end', quit);
  process.stdin.once('close', quit);
  await server.connect(new StdioServerTransport());
}
