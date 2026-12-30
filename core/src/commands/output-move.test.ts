// Another output while the engine runs: the sound moves at once, also in a song that plays, and a
// take waits until the delay of the new output is known.
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { answerOf, armTrack, gate, holdRequest, startHarness } from '../../test/core-harness.ts';
import type { Harness } from '../../test/core-harness.ts';
import { waitFor } from '../../test/helpers.ts';
import { DumpBuilder } from '../../test/pw-dump-builder.ts';
import type { DevicesReply } from '../audio/device-service.ts';
import type { CoreEvents } from '../core-types.ts';
import type { HelloReply, OutputState } from '../engine/protocol.ts';
import { JOURNAL_FILE } from '../store/journal.ts';

const DUO = 'alsa_output.usb-Acme_Duo-00.pro-output-0';
const TV = 'bluez_output.AA_BB_CC_DD_EE_FF.1';
const SCREENS = 'both_screens';
const TV_PORTS = 'Living room TV:';
const SCREEN_PORTS = 'mixer/Screens (same sound on all):';
const MOVING = 'The sound is moving to another output: try again in a moment';

interface Reply {
  restarted: boolean;
  moved?: boolean;
  output?: string;
  note?: string;
}

/** An interface, a Bluetooth TV that may be out of reach, and a sink made of two screens. */
function dumpOf(tv: boolean): unknown[] {
  const dump = new DumpBuilder();
  const usb = dump.card('Duo USB 3rd Gen', 'alsa_card.usb-Acme_Duo-00');
  const duo = { description: 'Duo USB 3rd Gen Pro', card: usb, channels: ['AUX0', 'AUX1'] };
  const source = 'alsa_input.usb-Acme_Duo-00.pro-input-0';
  dump.node({ ...duo, mediaClass: 'Audio/Source', name: source });
  dump.node({ ...duo, mediaClass: 'Audio/Sink', name: DUO });
  const stereo = { mediaClass: 'Audio/Sink', channels: ['FL', 'FR'] };
  if (tv) {
    const card = dump.card('Living room TV', 'bluez_card.AA_BB_CC_DD_EE_FF');
    dump.node({ ...stereo, name: TV, description: 'Living room TV', card });
  }
  dump.node({
    ...stereo,
    name: SCREENS,
    description: 'Screens (same sound on all)',
    physical: false,
    props: { 'application.name': 'mixer' },
  });
  // Two sinks of one name, as two mixes of one program are.
  for (const name of twins ? ['mix_a', 'mix_b'] : [])
    dump.node({ ...stereo, name, description: 'Mix', physical: false });
  return dump.defaults({ source, sink: DUO }).build();
}

let h: Harness;
let restarts = 0;
let tvThere = true;
let twins = false;
let heard: CoreEvents['engine'][0][] = [];

/** The engine on this PC's sound server, as it says hello after a start. */
async function startEngine(says: Partial<HelloReply> = {}): Promise<void> {
  const { engine } = h;
  await engine.close();
  engine.defaultOutput = 'Duo USB 3rd Gen Pro:';
  engine.helloAs = {
    driver: 'jack',
    inputs: [
      { id: 'in1', name: 'Duo USB 3rd Gen Pro:capture_AUX0', connected: true },
      { id: 'in2', name: 'Duo USB 3rd Gen Pro:capture_AUX1', connected: true },
    ],
    ...says,
  };
  const connected = once(engine, 'connected');
  engine.start();
  await connected;
}

async function start(says?: Partial<HelloReply>): Promise<void> {
  restarts = 0;
  tvThere = true;
  h = await startHarness({
    audio: {
      dump: async () => dumpOf(tvThere),
      restartEngine: async () => {
        restarts += 1;
        await startEngine(says);
      },
    },
    audioTimes: { settleMs: [], cardMs: [], restartMs: 500, moveMs: 300 },
  });
  await waitFor(() => h.core.deviceOk);
  heard = [];
  h.core.on('engine', (event) => heard.push(event));
  await startEngine(says);
}

const setOutput = (output: string | null) => h.run<Reply>('audio.setDevices', { output });

const movedTo = (output: string): Reply => ({ restarted: false, moved: true, output });

const saved = async () => {
  const text = await readFile(join(h.env.configDir, 'settings.json'), 'utf8');
  return (JSON.parse(text) as { audio?: { output?: { id: string } } }).audio;
};

/** Not after a move that was asked for: something else changed. */
const engineSays = (output: Partial<OutputState>) =>
  h.engine.emit('event', {
    event: 'output',
    ready: true,
    ok: true,
    port: '',
    move: 0,
    roundTrip: 0,
    ...output,
  });

afterEach(async () => {
  twins = false;
  await h.close();
});

describe('another output', () => {
  it('takes the sound while the song plays, and the engine does not start again', async () => {
    await start();
    await h.run('transport.play', {});
    await waitFor(() => h.core.transport.playing);
    expect(await setOutput(TV)).toEqual(movedTo('Living room TV'));
    expect(h.engine.outputMatch).toBe(TV_PORTS);
    expect(h.core.transport.playing).toBe(true);
    expect(restarts).toBe(0);
    expect(await saved()).toMatchObject({ output: { id: TV, match: TV_PORTS } });
    await waitFor(() => heard.at(-1)?.output === 'Living room TV');
    expect(heard.at(-1)).toMatchObject({ connected: true, outputOk: true });
  });

  it('may be a sink made of others, and with null the one of the desktop', async () => {
    await start();
    expect(await setOutput(SCREENS)).toEqual(movedTo('Screens'));
    expect(h.engine.outputMatch).toBe(SCREEN_PORTS);
    expect(await setOutput(null)).toEqual(movedTo('Duo USB'));
    expect(h.engine.outputMatch).toBe('');
    expect(await saved()).not.toHaveProperty('output');
    await waitFor(() => heard.at(-1)?.output === 'Duo USB');
    // Asked for once more it is the one that the desktop has now.
    h.engine.defaultOutput = SCREEN_PORTS;
    expect(await setOutput(null)).toEqual(movedTo('Screens'));
    await waitFor(() => heard.at(-1)?.output === 'Screens');
  });

  it('has the same name in the answer and in the last word of the engine', async () => {
    twins = true;
    await start();
    // The window waits for that word: with another name it would wait in vain.
    const { outputs } = await h.run<DevicesReply>('audio.devices');
    expect(outputs.map((d) => d.short)).toEqual([
      'Duo USB',
      'Living room TV',
      'Screens',
      'Mix',
      'Mix (2)',
    ]);
    for (const output of [...outputs.map((d) => d.id), null]) {
      const reply = await setOutput(output);
      expect(reply).toMatchObject({ moved: true, output: expect.any(String) as string });
      expect(heard.at(-1)?.output).toBe(reply.output);
    }
  });

  it('is heard of when the engine has moved before its answer is here', async () => {
    await start();
    h.engine.moved = null;
    expect(await setOutput(TV)).toEqual(movedTo('Living room TV'));
  });

  it('is taken in the order of the clicks', async () => {
    await start();
    const replies = await Promise.all([setOutput(TV), setOutput(SCREENS), setOutput(TV)]);
    expect(replies.map((r) => r.moved)).toEqual([true, true, true]);
    expect(h.engine.outputMatch).toBe(TV_PORTS);
    expect(await saved()).toMatchObject({ output: { id: TV } });
  });

  it('is not said to be taken while the sound went on to one whose delay is not known', async () => {
    await start();
    h.engine.moved = new Promise(() => {});
    const change = setOutput(TV);
    await waitFor(() => h.engine.outputMatch === TV_PORTS);
    // In one piece: it is there, and another program takes the sound elsewhere.
    engineSays({ port: `${TV_PORTS}playback_FL`, move: 1 });
    engineSays({ port: `${SCREEN_PORTS}playback_FL`, move: 1, ready: false });
    const early = await Promise.race([change, sleep(50).then(() => 'waits')]);
    engineSays({ port: `${SCREEN_PORTS}playback_FL`, move: 1 });
    expect(early).toBe('waits');
    expect(await change).toEqual(movedTo('Screens'));
  });

  it('is taken during an export, which does not play', async () => {
    await start();
    const { reached, release } = holdRequest(h.engine, 'render');
    const exported = h.run('export.wav', { start: 0, end: 4 });
    await reached;
    const reply = await setOutput(TV);
    release();
    await exported;
    expect(reply).toEqual(movedTo('Living room TV'));
  });

  it('holds a take until its delay is known, and lets the song play', async () => {
    await start();
    await armTrack(h);
    const [written, measured] = [gate(), gate()];
    h.engine.moved = measured.closed;
    // Another change of the settings is being written: the choice waits for it.
    void h.core.settingsWrites.run(() => written.closed);
    const change = setOutput(TV);
    await sleep(1);
    const answers = [await answerOf(h.run('transport.record', { from: 0 }))];
    written.open();
    await waitFor(() => h.engine.outputMatch === TV_PORTS);
    answers.push(await answerOf(h.run('transport.record', { from: 0 })));
    answers.push(await answerOf(h.run('transport.retake')));
    answers.push(await answerOf(h.run('transport.play', {})));
    await h.run('transport.stop');
    measured.open();
    expect(await change).toEqual(movedTo('Living room TV'));
    expect(answers).toEqual([MOVING, MOVING, MOVING, 'ok']);
    await h.run('transport.record', { from: 0 });
    expect(h.core.recorder.isRecording).toBe(true);
  });

  it('that is back by itself holds a take too, until its delay is known', async () => {
    await start();
    await armTrack(h);
    await setOutput(TV);
    const back = { port: `${TV_PORTS}playback_FL`, move: 1 };
    engineSays({ ok: false, move: 1 });
    engineSays({ ...back, ready: false });
    // It can be heard already.
    expect(heard.at(-1)).toMatchObject({ output: 'Living room TV' });
    expect(heard.at(-1)).not.toHaveProperty('outputOk');
    const early = [await answerOf(h.run('transport.record', { from: 0 }))];
    early.push(await answerOf(h.run('transport.retake')));
    early.push(await answerOf(h.run('transport.play', {})));
    await h.run('transport.stop');
    engineSays(back);
    const wait = 'The output was only just connected: try again in a moment';
    expect(early).toEqual([wait, wait, 'ok']);
    await h.run('transport.record', { from: 0 });
    expect(h.core.recorder.isRecording).toBe(true);
  });

  it('that is chosen once more is not done with an older news of the same one', async () => {
    await start();
    await armTrack(h);
    await setOutput(TV);
    const measured = gate();
    h.engine.moved = measured.closed;
    const { reached, release } = holdRequest(h.engine, 'output.set');
    const change = setOutput(TV);
    await reached;
    // It was away and is back just now; how late it plays is measured after the answer.
    engineSays({ port: `${TV_PORTS}playback_FL`, move: 1 });
    release();
    await sleep(20);
    engineSays({ port: `${TV_PORTS}playback_FL`, move: 1 });
    const early = await answerOf(h.run('transport.record', { from: 0 }));
    measured.open();
    expect(await change).toEqual(movedTo('Living room TV'));
    expect(early).toBe(MOVING);
  });

  it('that comes while a take is being prepared stops that take, and nothing is lost', async () => {
    await start();
    await armTrack(h);
    await setOutput(TV);
    await h.run('transport.record', { from: 0 });
    await sleep(100);
    await h.run('transport.stop');
    const { tracks } = h.core.song;
    const said: string[] = [];
    for (const [name, args] of [
      ['transport.record', { from: 0 }],
      ['transport.retake', {}],
    ] as const) {
      const [asked, synced] = [gate(), gate()];
      h.engine.songSynced = async () => {
        asked.open();
        await synced.closed;
        return true;
      };
      const take = answerOf(h.run(name, args));
      await asked.closed;
      const output = { type: 'virtual.output', match: TV_PORTS, on: true } as const;
      await h.engine.request({ ...output, settled: false });
      synced.open();
      said.push(await take);
      await h.engine.request(output);
    }
    const why = 'the output was only just connected, try again in a moment';
    expect(said).toEqual(Array(2).fill(`Could not start recording: ${why}`));
    expect(h.core.recorder.isRecording).toBe(false);
    expect(h.core.song.tracks).toEqual(tracks);
    expect(existsSync(join(h.core.songDir, JOURNAL_FILE))).toBe(false);
  });

  it('is refused in a take, also in one that the engine has not answered yet', async () => {
    await start();
    await armTrack(h);
    const { reached, release } = holdRequest(h.engine, 'record.start');
    const take = h.run('transport.record', { from: 0 });
    await reached;
    const early = await answerOf(setOutput(TV));
    release();
    await take;
    const later = await answerOf(setOutput(TV));
    const why = 'Stop recording first: a take keeps the output it began on';
    expect([early, later]).toEqual([why, why]);
    expect(h.engine.outputMatch).toBe('');
    expect(await saved()).toBeUndefined();
  });

  it('that is not there is waited for, and the reply says so', async () => {
    await start();
    await setOutput(TV);
    tvThere = false;
    await h.engine.request({ type: 'virtual.output', match: TV_PORTS, on: false });
    const { outputs, inUse } = await h.run<DevicesReply>('audio.devices');
    expect(outputs.find((d) => d.missing)).toMatchObject({ id: TV, short: 'Living room TV' });
    expect(inUse).not.toHaveProperty('output');
    expect(heard.at(-1)).toMatchObject({ output: 'Living room TV', outputOk: false });
    expect(await setOutput(TV)).toEqual({
      restarted: false,
      moved: false,
      note: 'Living room TV is not connected: the sound goes there as soon as it is',
    });
    await h.engine.request({ type: 'virtual.output', match: TV_PORTS, on: true });
    expect(heard.at(-1)).toMatchObject({ output: 'Living room TV', outputOk: true });
  });

  it('stays chosen when the engine does not say that it has moved', async () => {
    await start();
    await armTrack(h);
    const there = gate();
    h.engine.moved = there.closed;
    const reply = await setOutput(TV);
    expect(reply).toMatchObject({ restarted: false, moved: false });
    expect(reply.note).toMatch(/^Saved, but .*krasibeats doctor/);
    expect(await saved()).toMatchObject({ output: { id: TV } });
    // The engine may do it yet, in the middle of a take: that one waits, and not for ever.
    const early = await answerOf(h.run('transport.record', { from: 0 }));
    expect(early).toMatch(/the output was only just connected, try again in a moment$/);
    there.open();
    await waitFor(() => heard.at(-1)?.output === 'Living room TV');
    await h.run('transport.record', { from: 0 });
    expect(h.core.recorder.isRecording).toBe(true);
  });

  it('is not waited for when the engine goes away meanwhile', async () => {
    await start();
    h.engine.moved = new Promise(() => {});
    const change = setOutput(TV);
    await waitFor(() => h.engine.outputMatch === TV_PORTS);
    const since = Date.now();
    await h.engine.close();
    expect(await change).toMatchObject({ restarted: false, moved: false });
    expect(Date.now() - since).toBeLessThan(200);
    expect(await saved()).toMatchObject({ output: { id: TV } });
  });

  it('starts an engine again that cannot move its sound, as ever', async () => {
    await start({ output: undefined });
    expect(await h.run('audio.devices')).toMatchObject({ canMove: false });
    await h.run('transport.play', {});
    await waitFor(() => h.core.transport.playing);
    expect(await answerOf(setOutput(TV))).toMatch(/^Stop playback first/);
    await h.run('transport.stop');
    await waitFor(() => !h.core.transport.playing);
    expect(await setOutput(TV)).toEqual({ restarted: true });
    expect(restarts).toBe(1);
  });

  it('starts the engine again together with an input or a block size', async () => {
    await start();
    const reply = await h.run<Reply>('audio.setDevices', { output: TV, bufferSize: 128 });
    expect([reply.restarted, restarts]).toEqual([true, 1]);
    expect(h.engine.outputMatch).toBe('');
  });
});

describe('the output in the engine events and in audio.devices', () => {
  it('is the one that the engine plays into, also when another program moved it', async () => {
    await start();
    await setOutput(TV);
    engineSays({ port: `${SCREEN_PORTS}playback_FL`, move: 1 });
    await waitFor(() => heard.at(-1)?.output === 'Screens');
    expect(await h.run('audio.devices')).toMatchObject({
      output: TV,
      inUse: { output: 'Screens (same sound on all)' },
      canMove: true,
    });
    // Also while its delay is not known yet.
    engineSays({ port: 'Duo USB 3rd Gen Pro:playback_AUX0', move: 1, ready: false });
    await waitFor(() => heard.at(-1)?.output === 'Duo USB');
    expect(await h.run('audio.devices')).toMatchObject({ inUse: { output: 'Duo USB 3rd Gen' } });
    // A filter of the player's own is in no list.
    engineSays({ port: 'Room correction:in_1', move: 1 });
    await waitFor(() => heard.at(-1)?.output === 'Room correction');
    expect(await h.run('audio.devices')).toMatchObject({ inUse: { output: 'Room correction' } });
  });

  it('is not called missing before the engine has looked', async () => {
    await start();
    await setOutput(TV);
    const nothing = { ready: false, ok: false, port: '', move: 0, roundTrip: 0 };
    await startEngine({ output: nothing });
    await waitFor(() => heard.at(-1)?.connected === true);
    expect(heard.at(-1)).toMatchObject({ output: 'Living room TV' });
    expect(heard.at(-1)).not.toHaveProperty('outputOk');
    engineSays({ port: `${TV_PORTS}playback_FL` });
    expect(heard.at(-1)).toMatchObject({ output: 'Living room TV', outputOk: true });
  });

  it('has no name on a computer without any output', async () => {
    await start();
    engineSays({ ok: false });
    expect(heard.at(-1)).toMatchObject({ outputOk: false });
    expect(heard.at(-1)).not.toHaveProperty('output');
  });

  it('names a screen by itself, not by the graphics card it hangs on', async () => {
    await start();
    const { outputs } = await h.run<DevicesReply>('audio.devices');
    expect(outputs.map((d) => [d.name, d.short])).toEqual([
      ['Duo USB 3rd Gen', 'Duo USB'],
      ['Living room TV', 'Living room TV'],
      ['Screens (same sound on all)', 'Screens'],
    ]);
  });
});
