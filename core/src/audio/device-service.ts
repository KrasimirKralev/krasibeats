// The sound devices as the core uses them: what is there, what is chosen (settings.json), what the
// engine plays through, and starting the engine again with another choice. "Automatic" follows the
// desktop, but only while nothing is going on and never away from an interface that was just
// unplugged.
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import type { Core } from '../core.ts';
import { SerialQueue } from '../core-types.ts';
import type { HelloReply } from '../engine/protocol.ts';
import { UserError } from '../errors.ts';
import { log } from '../log.ts';
import { writeSettings } from '../store/settings.ts';
import {
  audioSettings,
  bufferSizeOf,
  findDevice,
  pwDump,
  readAudioGraph,
  roundTripMs,
  savedDevice,
  shortDeviceName,
} from './devices.ts';
import type {
  AudioDevice,
  AudioGraph,
  AudioSettings,
  FoundDevice,
  SavedDevice,
} from './devices.ts';

/** What the core needs from this PC; tests hand in a made-up one. */
export interface AudioHost {
  /** PipeWire's object list. Rejects with a sentence for the user when there is none. */
  dump(): Promise<unknown>;
  /** Starts the engine again. Absent where the core cannot: a checkout, a scratch core, tests. */
  restartEngine?(): Promise<void>;
  /** Calls back when a sound card came or went; returns how to stop. */
  watchCards?(changed: () => void): () => void;
}

export interface AudioTimes {
  /** After an engine start: when to compare its input with the desktop's default. */
  settleMs: number[];
  /** After a sound card came or went, which takes the session manager a moment to set up. */
  cardMs: number[];
  /** How long the engine may take to come back. */
  restartMs: number;
}

const TIMES: AudioTimes = { settleMs: [4000, 12_000], cardMs: [2500, 7000], restartMs: 20_000 };

export interface ListedDevice extends AudioDevice {
  /** Chosen, but not plugged in. */
  missing?: true;
  /** Another device has the same name: the engine cannot tell their ports apart. */
  twin?: true;
}

export interface DevicesReply {
  inputs: ListedDevice[];
  outputs: ListedDevice[];
  /** The chosen ids; null is automatic. */
  input: string | null;
  output: string | null;
  bufferSize: number;
  /** Names, as in the lists. */
  inUse: { input?: string; output?: string };
  roundTripMs?: number;
  canRestart: boolean;
  /** Why the lists are empty, or what the choice still waits for. */
  note?: string;
}

export interface DeviceChange {
  input?: string | null;
  output?: string | null;
  bufferSize?: number;
}

const DOCTOR = '"krasibeats doctor" says why';
const TWIN_NOTE =
  'Another device has the same name, and the sound engine cannot tell the two apart: it may use ' +
  'one channel of each. Unplug the one you do not need';

/** Whose port IN 1 is: the client part of its JACK name. The test driver has no such names. */
function clientOf(hello: HelloReply): string | undefined {
  const port = hello.inputs.find((input) => input.connected)?.name;
  if (port === undefined || hello.driver !== 'jack') return port && 'Virtual input';
  const colon = port.indexOf(':');
  return colon > 0 ? port.slice(0, colon) : port;
}

export class AudioDevices {
  private readonly core: Core;
  private readonly host: AudioHost | undefined;
  private readonly times: AudioTimes;
  private readonly changes = new SerialQueue();
  /** The looks at the default input that are still to come, by kind and delay. */
  private readonly looks = new Map<string, NodeJS.Timeout>();
  private readonly unwatch: (() => void) | undefined;
  /** The input the engine records from: its JACK name and the name to show. */
  private used: { client: string; name: string } | null = null;
  /** The input in use was unplugged; the engine takes it again by itself. */
  private waiting = false;
  /** Inputs that were there at the last look, by id. */
  private seen: Set<string> | null = null;
  /** Automatic already tried this one since the last change of cards. */
  private tried: string | null = null;
  /** The engine is about to be started again, or is not back yet: nothing may begin on it. */
  restarting = false;
  private closed = false;

  constructor(core: Core, host: AudioHost | undefined, times: Partial<AudioTimes> = {}) {
    this.core = core;
    this.host = host;
    this.times = { ...TIMES, ...times };
    this.unwatch = this.canRestart
      ? host?.watchCards?.(() => {
          this.tried = null;
          this.lookLater(this.times.cardMs, false);
        })
      : undefined;
  }

  close(): void {
    this.closed = true;
    this.unwatch?.();
    for (const timer of this.looks.values()) clearTimeout(timer);
    this.looks.clear();
  }

  get canRestart(): boolean {
    return this.host?.restartEngine !== undefined;
  }

  private get chosen(): AudioSettings {
    return audioSettings(this.core.settings.audio);
  }

  /** For the status bar: the input in use, or the one that is missing. */
  get device(): string | undefined {
    const name = this.used?.name ?? this.chosen.input?.name;
    return name ? shortDeviceName(name) : undefined;
  }

  // ---- the engine's side ---------------------------------------------------------------------

  /** The engine started (again) and said which ports it has. */
  engineStarted(hello: HelloReply): void {
    this.waiting = false;
    this.used = null;
    this.setUsed(hello, null);
    if (hello.driver !== 'jack') return;
    void this.lookUpName(hello);
    this.lookLater(this.times.settleMs, true);
  }

  /** The engine's input was unplugged or is back. Its first hello is out of date by then. */
  async deviceChanged(ok: boolean): Promise<void> {
    this.waiting = !ok;
    if (!ok) return;
    const hello = await this.core.engine.request<HelloReply>({ type: 'hello' }).catch(() => null);
    if (hello && hello.driver === 'jack') await this.lookUpName(hello);
  }

  private setUsed(hello: HelloReply, graph: AudioGraph | null): void {
    const client = clientOf(hello);
    if (!client) return;
    const known = graph?.inputs.find((d) => d.clients.includes(client))?.name;
    if (!known && this.used?.client === client) return;
    this.used = { client, name: known ?? client };
  }

  /** The port name carries the profile ("… Pro"); the list knows the device's own name. */
  private async lookUpName(hello: HelloReply): Promise<void> {
    if (!clientOf(hello)) return;
    const before = this.device;
    const graph = await this.look().catch(() => null);
    if (this.closed) return;
    this.setUsed(hello, graph);
    if (this.device !== before) this.core.engineChanged('Audio device in use');
  }

  private async look(): Promise<AudioGraph> {
    if (!this.host) throw new UserError('The sound devices of this computer are not known here');
    return readAudioGraph(await this.host.dump());
  }

  // ---- commands ------------------------------------------------------------------------------

  async list(): Promise<DevicesReply> {
    const { core, chosen } = this;
    let dump: unknown = null;
    let note: string | undefined;
    try {
      if (!this.host) throw new UserError('The sound devices of this computer are not known here');
      dump = await this.host.dump();
    } catch (error) {
      note = (error as Error).message;
    }
    const graph = readAudioGraph(dump);
    if (!note && graph.inputs.length + graph.outputs.length === 0)
      note = `PipeWire has no sound device to offer: ${DOCTOR}`;
    const hello = core.engine.connected ? core.engine.info : null;
    if (hello) this.setUsed(hello, graph);
    const trip = hello && roundTripMs(dump, hello.blockSize, hello.sampleRate);
    const output = chosen.output
      ? findDevice(graph.outputs, chosen.output)?.name
      : graph.defaultOutputName;
    return {
      inputs: this.listed(graph.inputs, chosen.input),
      outputs: this.listed(graph.outputs, chosen.output),
      input: this.chosenId(graph.inputs, chosen.input),
      output: this.chosenId(graph.outputs, chosen.output),
      bufferSize: bufferSizeOf(chosen),
      inUse: {
        ...(hello && core.deviceOk && this.used ? { input: this.used.name } : {}),
        ...(hello?.driver === 'jack' && output ? { output } : {}),
      },
      ...(trip ? { roundTripMs: Math.round(trip * 10) / 10 } : {}),
      canRestart: this.canRestart,
      ...(note ? { note } : {}),
    };
  }

  private chosenId(devices: FoundDevice[], saved: SavedDevice | undefined): string | null {
    return saved ? (findDevice(devices, saved)?.id ?? saved.id) : null;
  }

  private listed(devices: FoundDevice[], saved: SavedDevice | undefined): ListedDevice[] {
    const list = devices.map(({ id, name, channels, isDefault, twin }): ListedDevice => {
      return { id, name, channels, isDefault, ...(twin ? { twin } : {}) };
    });
    if (saved && !findDevice(devices, saved)) {
      const { id, name } = saved;
      list.push({ id, name, channels: 0, isDefault: false, missing: true });
    }
    return list;
  }

  /** Saves the choice and starts the engine again with it. */
  set(change: DeviceChange): Promise<{ restarted: boolean; note?: string }> {
    return this.changes.run(async () => {
      this.refuseWhileBusy();
      const next: AudioSettings = { ...this.chosen };
      let twin = false;
      if (change.bufferSize !== undefined) next.bufferSize = change.bufferSize;
      if (change.input !== undefined || change.output !== undefined) {
        const names = [change.input, change.output].some((id) => typeof id === 'string');
        const graph = names ? await this.look() : null;
        twin = this.choose(next, 'input', change.input, graph?.inputs);
        twin = this.choose(next, 'output', change.output, graph?.outputs) || twin;
      }
      // Looking took a moment: a take may have started meanwhile.
      this.refuseWhileBusy();
      const reply = await this.whileRestarting(async () => {
        await this.save(next);
        this.tried = null;
        return this.restart();
      });
      return !reply.note && twin ? { ...reply, note: TWIN_NOTE } : reply;
    });
  }

  /** Call it right after a look at `Core.activity`: a take that begins in between would be cut. */
  private async whileRestarting<T>(work: () => Promise<T>): Promise<T> {
    this.restarting = this.canRestart;
    try {
      return await work();
    } finally {
      this.restarting = false;
    }
  }

  /** Puts the choice into `next`; true when another device has the same name. */
  private choose(
    next: AudioSettings,
    side: 'input' | 'output',
    id: string | null | undefined,
    devices: FoundDevice[] = [],
  ): boolean {
    if (id === undefined) return false;
    if (id === null) {
      delete next[side];
      return false;
    }
    const found = devices.find((d) => d.id === id);
    if (found) next[side] = savedDevice(found);
    else if (next[side]?.id !== id) {
      throw new UserError('That device is not connected any more: choose another one');
    }
    return found?.twin === true;
  }

  private refuseWhileBusy(): void {
    const { activity } = this.core;
    const why = 'the sound stops while the audio device changes';
    if (activity === 'recording') throw new UserError(`Stop recording first: ${why}`);
    if (activity === 'playing') throw new UserError(`Stop playback first: ${why}`);
    if (activity === 'exporting') throw new UserError(`Wait for the export to finish: ${why}`);
  }

  private save(next: AudioSettings): Promise<void> {
    const { core } = this;
    return core.settingsWrites.run(async () => {
      const before = core.settings.audio;
      core.settings.audio = next;
      try {
        await writeSettings(core.configDir, core.settings);
      } catch (error) {
        if (before) core.settings.audio = before;
        else delete core.settings.audio;
        log.error('Could not save the audio settings', error);
        throw new UserError('Could not save the audio settings. Free disk space and try again');
      }
    });
  }

  private async restart(): Promise<{ restarted: boolean; note?: string }> {
    const { core, host } = this;
    if (!host?.restartEngine) {
      return { restarted: false, note: 'Saved. Start the sound engine again to use it' };
    }
    let stopWaiting = () => {};
    const back = new Promise<HelloReply | null>((resolve) => {
      const heard = (hello: HelloReply) => resolve(hello);
      const timer = setTimeout(() => resolve(null), this.times.restartMs);
      core.engine.once('connected', heard);
      stopWaiting = () => {
        clearTimeout(timer);
        core.engine.off('connected', heard);
      };
    });
    try {
      await host.restartEngine();
      const hello = await back;
      if (!hello) {
        const note = `Saved, but the sound engine did not come back: ${DOCTOR}`;
        return { restarted: false, note };
      }
      const note = this.noteAfter(hello);
      return { restarted: true, ...(note ? { note } : {}) };
    } catch (error) {
      log.error('Could not start the sound engine again', error);
      const note = `Saved, but the sound engine could not be started again: ${DOCTOR}`;
      return { restarted: false, note };
    } finally {
      stopWaiting();
    }
  }

  private noteAfter(hello: HelloReply): string | undefined {
    const { input } = this.chosen;
    const size = bufferSizeOf(this.chosen);
    if (!hello.deviceOk) {
      return input
        ? `Saved. ${input.name} is not connected: it is used as soon as you plug it in`
        : 'Saved. No input device was found: plug one in';
    }
    if (hello.blockSize !== size) {
      return `The sound engine runs with a block of ${hello.blockSize}, not ${size}`;
    }
    return undefined;
  }

  // ---- automatic -----------------------------------------------------------------------------

  /** One card makes many events: a look that is asked for again only starts its wait anew. */
  private lookLater(delays: number[], started: boolean): void {
    if (!this.canRestart || this.closed) return;
    for (const delay of delays) {
      const look = `${started} ${delay}`;
      clearTimeout(this.looks.get(look));
      const timer = setTimeout(() => {
        this.looks.delete(look);
        this.changes
          .run(() => this.followDesktop(started))
          .catch((error) => log.warn('Could not look at the sound devices', error));
      }, delay);
      timer.unref();
      this.looks.set(look, timer);
    }
  }

  /**
   * With no input chosen: starts the engine again when the desktop's default input is another one
   * than it uses. When the interface in use is unplugged the default moves too, but the engine is
   * to wait for that interface, so then only a device that just came counts.
   */
  private async followDesktop(started: boolean): Promise<void> {
    const { core } = this;
    if (this.closed || this.chosen.input || !core.engine.connected) return;
    // Asked again until nothing is going on: not every end is an event (an export, a refused take).
    const afterwards = () => this.lookLater(this.times.cardMs.slice(0, 1), started);
    if (core.activity) return afterwards();
    const graph = await this.look();
    if (this.closed) return;
    // Before `seen`: the later look is to find the same news as this one.
    if (core.activity) return afterwards();
    const { seen } = this;
    this.seen = new Set(graph.inputs.map((d) => d.id));
    const inUse = core.deviceOk ? this.used : null;
    const best = graph.inputs[0];
    if (!best || (inUse && !best.isDefault)) return;
    if (inUse && best.clients.includes(inUse.client)) return;
    const cameNow = seen !== null && !seen.has(best.id);
    if (!cameNow && (this.waiting || (inUse && !started))) return;
    if (this.tried === best.id) return;
    this.tried = best.id;
    log.info(`The default input is now ${best.name}: starting the sound engine again with it`);
    await this.whileRestarting(() => this.restart());
  }
}

function systemctl(...args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('systemctl', ['--user', ...args], { timeout: 30_000 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve();
    });
  });
}

async function restartUnit(unit: string): Promise<void> {
  // An engine that failed too often is not started again until its counter is cleared.
  await systemctl('reset-failed', unit).catch(() => {});
  await systemctl('restart', unit);
}

/**
 * The real PC. The core may start the engine again only when its own unit says which unit that is
 * (KB_ENGINE_UNIT, share/units): a core run by hand must not touch an installed engine.
 */
export function systemAudioHost(
  env: NodeJS.ProcessEnv = process.env,
  nodes = '/dev/snd',
): AudioHost {
  const unit = env.KB_ENGINE_UNIT;
  return {
    dump: () => pwDump(env),
    ...(unit ? { restartEngine: () => restartUnit(unit) } : {}),
    watchCards: (changed) => {
      try {
        // Each card has one control node, the last to come. The others also move with every note
        // that a program plays, on some kernels.
        const watcher = watch(nodes, (_event, node) => {
          if (node === null || node.startsWith('controlC')) changed();
        });
        watcher.on('error', () => watcher.close());
        return () => watcher.close();
      } catch {
        // No sound card at all yet: a restart of the engine finds one.
        return () => {};
      }
    },
  };
}
