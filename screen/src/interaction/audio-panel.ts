// The words of the AUDIO panel, of the two devices in the status bar and of the menu over the
// output, and what the panel sends.
import type {
  DeviceChange,
  DevicesReply,
  ListedDevice,
} from '../../../core/src/audio/device-service.ts';
import type { ServerState } from '../api/reduce.ts';

/** The value of the first row; the core's word for it is null. */
export const AUTOMATIC = '';

const SIZES = [64, 128, 256, 512, 1024] as const;

/** What the player picked and has not sent yet; a list without a pick shows what is saved. */
export interface Picks {
  input?: string;
  output?: string;
  bufferSize?: number;
}

type Engine = ServerState['engine'];

/** A device's button in the status bar: its name and how it is. */
export interface DeviceWords {
  name: string;
  state: string;
  warn: boolean;
}

/** The button of the input. */
export function deviceWords({
  connected,
  deviceOk,
  device,
}: Pick<Engine, 'connected' | 'deviceOk' | 'device'>): DeviceWords {
  const name = device?.toUpperCase();
  // Without its engine nobody knows how the device is.
  if (!connected) return { name: name ?? 'AUDIO DEVICES', state: '', warn: false };
  if (deviceOk) return { name: name ?? 'INPUT', state: 'OK', warn: false };
  if (name) return { name, state: 'UNPLUGGED', warn: true };
  return { name: 'NO INPUT DEVICE', state: '', warn: true };
}

/** The button of the output. `going`: the one that was just clicked, until the sound is there. */
export function outputWords(
  { connected, output, outputOk }: Pick<Engine, 'connected' | 'output' | 'outputOk'>,
  going: string | null,
): DeviceWords {
  if (going !== null) return { name: going.toUpperCase(), state: '…', warn: false };
  const name = output?.toUpperCase();
  if (!connected || outputOk !== false) return { name: name ?? 'OUTPUT', state: '', warn: false };
  return { name: name ?? 'NO OUTPUT', state: name ? 'NOT CONNECTED' : '', warn: true };
}

/** A row of the menu over the output; `id` null is AUTOMATIC. */
export interface OutputRow {
  id: string | null;
  name: string;
  line: string;
  chosen: boolean;
}

/** By name, so that no row moves under the hand when another one comes or goes. */
export function outputRows({ outputs, output }: DevicesReply): OutputRow[] {
  const desktop = outputs.find((d) => d.isDefault)?.short;
  const rows = outputs.map(({ id, short, missing, twin }): OutputRow => {
    const line = missing ? 'not connected' : twin ? 'same name as another' : '';
    return { id, name: short, line, chosen: id === output };
  });
  return [
    ...rows.sort((a, b) => a.name.localeCompare(b.name)),
    {
      id: null,
      name: 'Automatic',
      line: `as your desktop${desktop ? `: ${desktop}` : ''}`,
      chosen: output === null,
    },
  ];
}

function lineOf({ channels, missing, twin }: ListedDevice): string {
  if (missing) return 'not connected';
  if (twin) return 'same name as another: unplug one';
  return `${channels} ${channels === 1 ? 'channel' : 'channels'}`;
}

/** `using`: the device in use, which names what AUTOMATIC took when that is not in the list. */
export function deviceRows(
  devices: readonly ListedDevice[],
  chosen: string | null,
  using: string | undefined,
): { key: string; name: string; line: string; on: boolean }[] {
  const desktop = devices.find((d) => d.isDefault)?.name ?? (chosen === null ? using : undefined);
  const nothing = devices.length === 0 && !desktop;
  const line = nothing ? 'no device found' : `as your desktop${desktop ? `: ${desktop}` : ''}`;
  return [
    { key: AUTOMATIC, name: 'AUTOMATIC', line, on: true },
    ...devices.map((d) => ({ key: d.id, name: d.name, line: lineOf(d), on: true })),
  ];
}

/** Each size with the time one block takes: the sound goes in and out a block at a time. */
export function blockSizes(sampleRate: number): { size: number; ms: string }[] {
  return SIZES.map((size) => ({ size, ms: `${((size / sampleRate) * 1000).toFixed(1)} ms` }));
}

/** The row that shows as chosen: the pick while its device is there, else what is saved. */
export function pickOf(devices: DevicesReply, picks: Picks, side: 'input' | 'output'): string {
  const pick = picks[side];
  const there = pick === AUTOMATIC || devices[`${side}s`].some((d) => d.id === pick);
  return pick !== undefined && there ? pick : (devices[side] ?? AUTOMATIC);
}

/** Another output alone: the sound goes there as the song plays, and the engine runs on. */
export function onlyMoves({ canMove }: DevicesReply, change: DeviceChange): boolean {
  const { input, output, bufferSize } = change;
  return canMove && output !== undefined && input === undefined && bufferSize === undefined;
}

/** What `audio.setDevices` is asked for: only what differs from what is saved. */
export function changeOf(devices: DevicesReply, picks: Picks): DeviceChange {
  const change: DeviceChange = {};
  for (const side of ['input', 'output'] as const) {
    const pick = pickOf(devices, picks, side);
    if (pick !== (devices[side] ?? AUTOMATIC)) change[side] = pick === AUTOMATIC ? null : pick;
  }
  const { bufferSize = devices.bufferSize } = picks;
  if (bufferSize !== devices.bufferSize) change.bufferSize = bufferSize;
  return change;
}
