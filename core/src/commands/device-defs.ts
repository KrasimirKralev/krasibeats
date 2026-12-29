// The sound devices: what there is and what is chosen. Not song edits, and not agent tools: most
// changes stop the sound for a moment, and another output may be in another room.
import { BUFFER_SIZES } from '../audio/devices.ts';
import { defineCommand } from './registry.ts';
import type { CommandDef } from './registry.ts';
import { num, obj, opt, orNull, str } from './validate.ts';

const deviceId = opt(orNull(str({ maxLength: 500 })));

export const DEVICE_COMMANDS: CommandDef[] = [
  defineCommand({
    name: 'audio.devices',
    description: 'The sound devices of this computer, the chosen ones and the ones in use.',
    args: obj({}),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }) => core.audio.list(),
  }),
  defineCommand({
    name: 'audio.setDevices',
    description:
      'Choose the input, the output (null: automatic) or the block size, and save it. The sound ' +
      'goes to another output at once. For another input or block size the sound engine starts ' +
      'again, so the sound stops for about two seconds.',
    args: obj({
      input: deviceId,
      output: deviceId,
      bufferSize: opt(num({ values: BUFFER_SIZES })),
    }),
    undo: 'none',
    unqueued: true,
    tool: false,
    run: ({ core }, a) => core.audio.set(a),
  }),
];
