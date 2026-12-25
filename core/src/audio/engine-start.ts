// What the sound engine is started with (bin/krasibeats-engine-start): where it listens, and the
// device and block size from settings.json, matched with what is plugged in now. At login PipeWire
// comes up beside it and the sound cards a moment later, so it waits a little for both.
import { join } from 'node:path';
import { engineSocketPath } from '../engine/engine.ts';
import { corePaths } from '../locations.ts';
import { log } from '../log.ts';
import { readSettings } from '../store/settings.ts';
import {
  audioSettings,
  automaticInput,
  bufferSizeOf,
  engineArguments,
  findDevice,
  readAudioGraph,
} from './devices.ts';
import type { AudioGraph, AudioSettings } from './devices.ts';

export interface StartTimes {
  /** For PipeWire to answer at all. */
  serverMs: number;
  /** For the first sound card when none is there yet. */
  cardsMs: number;
  /** For a chosen device that is not there: it may be unplugged for good. */
  chosenMs: number;
  /** For an input when the desktop already has an output: many computers have no input. */
  settledMs: number;
  everyMs: number;
}

const TIMES: StartTimes = {
  serverMs: 10_000,
  cardsMs: 5000,
  chosenMs: 3000,
  settledMs: 1500,
  everyMs: 250,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The devices of now; rejects with the last reason when PipeWire never answered. */
async function devicesWhenReady(
  audio: AudioSettings,
  dump: () => Promise<unknown>,
  times: StartTimes,
): Promise<AudioGraph> {
  const start = Date.now();
  let graph: AudioGraph;
  for (;;) {
    try {
      graph = readAudioGraph(await dump());
      break;
    } catch (error) {
      if (Date.now() - start >= times.serverMs) throw error;
      await sleep(times.everyMs);
    }
  }
  const answered = Date.now();
  for (;;) {
    const { inputs, outputs, defaultOutputName } = graph;
    const missing =
      (audio.input && !findDevice(inputs, audio.input)) ||
      (audio.output && !findDevice(outputs, audio.output));
    const settled = audio.input !== undefined || inputs.some((device) => device.isDefault);
    if (settled && !missing) return graph;
    const wait = missing ? times.chosenMs : defaultOutputName ? times.settledMs : times.cardsMs;
    if (Date.now() - answered >= wait) return graph;
    await sleep(times.everyMs);
    // PipeWire may restart meanwhile: the last list is better than none.
    graph = await dump().then(readAudioGraph, () => graph);
  }
}

function describe(audio: AudioSettings, graph: AudioGraph | null): string {
  const automatic = automaticInput(graph)?.name ?? 'none found';
  return [
    `Input: ${audio.input ? `${audio.input.name} (chosen)` : `${automatic} (automatic)`}`,
    `output: ${audio.output ? `${audio.output.name} (chosen)` : 'as the desktop (automatic)'}`,
    `block ${bufferSizeOf(audio)}`,
  ].join(', ');
}

/**
 * The engine's options. `extra` are the caller's own, which go behind these (the last one wins).
 * `dump` lists PipeWire's objects; null when this PC has no pw-dump.
 */
export async function engineStartArguments(
  extra: string[],
  env: NodeJS.ProcessEnv,
  dump: (() => Promise<unknown>) | null,
  times: StartTimes = TIMES,
): Promise<string[]> {
  const { configDir, runtimeDir } = corePaths(env);
  const audio = audioSettings((await readSettings(configDir)).audio);
  const places = [
    '--socket',
    engineSocketPath(runtimeDir),
    '--config-dir',
    join(configDir, 'engine'),
  ];
  if (extra[extra.lastIndexOf('--driver') + 1] === 'virtual' && extra.includes('--driver')) {
    return [...places, '--block-size', String(bufferSizeOf(audio))];
  }
  if (!dump) log.warn('pw-dump is not installed, so the sound devices of this PC are not known');
  const graph = dump && (await devicesWhenReady(audio, dump, times));
  log.info(describe(audio, graph));
  return [...places, ...engineArguments(audio, graph)];
}
