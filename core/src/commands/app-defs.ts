// Commands about the program itself: its version, what it can count on, the agent's model.
import { AGENT_MODELS } from '../core-types.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { obj, oneOf } from './validate.ts';

export const APP_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'app.info',
    description: 'The version, the songs folder, and whether ffmpeg and the agent can be used now.',
    args: obj({}),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }) => core.appInfo(),
  }),
  defineCommand({
    name: 'agent.setModel',
    description: 'Choose the model of the agent, from its next message on.',
    args: obj({ model: oneOf(AGENT_MODELS) }),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: async ({ core }, a) => {
      await core.setAgentModel(a.model);
      return {};
    },
  }),
];
