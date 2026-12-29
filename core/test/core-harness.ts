// A real Core on a FakeEngine in throwaway dirs.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFloatWav } from '../src/audio/wav.ts';
import { Core } from '../src/core.ts';
import type { CoreOptions } from '../src/core.ts';
import type { EngineRequestBody } from '../src/engine/engine.ts';
import { FakeEngine } from '../src/engine/fake-engine.ts';
import { setLogSink } from '../src/log.ts';
import { makeTestEnv } from './helpers.ts';
import type { TestEnv } from './helpers.ts';

export interface Harness {
  core: Core;
  engine: FakeEngine;
  env: TestEnv;
  /** Runs a command and returns its result (throws on errors like HTTP 400 would). */
  run<T = Record<string, unknown>>(name: string, args?: unknown, group?: string): Promise<T>;
  /** Writes a mono 48 kHz float WAV of `seconds` (amp constant) into the song's audio/. */
  wav(name: string, seconds: number, amp?: number): Promise<string>;
  close(): Promise<void>;
}

/** A core on a FakeEngine; pass `env` when the options need the throwaway dirs first. */
export async function startHarness(
  opts: Partial<CoreOptions> = {},
  quiet = true,
  testEnv?: TestEnv,
): Promise<Harness> {
  if (quiet) setLogSink(() => {});
  const env = testEnv ?? (await makeTestEnv('core'));
  const engine = new FakeEngine();
  const core = await Core.start({
    configDir: env.configDir,
    songsDir: env.songsDir,
    engine,
    ...opts,
  });
  return {
    core,
    engine,
    env,
    run: async <T>(name: string, args: unknown = {}, group?: string) =>
      (await core.execute(name, args, group ? { group } : {})).result as T,
    wav: async (name: string, seconds: number, amp = 0.25) => {
      await mkdir(join(core.songDir, 'audio'), { recursive: true });
      const frames = Math.round(seconds * 48000);
      const samples = new Float32Array(frames).fill(amp);
      await writeFloatWav(join(core.songDir, 'audio', name), [samples], 48000);
      return `audio/${name}`;
    },
    close: async () => {
      await core.close();
      await engine.close();
      await env.cleanup();
      setLogSink(null);
    },
  };
}

/**
 * Holds the engine's next request of a type: `reached` when the core sends it, and the engine gets
 * it after `release`.
 */
export function holdRequest(
  engine: FakeEngine,
  type: EngineRequestBody['type'],
): { reached: Promise<void>; release: () => void } {
  const real = engine.request.bind(engine);
  let arrive = () => {};
  let release = () => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  engine.request = (async (req, timeoutMs) => {
    if (req.type === type) {
      engine.request = real;
      arrive();
      await released;
    }
    return real(req, timeoutMs);
  }) as typeof engine.request;
  return { reached, release };
}

/** What a command answered: 'ok', or the sentence it was refused with. */
export const answerOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'ok',
    (error: Error) => error.message,
  );

/** A promise and what fulfils it. */
export function gate(): { closed: Promise<void>; open: () => void } {
  let open = () => {};
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}

/** A track that records what comes in, without a count-in. */
export async function armTrack(h: Harness): Promise<void> {
  const { trackId } = await h.run<{ trackId: string }>('track.add', { kind: 'audio' });
  await h.run('track.arm', { trackId, on: true });
  await h.run('countIn.set', { bars: 0 });
}

/** Pastes one audio clip (one take of `file`) on a track; returns its id. */
export async function addAudioClip(
  h: Harness,
  trackId: string,
  start: number,
  length: number,
  file: string,
  offset = 0,
): Promise<string> {
  const { created } = await h.run<{ created: string[] }>('clip.paste', {
    trackId,
    at: start,
    clips: [
      {
        kind: 'audio',
        name: 'Clip',
        start: 0,
        length,
        gain: 0,
        fadeIn: 0,
        fadeOut: 0,
        takes: [{ id: 'x', file, offset }],
        activeTake: 0,
      },
    ],
  });
  return created[0]!;
}
