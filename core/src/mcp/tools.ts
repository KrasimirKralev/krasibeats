// The agent's tool list: every command marked as a tool, named with underscores (MCP tool names
// allow no dots), plus `song_summary`. Shared by `kb mcp` and the agent runner's event labels.
import { COMMANDS } from '../commands/registry.ts';
import { toJsonSchema } from '../commands/validate.ts';

export const SUMMARY_TOOL = 'song_summary';
/** Claude Code names MCP tools mcp__<server>__<tool>. */
export const MCP_TOOL_PREFIX = 'mcp__krasibeats__';

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; [key: string]: unknown };
  /** The core command behind the tool; none for song_summary. */
  command?: string;
}

export const toolName = (command: string): string => command.replaceAll('.', '_');

function buildTools(): AgentTool[] {
  const tools: AgentTool[] = [
    {
      name: SUMMARY_TOOL,
      description:
        'The song as text: tempo, time signature, loop, markers, and every track with its ids, ' +
        'effects and clips (positions as 1-based bars and as beats, takes, drum notes). ' +
        'Call it first to get the ids the other tools need.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ];
  for (const def of COMMANDS.values()) {
    if (def.tool === false) continue;
    tools.push({
      name: toolName(def.name),
      description: def.description,
      inputSchema: toJsonSchema(def.args) as AgentTool['inputSchema'],
      command: def.name,
    });
  }
  return tools;
}

export const AGENT_TOOLS: readonly AgentTool[] = buildTools();

const BY_NAME = new Map(AGENT_TOOLS.map((tool) => [tool.name, tool]));

/** Looks a tool up by its MCP name, with or without the mcp__krasibeats__ prefix. */
export function findTool(name: string): AgentTool | undefined {
  return BY_NAME.get(name.startsWith(MCP_TOOL_PREFIX) ? name.slice(MCP_TOOL_PREFIX.length) : name);
}
