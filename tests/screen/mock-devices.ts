// Mock core commands: audio.devices, audio.setDevices. The computer has an interface ("Acme Box",
// the desktop's default) and a webcam's microphone until a test says otherwise.
import type { DevicesReply, ListedDevice } from '../../core/src/audio/device-service.ts';
import type { MockCore } from './mock-core.ts';
import type { MockHandlers, MockKit } from './mock-kit.ts';

export const BOX: ListedDevice = { id: 'box', name: 'Acme Box', channels: 2, isDefault: true };
export const MIC: ListedDevice = { id: 'mic', name: 'Webcam', channels: 1, isDefault: false };
export const TV: ListedDevice = { id: 'tv', name: 'Living Room TV', channels: 2, isDefault: false };

type Sound = Omit<DevicesReply, 'inUse'> & { device?: string; deviceOk: boolean };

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
    device: BOX.name,
    deviceOk: true,
  };

/** What this computer has and what is chosen from now on. Before `openApp`, or while it is open. */
export function setSound(core: MockCore, patch: Partial<Sound>): void {
  sounds.set(core, { ...soundOf(core), ...patch });
}

/** The `engine` part of `hello` and of the `engine` event. */
export function engineState(core: MockCore) {
  const { device, deviceOk } = soundOf(core);
  return {
    connected: true,
    driver: 'virtual',
    deviceOk,
    sampleRate: 48000,
    ...(device ? { device } : {}),
  };
}

/** Tells the open window what `setSound` changed. */
export function tellEngine(core: MockCore, patch: { connected?: boolean } = {}): void {
  core.emit('engine', { ...engineState(core), message: '', ...patch });
}

/** The desktop's default, or the first there is. */
const automatic = (devices: ListedDevice[]) => devices.find((d) => d.isDefault) ?? devices[0];

export function deviceHandlers(kit: MockKit): MockHandlers {
  const { core } = kit;
  const nameOf = (side: 'input' | 'output'): string | undefined => {
    const sound = soundOf(core);
    const devices = sound[`${side}s`];
    const chosen = sound[side];
    const device = chosen === null ? automatic(devices) : devices.find((d) => d.id === chosen);
    return device?.name;
  };
  return {
    'audio.devices': () => {
      const { device: _device, deviceOk, ...reply } = soundOf(core);
      const [input, output] = [deviceOk ? nameOf('input') : undefined, nameOf('output')];
      return { ...reply, inUse: { ...(input ? { input } : {}), ...(output ? { output } : {}) } };
    },
    'audio.setDevices': async (a) => {
      const why = 'the sound stops while the audio device changes';
      if (kit.transport().playing) throw new Error(`Stop playback first: ${why}`);
      setSound(core, a);
      if (!soundOf(core).canRestart)
        return { restarted: false, note: 'Saved. Start the sound engine again to use it' };
      core.emit('engine', { ...engineState(core), connected: false, deviceOk: false });
      await new Promise((r) => setTimeout(r, 300));
      const device = nameOf('input');
      setSound(core, { deviceOk: device !== undefined, ...(device ? { device } : {}) });
      tellEngine(core);
      return { restarted: true };
    },
  };
}
