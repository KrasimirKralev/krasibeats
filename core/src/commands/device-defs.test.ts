import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { addAudioClip, answerOf, holdRequest, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { waitFor } from '../../test/helpers.ts';
import { DumpBuilder } from '../../test/pw-dump-builder.ts';
import type { AudioHost, DevicesReply } from '../audio/device-service.ts';
import type { AppInfo, CoreEvents } from '../core-types.ts';
import { COMMANDS } from './registry.ts';

const LAPTOP = 'alsa_input.pci-0000_00_1f.3.analog-stereo';
const DUO = 'alsa_input.usb-Acme_Duo-00.pro-input-0';
const DUO_OUT = 'alsa_output.usb-Acme_Duo-00.pro-output-0';

interface Present {
  laptop?: boolean;
  duo?: boolean;
  source?: string;
}

function dumpOf({ laptop = true, duo = true, source }: Present): unknown[] {
  const dump = new DumpBuilder();
  if (laptop) {
    const card = dump.card('Built-in Audio', 'alsa_card.pci-0000_00_1f.3');
    dump.node({
      mediaClass: 'Audio/Source',
      name: LAPTOP,
      description: 'Built-in Audio Analog Stereo',
      card,
      channels: ['FL', 'FR'],
      priority: 2009,
    });
  }
  if (duo) {
    const card = dump.card('Duo USB 3rd Gen', 'alsa_card.usb-Acme_Duo-00');
    const node = { description: 'Duo USB 3rd Gen Pro', card, channels: ['AUX0', 'AUX1'] };
    dump.node({ ...node, mediaClass: 'Audio/Source', name: DUO, priority: 2600 });
    dump.node({ ...node, mediaClass: 'Audio/Sink', name: DUO_OUT, priority: 1600 });
  }
  const best = duo ? DUO : laptop ? LAPTOP : undefined;
  const chosen = source ?? best;
  return dump.defaults({ ...(chosen ? { source: chosen } : {}), sink: DUO_OUT }).build();
}

/** A PC whose devices the test changes, and whose engine starts again as the real unit does. */
class Desk implements AudioHost {
  present: Present;
  restarts = 0;
  /** What the engine says after the next start. */
  comesBackWith: { client?: string; blockSize?: number } = { client: 'Duo USB 3rd Gen Pro' };
  failing = false;
  /** It takes a moment until the old engine is gone, and another until the new one answers. */
  ending: Promise<void> = Promise.resolve();
  coming: Promise<void> = Promise.resolve();
  private changed: (() => void) | null = null;
  h: Harness | null = null;

  constructor(present: Present = {}) {
    this.present = present;
  }

  dump = async (): Promise<unknown> => dumpOf(this.present);

  restartEngine = async (): Promise<void> => {
    this.restarts += 1;
    if (this.failing) throw new Error('unit failed');
    await this.ending;
    await this.startEngine();
  };

  watchCards = (changed: () => void) => {
    this.changed = changed;
    return () => {
      this.changed = null;
    };
  };

  get watched(): boolean {
    return this.changed !== null;
  }

  /** A sound card came or went. */
  change(present: Present): void {
    this.present = present;
    this.changed?.();
  }

  async startEngine(): Promise<void> {
    const { client, blockSize = 256 } = this.comesBackWith;
    const engine = this.h!.engine;
    await engine.close();
    await this.coming;
    engine.helloAs = {
      driver: 'jack',
      blockSize,
      deviceOk: client !== undefined,
      inputs: [
        { id: 'in1', name: client ? `${client}:capture_AUX0` : 'IN 1', connected: !!client },
        { id: 'in2', name: client ? `${client}:capture_AUX1` : 'IN 2', connected: !!client },
      ],
    };
    const connected = once(engine, 'connected');
    engine.start();
    await connected;
  }
}

let h: Harness;
let heard: CoreEvents['engine'][0][];

async function start(
  host?: Partial<AudioHost>,
  desk?: Desk,
  settleMs = [40, 80],
): Promise<Harness> {
  h = await startHarness({
    ...(host ? { audio: host as AudioHost } : {}),
    audioTimes: { settleMs, cardMs: [20, 40], restartMs: 500 },
  });
  // The harness engine's own first hello.
  await waitFor(() => h.core.deviceOk);
  heard = [];
  h.core.on('engine', (event) => heard.push(event));
  if (desk) {
    desk.h = h;
    await desk.startEngine();
  }
  return h;
}

const settings = async () =>
  JSON.parse(await readFile(join(h.env.configDir, 'settings.json'), 'utf8')) as {
    lastSong?: string;
    audio?: Record<string, unknown>;
  };

/** A track that records what comes in, without a count-in. */
async function armTrack(): Promise<void> {
  const { trackId } = await h.run<{ trackId: string }>('track.add', { kind: 'audio' });
  await h.run('track.arm', { trackId, on: true });
  await h.run('countIn.set', { bars: 0 });
}

/** A promise and what fulfils it. */
function gate(): { closed: Promise<void>; open: () => void } {
  let open = () => {};
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}

const CHANGING = 'The audio device is changing: try again in a moment';

afterEach(async () => {
  await h.close();
});

describe('audio.devices', () => {
  it('lists what is there, what is chosen and what the engine uses', async () => {
    const desk = new Desk();
    await start(desk, desk);
    const reply = await h.run<DevicesReply>('audio.devices');
    expect(reply.inputs).toEqual([
      { id: DUO, name: 'Duo USB 3rd Gen', channels: 2, isDefault: true },
      { id: LAPTOP, name: 'Built-in Audio', channels: 2, isDefault: false },
    ]);
    expect(reply.outputs).toEqual([
      { id: DUO_OUT, name: 'Duo USB 3rd Gen', channels: 2, isDefault: true },
    ]);
    expect(reply).toMatchObject({
      input: null,
      output: null,
      bufferSize: 256,
      inUse: { input: 'Duo USB 3rd Gen', output: 'Duo USB 3rd Gen' },
      canRestart: true,
    });
  });

  it('still answers when PipeWire does not, and says so', async () => {
    await start({
      dump: () => Promise.reject(new Error('PipeWire does not answer')),
    });
    const reply = await h.run<DevicesReply>('audio.devices');
    expect(reply).toMatchObject({ inputs: [], outputs: [], bufferSize: 256, canRestart: false });
    expect(reply.note).toContain('PipeWire does not answer');
  });

  it('sends the player to the doctor when PipeWire has no device at all', async () => {
    // Another sound server may hold the cards, or no session manager runs.
    await start({ dump: () => Promise.resolve([]) });
    const reply = await h.run<DevicesReply>('audio.devices');
    expect(reply).toMatchObject({ inputs: [], outputs: [] });
    expect(reply.note).toMatch(/PipeWire has no sound device.*krasibeats doctor/);
  });

  it('is not offered to the agent', () => {
    expect(COMMANDS.get('audio.devices')?.tool).toBe(false);
    expect(COMMANDS.get('audio.setDevices')?.tool).toBe(false);
  });
});

describe('audio.setDevices', () => {
  it('saves the choice, starts the engine again and waits until it is back', async () => {
    const desk = new Desk();
    await start(desk, desk);
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo', blockSize: 128 };
    const reply = await h.run('audio.setDevices', { input: LAPTOP, bufferSize: 128 });
    expect(reply).toEqual({ restarted: true });
    expect(desk.restarts).toBe(1);
    expect(h.core.engine.info?.blockSize).toBe(128);
    expect((await settings()).audio).toEqual({
      input: {
        id: LAPTOP,
        name: 'Built-in Audio',
        match: 'Built-in Audio Analog Stereo:',
        card: 'alsa_card.pci-0000_00_1f.3',
      },
      bufferSize: 128,
    });
    // Opening another song writes the settings again: the choice stays.
    await h.run('song.new', { name: 'Next' });
    expect((await settings()).audio).toMatchObject({ bufferSize: 128, input: { id: LAPTOP } });
    expect(await h.run('audio.devices')).toMatchObject({
      input: LAPTOP,
      output: null,
      bufferSize: 128,
      inUse: { input: 'Built-in Audio' },
    });
  });

  it('goes back to automatic with null and leaves alone what is not named', async () => {
    const desk = new Desk();
    await start(desk, desk);
    await h.run('audio.setDevices', { input: LAPTOP, output: DUO_OUT, bufferSize: 512 });
    await h.run('audio.setDevices', { input: null });
    const { audio } = await settings();
    expect(audio).not.toHaveProperty('input');
    expect(audio).toMatchObject({ output: { id: DUO_OUT }, bufferSize: 512 });
  });

  it('refuses while the song plays, records or exports, and changes nothing', async () => {
    const desk = new Desk();
    await start(desk, desk);
    const before = await settings();
    await h.run('transport.play', {});
    await waitFor(() => h.core.transport.playing);
    await expect(h.run('audio.setDevices', { bufferSize: 64 })).rejects.toThrow(/Stop playback/);
    await h.run('transport.stop');
    await waitFor(() => !h.core.transport.playing);

    const { trackId } = await h.run<{ trackId: string }>('track.add', { kind: 'audio' });
    await h.run('track.arm', { trackId, on: true });
    await h.run('transport.record', {});
    await expect(h.run('audio.setDevices', { bufferSize: 64 })).rejects.toThrow(/Stop recording/);
    await h.run('transport.stop');
    await waitFor(() => !h.core.recorder.isRecording);

    const exporting = h.run('export.mp3', { start: 0, end: 4 }).catch(() => {});
    await expect(h.run('audio.setDevices', { bufferSize: 64 })).rejects.toThrow(/export/);
    await exporting;
    expect(desk.restarts).toBe(0);
    expect((await settings()).audio).toEqual(before.audio);
  });

  it('refuses in a take that the engine has not answered yet', async () => {
    const desk = new Desk();
    await start(desk, desk);
    await armTrack();
    const { reached, release } = holdRequest(h.engine, 'record.start');
    const rec = h.run('transport.record', { from: 0 });
    await reached;
    const changed = await answerOf(h.run('audio.setDevices', { input: LAPTOP }));
    release();
    await rec;
    expect(changed).toBe('Stop recording first: the sound stops while the audio device changes');
    expect(desk.restarts).toBe(0);
    expect((await settings()).audio).toBeUndefined();
  });

  it('lets nothing begin on the engine from the choice until the engine is back', async () => {
    const desk = new Desk();
    await start(desk, desk);
    await armTrack();
    const names = [
      'transport.record',
      'transport.play',
      'export.mp3',
      'export.wav',
      'export.stems',
    ];
    const tryAll = async () => {
      const answers: string[] = [];
      for (const name of names) answers.push(await answerOf(h.run(name)));
      return answers;
    };
    const [saved, ended, came] = [gate(), gate(), gate()];
    desk.ending = ended.closed;
    desk.coming = came.closed;
    // Another change of the settings is being written: the choice waits for it.
    void h.core.settingsWrites.run(() => saved.closed);
    const change = h.run('audio.setDevices', { input: LAPTOP });
    await sleep(1);
    const whileSaving = await tryAll();
    saved.open();
    await waitFor(() => desk.restarts === 1);
    const whileEnding = await tryAll();
    const { busy } = await h.run<AppInfo>('app.info');
    ended.open();
    await waitFor(() => !h.core.engine.connected);
    const whileAway = await tryAll();
    came.open();
    expect(await change).toEqual({ restarted: true });
    const refused = names.map(() => CHANGING);
    expect([whileSaving, whileEnding, whileAway]).toEqual([refused, refused, refused]);
    expect(busy).toBe('restarting');
    await h.run('transport.record', { from: 0 });
    expect(h.core.recorder.isRecording).toBe(true);
  });

  it('refuses a device that is gone and a block size the engine does not offer', async () => {
    const desk = new Desk({ duo: false });
    await start(desk);
    await expect(h.run('audio.setDevices', { input: DUO })).rejects.toThrow(/not connected/);
    await expect(h.run('audio.setDevices', { bufferSize: 300 })).rejects.toThrow(/64, 128, 256/);
    expect(desk.restarts).toBe(0);
  });

  it('keeps an unplugged choice, lists it as missing, and lets the block size change', async () => {
    const desk = new Desk();
    await start(desk, desk);
    await h.run('audio.setDevices', { input: DUO });
    desk.present = { duo: false };
    const { inputs, input } = await h.run<DevicesReply>('audio.devices');
    expect(input).toBe(DUO);
    expect(inputs).toContainEqual({
      id: DUO,
      name: 'Duo USB 3rd Gen',
      channels: 0,
      isDefault: false,
      missing: true,
    });
    desk.comesBackWith = { blockSize: 512 };
    const reply = await h.run<{ restarted: boolean; note?: string }>('audio.setDevices', {
      input: DUO,
      bufferSize: 512,
    });
    expect(reply.restarted).toBe(true);
    expect(reply.note).toContain('Duo USB 3rd Gen');
    expect((await settings()).audio).toMatchObject({ input: { id: DUO }, bufferSize: 512 });
  });

  it('warns about a device that has the same name as another one', async () => {
    const desk = new Desk();
    await start(desk, desk);
    const dump = new DumpBuilder();
    for (const port of ['A', 'B']) {
      const card = dump.card('Duo USB', `alsa_card.usb-Acme_Duo_${port}-00`);
      const name = `alsa_input.usb-Acme_Duo_${port}-00.pro-input-0`;
      const channels = ['AUX0', 'AUX1'];
      dump.node({ mediaClass: 'Audio/Source', name, description: 'Duo USB Pro', card, channels });
    }
    desk.dump = async () => dump.build();
    const { inputs } = await h.run<DevicesReply>('audio.devices');
    expect(inputs.map((d) => [d.name, d.twin])).toEqual([
      ['Duo USB', true],
      ['Duo USB (2)', true],
    ]);
    const reply = await h.run('audio.setDevices', { input: inputs[1]!.id });
    expect(reply).toMatchObject({
      restarted: true,
      note: expect.stringMatching(/same name.*unplug/i) as string,
    });
  });

  it('waits for another change of the settings that is being saved, so that none is lost', async () => {
    await start({ dump: async () => dumpOf({}) });
    let finish = () => {};
    const other = h.core.settingsWrites.run(() => new Promise<void>((done) => (finish = done)));
    const set = h.run('audio.setDevices', { bufferSize: 512 });
    await sleep(30);
    expect((await settings()).audio).toBeUndefined();
    finish();
    await Promise.all([other, set]);
    expect((await settings()).audio).toEqual({ bufferSize: 512 });
  });

  it('saves and says what to do where it cannot start the engine', async () => {
    await start({ dump: async () => dumpOf({}) });
    const reply = await h.run<{ restarted: boolean; note?: string }>('audio.setDevices', {
      bufferSize: 512,
    });
    expect(reply.restarted).toBe(false);
    expect(reply.note).toMatch(/Saved.*start.*engine/i);
    expect((await settings()).audio).toEqual({ bufferSize: 512 });
  });

  it('says so when the engine does not come back', async () => {
    const desk = new Desk();
    await start(desk, desk);
    desk.failing = true;
    const reply = await h.run<{ restarted: boolean; note?: string }>('audio.setDevices', {
      bufferSize: 64,
    });
    expect(reply.restarted).toBe(false);
    expect(reply.note).toContain('krasibeats doctor');
    desk.failing = false;
    desk.restartEngine = async () => {};
    expect(await h.run('audio.setDevices', { bufferSize: 128 })).toMatchObject({
      restarted: false,
      note: expect.stringContaining('krasibeats doctor') as string,
    });
  });
});

describe('the device in the engine events', () => {
  it('names the input in use, and the one that was unplugged', async () => {
    const desk = new Desk();
    await start(desk, desk);
    await waitFor(() => heard.at(-1)?.device === 'Duo USB');
    expect(heard.at(-1)).toMatchObject({ connected: true, deviceOk: true });
    desk.present = { duo: false };
    h.engine.emit('event', { event: 'device', ok: false, message: 'Audio interface unplugged' });
    await waitFor(() => heard.at(-1)?.deviceOk === false);
    expect(heard.at(-1)).toMatchObject({ connected: true, device: 'Duo USB' });
  });

  it('asks the engine again when a device is back, as its hello is from the start', async () => {
    const desk = new Desk({ duo: false, laptop: false });
    desk.comesBackWith = {};
    await start(desk, desk);
    expect(h.core.audio.device).toBeUndefined();
    desk.present = {};
    h.engine.helloAs = {
      ...h.engine.helloAs,
      deviceOk: true,
      inputs: [
        { id: 'in1', name: 'Duo USB 3rd Gen Pro:capture_AUX0', connected: true },
        { id: 'in2', name: 'Duo USB 3rd Gen Pro:capture_AUX1', connected: true },
      ],
    };
    h.engine.emit('event', { event: 'device', ok: true, message: 'Audio interface connected' });
    await waitFor(() => heard.at(-1)?.device === 'Duo USB');
    expect(heard.at(-1)?.deviceOk).toBe(true);
  });

  it('calls the input of the test driver what it is', async () => {
    await start({ dump: async () => dumpOf({}) });
    await waitFor(() => h.core.audio.device === 'Virtual input');
    expect(await h.run('audio.devices')).toMatchObject({ inUse: { input: 'Virtual input' } });
  });
});

describe('automatic follows the desktop', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

  it('takes an interface that is plugged in while there was no input at all', async () => {
    const desk = new Desk({ duo: false, laptop: false });
    desk.comesBackWith = {};
    await start(desk, desk);
    await settle();
    expect(desk.restarts).toBe(0);
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({ laptop: false });
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect(desk.restarts).toBe(1);
  });

  it('moves from the laptop microphone to an interface that becomes the default', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({});
    await waitFor(() => h.core.audio.device === 'Duo USB');
    await settle();
    expect(desk.restarts).toBe(1);
  });

  it('corrects a start at login that was faster than the interface', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    // No card event: the card was there before the core looked.
    desk.present = {};
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect(desk.restarts).toBe(1);
  });

  it('waits for an unplugged interface instead of moving to the laptop microphone', async () => {
    const desk = new Desk();
    await start(desk, desk);
    await settle();
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    h.engine.emit('event', { event: 'device', ok: false, message: 'Audio interface unplugged' });
    desk.change({ duo: false });
    await settle();
    expect(desk.restarts).toBe(0);
  });

  it('also waits when the interface is unplugged right after the engine started', async () => {
    const desk = new Desk();
    await start(desk, desk);
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    h.engine.emit('event', { event: 'device', ok: false, message: 'Audio interface unplugged' });
    desk.present = { duo: false };
    await settle();
    expect(desk.restarts).toBe(0);
  });

  it('takes another interface that is plugged in instead of the unplugged one', async () => {
    const desk = new Desk({ laptop: false });
    await start(desk, desk);
    await settle();
    h.engine.emit('event', { event: 'device', ok: false, message: 'Audio interface unplugged' });
    desk.change({ laptop: false, duo: false });
    await settle();
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    desk.change({ duo: false });
    await waitFor(() => h.core.audio.device === 'Built-in Audio');
    expect(desk.restarts).toBe(1);
  });

  it('waits for the end of playback', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    await h.run('transport.play', {});
    await waitFor(() => h.core.transport.playing);
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({});
    await settle();
    expect(desk.restarts).toBe(0);
    await h.run('transport.stop');
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect(desk.restarts).toBe(1);
  });

  it('leaves a take alone that the engine has not answered yet, and comes after it', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    await armTrack();
    const { reached, release } = holdRequest(h.engine, 'record.start');
    const rec = h.run('transport.record', { from: 0 });
    await reached;
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({});
    await settle();
    const before = desk.restarts;
    release();
    await rec;
    await h.run('transport.stop');
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect([before, desk.restarts]).toEqual([0, 1]);
  });

  it('lets no take begin while it changes to an interface that was just plugged in', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    await armTrack();
    const ended = gate();
    desk.ending = ended.closed;
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({});
    await waitFor(() => desk.restarts === 1);
    const rec = await answerOf(h.run('transport.record', { from: 0 }));
    ended.open();
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect(rec).toBe(CHANGING);
    await h.run('transport.record', { from: 0 });
    await sleep(100);
    await h.run('transport.stop');
    expect(h.core.song.tracks.at(-1)!.clips).toHaveLength(1);
  });

  it('looks twice when a card comes, however many events that makes', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    let looks = 0;
    desk.dump = async () => {
      looks += 1;
      return dumpOf(desk.present);
    };
    for (let i = 0; i < 100; i++) desk.change({ duo: false });
    await settle();
    expect(looks).toBe(2);
  });

  it('comes after a take that began while it looked at the devices', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    await armTrack();
    const read = gate();
    let looks = 0;
    desk.dump = async () => {
      looks += 1;
      await read.closed;
      return dumpOf(desk.present);
    };
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({});
    await waitFor(() => looks === 1);
    await h.run('transport.record', { from: 0 });
    read.open();
    await settle();
    const before = desk.restarts;
    await h.run('transport.stop');
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect([before, desk.restarts]).toEqual([0, 1]);
  });

  it('comes after an export, at whose end nothing on the transport moves', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await settle();
    const { reached, release } = holdRequest(h.engine, 'render');
    await addAudioClip(h, h.core.song.tracks[0]!.id, 0, 2, await h.wav('guitar.wav', 1));
    const exported = h.run('export.stems');
    await reached;
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.change({});
    await settle();
    const before = desk.restarts;
    release();
    await exported;
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect([before, desk.restarts]).toEqual([0, 1]);
  });

  it('corrects a start at login also when the song was played right away', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk, [400, 440]);
    await h.run('transport.play', {});
    await waitFor(() => h.core.transport.playing);
    desk.comesBackWith = { client: 'Duo USB 3rd Gen Pro' };
    desk.present = {};
    await sleep(600);
    const before = desk.restarts;
    await h.run('transport.stop');
    await waitFor(() => h.core.audio.device === 'Duo USB');
    expect([before, desk.restarts]).toEqual([0, 1]);
  });

  it('never moves a device the player chose, and tries a device only once', async () => {
    const desk = new Desk({ duo: false });
    desk.comesBackWith = { client: 'Built-in Audio Analog Stereo' };
    await start(desk, desk);
    await h.run('audio.setDevices', { input: LAPTOP });
    expect(desk.restarts).toBe(1);
    desk.change({});
    await settle();
    expect(desk.restarts).toBe(1);

    // Automatic, but the engine keeps coming back with the laptop: no endless restarts.
    await h.run('audio.setDevices', { input: null });
    expect(desk.restarts).toBe(2);
    await settle();
    await settle();
    expect(desk.restarts).toBe(3);
  });

  it('stops watching when the core closes', async () => {
    const desk = new Desk();
    await start(desk, desk);
    expect(desk.watched).toBe(true);
    await h.core.close();
    expect(desk.watched).toBe(false);
  });
});
