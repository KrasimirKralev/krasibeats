// Mock core commands: audio.devices, audio.setDevices. The computer has an interface ("Acme Box",
// the desktop's default) and a webcam's microphone until a test says otherwise.
import type { DevicesReply, ListedDevice } from '../../core/src/audio/device-service.ts';
import type { MockCore } from './mock-core.ts';
import type { MockHandlers, MockKit } from './mock-kit.ts';

const made = (id: string, name: string, channels = 2): ListedDevice => {
  return { id, name, short: name, channels, isDefault: false };
};
export const BOX: ListedDevice = { ...made('box', 'Acme Box'), isDefault: true };
export const MIC: ListedDevice = made('mic', 'Webcam', 1);
export const TV: ListedDevice = made('tv', 'Living Room TV');

type Sound = Omit<DevicesReply, 'inUse'> & {
  device?: string;
  deviceOk: boolean;
  /** Whether the sound goes anywhere; undefined: the engine has not said yet. */
  outputOk?: boolean;
  /** So long after the answer comes the engine's own word: the two travel different ways. */
  wordMs?: number;
  /** So long after it comes the word that the engine went, which is on the same way. */
  goneMs?: number;
};

const sounds = new WeakMap<MockCore, Sound>();
const soundOf = (core: MockCore): Sound =>
  sounds.get(core) ?? {
    inputs: [BOX, MIC],
    outputs: [BOX, TV],
    input: null,
    output: null,
    bufferSize: 256,
    roundTripMs: 18.7,
    canRestart: true,
    canMove: true,
    device: BOX.name,
    deviceOk: true,
    outputOk: true,
  };

/** What this computer has and what is chosen from now on. Before `openApp`, or while it is open. */
export function setSound(core: MockCore, patch: Partial<Sound>): void {
  sounds.set(core, { ...soundOf(core), ...patch });
}

/** The desktop's default, or the first there is. */
const automatic = (devices: ListedDevice[]) => devices.find((d) => d.isDefault) ?? devices[0];

/** The one that is chosen, or that AUTOMATIC takes. */
function taken(core: MockCore, side: 'input' | 'output'): ListedDevice | undefined {
  const sound = soundOf(core);
  const devices = sound[`${side}s`];
  const chosen = sound[side];
  return chosen === null ? automatic(devices) : devices.find((d) => d.id === chosen);
}

/** The `engine` part of `hello` and of the `engine` event. */
export function engineState(core: MockCore) {
  const { device, deviceOk, outputOk } = soundOf(core);
  const output = taken(core, 'output')?.short;
  return {
    connected: true,
    driver: 'virtual',
    deviceOk,
    sampleRate: 48000,
    ...(device ? { device } : {}),
    ...(output ? { output } : {}),
    ...(outputOk === undefined ? {} : { outputOk }),
  };
}

/** Tells the open window what `setSound` changed. */
export function tellEngine(
  core: MockCore,
  patch: { connected?: boolean; deviceOk?: boolean } = {},
): void {
  core.emit('engine', { ...engineState(core), message: '', ...patch });
}

export function deviceHandlers(kit: MockKit): MockHandlers {
  const { core } = kit;
  /** The engine's word that a change is done. */
  const tellDone = () => {
    const { wordMs } = soundOf(core);
    if (wordMs === undefined) tellEngine(core);
    else setTimeout(() => tellEngine(core), wordMs);
  };
  return {
    'audio.devices': () => {
      const { device: _device, deviceOk, outputOk, ...sound } = soundOf(core);
      const { wordMs: _wordMs, goneMs: _goneMs, ...reply } = sound;
      const input = deviceOk ? taken(core, 'input')?.name : undefined;
      const output = outputOk ? taken(core, 'output')?.name : undefined;
      return { ...reply, inUse: { ...(input ? { input } : {}), ...(output ? { output } : {}) } };
    },
    'audio.setDevices': async (a) => {
      if (soundOf(core).canMove && a.input === undefined && a.bufferSize === undefined) {
        setSound(core, a);
        const to = taken(core, 'output');
        const moved = to !== undefined && !to.missing;
        setSound(core, { outputOk: moved });
        tellDone();
        const note = `${to?.name} is not connected: the sound goes there as soon as it is`;
        return { restarted: false, moved, ...(moved ? { output: to.short } : { note }) };
      }
      const why = 'the sound stops while the audio device changes';
      if (kit.transport().playing) throw new Error(`Stop playback first: ${why}`);
      setSound(core, a);
      if (!soundOf(core).canRestart)
        return { restarted: false, note: 'Saved. Start the sound engine again to use it' };
      const { goneMs } = soundOf(core);
      const tellGone = () => tellEngine(core, { connected: false, deviceOk: false });
      if (goneMs === undefined) tellGone();
      await new Promise((r) => setTimeout(r, 300));
      if (goneMs !== undefined) setTimeout(tellGone, goneMs);
      const device = taken(core, 'input')?.name;
      setSound(core, { deviceOk: device !== undefined, ...(device ? { device } : {}) });
      tellDone();
      return { restarted: true };
    },
  };
}
