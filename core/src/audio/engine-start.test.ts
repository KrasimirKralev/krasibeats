// What bin/krasibeats-engine-start starts the engine with, also while the desktop is still coming
// up: PipeWire answers first, its session manager sets the sound cards up a moment later.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DumpBuilder } from '../../test/pw-dump-builder.ts';
import { makeTestEnv } from '../../test/helpers.ts';
import type { TestEnv } from '../../test/helpers.ts';
import { UserError } from '../errors.ts';
import { setLogSink } from '../log.ts';
import { NO_INPUT_MATCH } from './devices.ts';
import type { AudioSettings } from './devices.ts';
import { engineStartArguments } from './engine-start.ts';

const TIMES = { serverMs: 400, cardsMs: 400, chosenMs: 200, settledMs: 40, everyMs: 5 };

let t: TestEnv;
const lines: string[] = [];
beforeAll(async () => {
  t = await makeTestEnv('engine-start');
  setLogSink((_level, line) => lines.push(line));
});
afterAll(async () => {
  setLogSink(null);
  await t.cleanup();
});

const BOX = 'alsa_input.usb-Acme_Box-00.analog-stereo';
const LAPTOP = 'alsa_input.pci-0000_00_1f.3.analog-stereo';
const SPEAKERS = 'alsa_output.pci-0000_00_1f.3.analog-stereo';

/** A laptop with its microphone and speakers, and perhaps a USB interface. */
function desktop({ box = true, mic = true, defaults = {} as { source?: string; sink?: string } }) {
  const b = new DumpBuilder();
  const laptop = { description: 'Built-in Audio Analog Stereo', channels: ['FL', 'FR'] };
  b.node({ ...laptop, mediaClass: 'Audio/Sink', name: SPEAKERS });
  if (mic) b.node({ ...laptop, mediaClass: 'Audio/Source', name: LAPTOP });
  if (box) {
    b.node({
      mediaClass: 'Audio/Source',
      name: BOX,
      description: 'Acme Box Analog Stereo',
      channels: ['FL', 'FR'],
    });
  }
  return b.defaults(defaults).build();
}

const acme = { id: BOX, name: 'Acme Box', match: 'Acme Box Analog Stereo:' };

/** Answers one after the other; the last one stays. An error is a PipeWire that is not up yet. */
function answers(...list: unknown[]) {
  let asked = 0;
  const dump = () => {
    const next = list[Math.min(asked, list.length - 1)];
    asked += 1;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return Object.assign(dump, { asked: () => asked });
}

async function start(
  audio: AudioSettings | undefined,
  dump: (() => Promise<unknown>) | null,
  extra: string[] = [],
) {
  await mkdir(t.configDir, { recursive: true });
  await writeFile(join(t.configDir, 'settings.json'), JSON.stringify({ audio }));
  const args = await engineStartArguments(extra, t.env, dump, TIMES);
  const value = (name: string) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };
  return { args, value, input: value('--input-match'), output: value('--output-match') };
}

const down = new UserError('PipeWire does not answer: start it');

describe('what the engine is started with', () => {
  it('its socket and settings folder are the ones the core uses', async () => {
    const { value } = await start(undefined, answers(desktop({ defaults: { source: LAPTOP } })));
    expect(value('--socket')).toBe(join(t.runtimeDir, 'krasibeats', 'engine.sock'));
    expect(value('--config-dir')).toBe(join(t.configDir, 'engine'));
    expect(value('--block-size')).toBe('256');
  });

  it('automatic is the input the desktop uses, and the output follows the desktop', async () => {
    const { input, output } = await start(
      undefined,
      answers(desktop({ defaults: { source: BOX, sink: SPEAKERS } })),
    );
    expect(input).toMatch(/^Acme Box Analog Stereo/);
    expect(output).toBeUndefined();
  });

  it('a chosen device and block size win over the desktop', async () => {
    const output = { id: SPEAKERS, name: 'Built-in Audio', match: 'Built-in Audio Analog Stereo:' };
    const list = desktop({ defaults: { source: LAPTOP, sink: SPEAKERS } });
    const found = await start({ input: acme, output, bufferSize: 128 }, answers(list));
    expect(found.input).toMatch(/^Acme Box Analog Stereo/);
    expect(found.output).toMatch(/^Built-in Audio Analog Stereo/);
    expect(found.value('--block-size')).toBe('128');
  });

  it('says in the log what it chose', async () => {
    lines.length = 0;
    await start(undefined, answers(desktop({ defaults: { source: BOX } })));
    expect(lines.join('\n')).toMatch(/Input: Acme Box.*automatic.*block 256/);
  });
});

describe('settings.json edited by hand', () => {
  it.each([
    ['null', null],
    ['a word', 'my microphone'],
    ['a device by its bare name', { input: 'Acme Box', output: 7, bufferSize: '128' }],
    ['a device without its text', { input: { id: BOX, name: 'Acme Box' }, bufferSize: 100 }],
  ])('with %s for the sound still starts, as automatic', async (_what, audio) => {
    const list = desktop({ defaults: { source: LAPTOP, sink: SPEAKERS } });
    const { input, output, value } = await start(audio as AudioSettings, answers(list));
    expect(input).toMatch(/^Built-in Audio Analog Stereo/);
    expect(output).toBeUndefined();
    expect(value('--block-size')).toBe('256');
  });
});

describe('at login', () => {
  it('waits for PipeWire to answer', async () => {
    const dump = answers(down, down, desktop({ defaults: { source: LAPTOP } }));
    const { input } = await start(undefined, dump);
    expect(input).toMatch(/^Built-in Audio Analog Stereo/);
    expect(dump.asked()).toBe(3);
  });

  it('waits for the sound cards to be set up', async () => {
    const nothing = new DumpBuilder().build();
    const noDefault = desktop({ box: false });
    const ready = desktop({ defaults: { source: BOX, sink: SPEAKERS } });
    const { input } = await start(undefined, answers(nothing, nothing, noDefault, ready));
    expect(input).toMatch(/^Acme Box Analog Stereo/);
  });

  it('waits for the chosen interface, which may come after the built-in one', async () => {
    const early = desktop({ box: false, defaults: { source: LAPTOP, sink: SPEAKERS } });
    const late = desktop({ defaults: { source: LAPTOP, sink: SPEAKERS } });
    const dump = answers(early, early, late);
    const { input } = await start({ input: acme }, dump);
    expect(input).toMatch(/^Acme Box Analog Stereo/);
    expect(dump.asked()).toBe(3);
  });

  it('starts without a chosen interface that stays away, ready to take it when it comes', async () => {
    const without = desktop({ box: false, defaults: { source: LAPTOP, sink: SPEAKERS } });
    const { input } = await start({ input: acme }, answers(without));
    expect(input).toBe(acme.match);
  });

  it('does not wait long on a computer that has no input at all', async () => {
    const none = desktop({ box: false, mic: false, defaults: { sink: SPEAKERS } });
    const t0 = performance.now();
    const { input } = await start(undefined, answers(none));
    expect(input).toBe(NO_INPUT_MATCH);
    expect(performance.now() - t0).toBeLessThan(TIMES.cardsMs);
  });

  it('gives up with a sentence when PipeWire never answers', async () => {
    await expect(start(undefined, answers(down))).rejects.toThrow(/PipeWire does not answer/);
  });

  it('keeps the last list when PipeWire goes quiet while it waits for the cards', async () => {
    const early = desktop({ box: false, defaults: {} });
    const { input } = await start({ input: acme }, answers(early, down));
    expect(input).toBe(acme.match);
  });
});

describe('without a sound server', () => {
  it('the test driver asks nothing of PipeWire but keeps the block size', async () => {
    const dump = answers(down);
    const extra = ['--driver', 'virtual', '--socket', '/x/y.sock'];
    const { args, value, input } = await start({ input: acme, bufferSize: 512 }, dump, extra);
    expect(dump.asked()).toBe(0);
    expect(input).toBeUndefined();
    expect(value('--block-size')).toBe('512');
    // The caller's own options go behind these: the start script adds them.
    expect(args).not.toContain('--driver');
  });

  it('starts at once with the saved device when pw-dump is not installed', async () => {
    lines.length = 0;
    expect((await start({ input: acme }, null)).input).toBe(acme.match);
    expect((await start(undefined, null)).input).toBe(NO_INPUT_MATCH);
    expect(lines.join('\n')).toMatch(/pw-dump is not installed/);
  });
});
