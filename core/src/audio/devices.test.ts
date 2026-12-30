import { describe, expect, it } from 'vitest';
import { DumpBuilder, enginePicks } from '../../test/pw-dump-builder.ts';
import {
  audioSettings,
  engineArguments,
  findDevice,
  NO_INPUT_MATCH,
  outputMatchOf,
  readAudioGraph,
  roundTripMs,
  savedDevice,
  shortDeviceName,
} from './devices.ts';
import type { FoundDevice } from './devices.ts';

const find = (devices: FoundDevice[], name: string) => devices.find((d) => d.name === name)!;
const argument = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

/** A two-in, two-out USB interface the desktop runs in its "Pro Audio" profile. */
function addProInterface(dump: DumpBuilder, name = 'Duo USB', port = 'usb-Acme_Duo-00') {
  const card = dump.card(name, `alsa_card.${port}`);
  for (const [mediaClass, side] of [
    ['Audio/Sink', 'output'],
    ['Audio/Source', 'input'],
  ] as const) {
    dump.node({
      mediaClass,
      name: `alsa_${side}.${port}.pro-${side}-0`,
      description: `${name} Pro`,
      nick: `${name} nick`,
      card,
      channels: ['AUX0', 'AUX1'],
      priority: side === 'input' ? 2600 : 1600,
    });
  }
  return card;
}

/** A laptop's own sound: microphone and speakers. */
function addLaptop(dump: DumpBuilder) {
  const card = dump.card('Built-in Audio', 'alsa_card.pci-0000_00_1f.3');
  for (const [mediaClass, side] of [
    ['Audio/Sink', 'output'],
    ['Audio/Source', 'input'],
  ] as const) {
    dump.node({
      mediaClass,
      name: `alsa_${side}.pci-0000_00_1f.3.analog-stereo`,
      description: 'Built-in Audio Analog Stereo',
      card,
      channels: ['FL', 'FR'],
      priority: side === 'input' ? 2009 : 1009,
    });
  }
}

/**
 * The same interface in its default profile on PipeWire 1.4 and newer: the desktop shows one node
 * per input, made of loopbacks without hardware ports, and hides the node that has them.
 */
function addSplitInterface(dump: DumpBuilder, name = 'Quad USB', port = 'usb-Acme_Quad-00') {
  const card = dump.card(name, `alsa_card.${port}`);
  dump.node({
    mediaClass: 'Audio/Source/Internal',
    name: 'alsa_input.hw_Quad_0',
    description: `${name} 0`,
    card,
    channels: ['AUX0', 'AUX1', 'AUX2', 'AUX3'],
    priority: 2100,
    props: { 'api.alsa.split.parent': true, 'api.alsa.split.name': 'alsa_input.hw_Quad_0' },
  });
  [1, 2].forEach((input) =>
    dump.node({
      mediaClass: 'Audio/Source',
      name: `alsa_input.${port}.HiFi__Mic${input}__source`,
      description: `${name} Input ${input}`,
      card,
      channels: ['MONO'],
      physical: false,
      priority: 2100 - input,
      props: {
        'api.alsa.split.name': 'alsa_input.hw_Quad_0',
        'api.alsa.split.position': `[AUX${input - 1}]`,
        'application.name': 'session-manager',
      },
    }),
  );
  return card;
}

describe('the sound devices of this PC', () => {
  it('lists an interface in the pro-audio profile once per direction, by its card name', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    addProInterface(dump);
    dump.defaults({ source: 'alsa_input.usb-Acme_Duo-00.pro-input-0' });
    const list = dump.build();
    const graph = readAudioGraph(list);

    expect(
      graph.inputs.map(({ id, name, channels, isDefault }) => [id, name, channels, isDefault]),
    ).toEqual([
      ['alsa_input.usb-Acme_Duo-00.pro-input-0', 'Duo USB', 2, true],
      ['alsa_input.pci-0000_00_1f.3.analog-stereo', 'Built-in Audio', 2, false],
    ]);
    expect(graph.outputs.map((d) => d.name).sort()).toEqual(['Built-in Audio', 'Duo USB']);
    expect(enginePicks(list, 'input', find(graph.inputs, 'Duo USB').match)).toEqual([
      'alsa_input.usb-Acme_Duo-00.pro-input-0 capture_AUX0',
      'alsa_input.usb-Acme_Duo-00.pro-input-0 capture_AUX1',
    ]);
    expect(enginePicks(list, 'output', find(graph.outputs, 'Built-in Audio').match)).toEqual([
      'alsa_output.pci-0000_00_1f.3.analog-stereo playback_FL',
      'alsa_output.pci-0000_00_1f.3.analog-stereo playback_FR',
    ]);
  });

  it('takes a webcam microphone with one channel', () => {
    const dump = new DumpBuilder();
    const card = dump.card('HD Webcam', 'alsa_card.usb-Acme_Webcam-02');
    dump.node({
      mediaClass: 'Audio/Source',
      name: 'alsa_input.usb-Acme_Webcam-02.mono-fallback',
      description: 'HD Webcam Mono',
      card,
      channels: ['MONO'],
    });
    const list = dump.build();
    const [webcam] = readAudioGraph(list).inputs;
    expect(webcam).toMatchObject({ name: 'HD Webcam', channels: 1 });
    expect(enginePicks(list, 'input', webcam!.match)).toEqual([
      'alsa_input.usb-Acme_Webcam-02.mono-fallback capture_MONO',
    ]);
  });

  it('shows a split interface once and reaches both inputs through its hidden node', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    addSplitInterface(dump);
    // The desktop's default is the second input, not the first.
    dump.defaults({ source: 'alsa_input.usb-Acme_Quad-00.HiFi__Mic2__source' });
    const list = dump.build();
    const graph = readAudioGraph(list);
    expect(graph.inputs.map((d) => d.name)).toEqual(['Quad USB', 'Built-in Audio']);
    const quad = graph.inputs[0]!;
    expect(quad).toMatchObject({
      id: 'alsa_input.usb-Acme_Quad-00.HiFi__Mic1__source',
      channels: 4,
      isDefault: true,
    });
    expect(enginePicks(list, 'input', quad.match)).toEqual([
      'alsa_input.hw_Quad_0 capture_AUX0',
      'alsa_input.hw_Quad_0 capture_AUX1',
    ]);
  });

  it('shows a split interface once on an older PipeWire, where each input is a node', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    const card = dump.card('Quad USB', 'alsa_card.usb-Acme_Quad-00');
    [1, 2].forEach((input) =>
      dump.node({
        mediaClass: 'Audio/Source',
        name: `alsa_input.usb-Acme_Quad-00.HiFi__quad_mono_in_Quad_0_${input - 1}__source`,
        description: `Quad USB Input ${input} Mic/Line`,
        card,
        channels: ['MONO'],
        priority: 2100 - input,
        props: { 'api.alsa.path': `_ucm0001.quad_mono_in:Quad,0,${input - 1}` },
      }),
    );
    const list = dump.build();
    const quad = readAudioGraph(list).inputs.filter((d) => d.name === 'Quad USB');
    expect(quad).toHaveLength(1);
    expect(quad[0]!.channels).toBe(2);
    expect(enginePicks(list, 'input', quad[0]!.match)).toEqual([
      'alsa_input.usb-Acme_Quad-00.HiFi__quad_mono_in_Quad_0_0__source capture_MONO',
      'alsa_input.usb-Acme_Quad-00.HiFi__quad_mono_in_Quad_0_1__source capture_MONO',
    ]);
  });

  it('takes a Bluetooth headset while it is a headset, and not while it only plays music', () => {
    const build = (headset: boolean) => {
      const dump = new DumpBuilder();
      const card = dump.card('Buds', 'bluez_card.00_11_22', { 'device.api': 'bluez5' });
      const loopback = { 'bluez5.loopback': true, 'application.name': 'session-manager' };
      dump.node({
        mediaClass: 'Audio/Source',
        name: 'bluez_input.00:11:22',
        description: 'Buds',
        card,
        channels: ['MONO'],
        physical: false,
        props: loopback,
      });
      if (headset) {
        dump.node({
          mediaClass: 'Audio/Source/Internal',
          name: 'bluez_input_internal.00_11_22.0',
          description: 'Buds',
          card,
          channels: ['MONO'],
        });
      }
      dump.node({
        mediaClass: 'Audio/Sink',
        name: 'bluez_output.00_11_22.1',
        description: 'Buds',
        card,
        channels: ['FL', 'FR'],
      });
      return dump.build();
    };
    const list = build(true);
    const inputs = readAudioGraph(list).inputs;
    expect(inputs.map((d) => [d.id, d.name])).toEqual([['bluez_input.00:11:22', 'Buds']]);
    expect(enginePicks(list, 'input', inputs[0]!.match)).toEqual([
      'bluez_input_internal.00_11_22.0 capture_MONO',
    ]);
    const music = readAudioGraph(build(false));
    expect(music.inputs).toEqual([]);
    expect(music.outputs.map((d) => d.name)).toEqual(['Buds']);
  });

  it('tells the screens on one card apart by their own names', () => {
    const dump = new DumpBuilder();
    const card = dump.card('Graphics Audio', 'alsa_card.pci-0000_01_00.1');
    for (const [device, nick] of [
      ['3', 'SCREEN A'],
      ['7', 'SCREEN B'],
    ] as const) {
      dump.node({
        mediaClass: 'Audio/Sink',
        name: `alsa_output.pci-0000_01_00.1.pro-output-${device}`,
        description: `Graphics Audio Pro ${device}`,
        nick,
        card,
        channels: ['AUX0', 'AUX1'],
      });
    }
    const list = dump.build();
    const { outputs, inputs } = readAudioGraph(list);
    expect(outputs.map((d) => d.name)).toEqual([
      'Graphics Audio Pro 3 (SCREEN A)',
      'Graphics Audio Pro 7 (SCREEN B)',
    ]);
    // The short name is the screen's own: nobody knows a screen by its graphics card.
    expect(outputs.map((d) => d.short)).toEqual(['SCREEN A', 'SCREEN B']);
    expect(enginePicks(list, 'output', outputs[1]!.match)).toEqual([
      'alsa_output.pci-0000_01_00.1.pro-output-7 playback_AUX0',
      'alsa_output.pci-0000_01_00.1.pro-output-7 playback_AUX1',
    ]);
    expect(inputs).toEqual([]);
  });

  it('says so when two devices have the same name, as the engine cannot tell them apart', () => {
    const dump = new DumpBuilder();
    addProInterface(dump, 'Duo USB', 'usb-Acme_Duo_A-00');
    addProInterface(dump, 'Duo USB', 'usb-Acme_Duo_B-00');
    const list = dump.build();
    const { inputs } = readAudioGraph(list);
    expect(inputs.map((d) => [d.name, d.twin])).toEqual([
      ['Duo USB', true],
      ['Duo USB (2)', true],
    ]);
    // Why: IN 1 and IN 2 come from two different interfaces, whichever text is used.
    expect(enginePicks(list, 'input', inputs[0]!.match)).toEqual([
      'alsa_input.usb-Acme_Duo_A-00.pro-input-0 capture_AUX0',
      'alsa_input.usb-Acme_Duo_B-00.pro-input-0 capture_AUX0',
    ]);
  });

  it('is not confused by a device whose name ends in the name of another', () => {
    const dump = new DumpBuilder();
    for (const [name, channels] of [
      ['Audio', ['AUX0', 'AUX1']],
      ['Live Audio', ['AUX0', 'AUX1']],
    ] as const) {
      dump.node({
        mediaClass: 'Audio/Source',
        name: `alsa_input.${name}`,
        description: name,
        channels: [...channels],
      });
    }
    const list = dump.build();
    for (const device of readAudioGraph(list).inputs) {
      expect(device.twin).toBeUndefined();
      expect(enginePicks(list, 'input', device.match)).toEqual([
        `${device.id} capture_AUX0`,
        `${device.id} capture_AUX1`,
      ]);
    }
  });

  it('counts sound channels only, not the control port some nodes carry', () => {
    const dump = new DumpBuilder();
    const card = dump.card('Desk Mic', 'alsa_card.usb-Acme_Mic-00');
    const node = dump.node({
      mediaClass: 'Audio/Source',
      name: 'alsa_input.usb-Acme_Mic-00.mono-fallback',
      description: 'Desk Mic Mono',
      card,
      channels: ['MONO'],
    });
    dump.port(node, 1, 'notify_1', 'out', {
      'format.dsp': '8 bit raw midi',
      'port.physical': true,
    });
    expect(readAudioGraph(dump.build()).inputs).toMatchObject([{ name: 'Desk Mic', channels: 1 }]);
  });

  it('numbers two screens of the same model, so that the short names differ too', () => {
    const dump = new DumpBuilder();
    const card = dump.card('Graphics Audio', 'alsa_card.pci-0000_01_00.1');
    for (const device of ['3', '7']) {
      dump.node({
        mediaClass: 'Audio/Sink',
        name: `alsa_output.pci-0000_01_00.1.pro-output-${device}`,
        description: `Graphics Audio Pro ${device}`,
        nick: 'SCREEN',
        card,
        channels: ['AUX0', 'AUX1'],
      });
    }
    const { outputs } = readAudioGraph(dump.build());
    expect(outputs.map((d) => d.short)).toEqual(['SCREEN', 'SCREEN (2)']);
  });

  it('gives no number that is part of another name already', () => {
    const dump = new DumpBuilder();
    const card = dump.card('Graphics Audio', 'alsa_card.pci-0000_01_00.1');
    ['SCREEN', 'SCREEN', 'SCREEN (2)'].forEach((nick, i) =>
      dump.node({
        mediaClass: 'Audio/Sink',
        name: `alsa_output.pci-0000_01_00.1.pro-output-${i}`,
        description: `Graphics Audio Pro ${i}`,
        nick,
        card,
        channels: ['AUX0', 'AUX1'],
      }),
    );
    const { outputs } = readAudioGraph(dump.build());
    expect(outputs.map((d) => d.short)).toEqual(['SCREEN', 'SCREEN (3)', 'SCREEN (2)']);
  });

  it('offers a sink made of others, like both screens at once, as an output', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    dump.node({
      mediaClass: 'Audio/Sink',
      name: 'both_screens',
      description: 'Screens (same sound on all)',
      channels: ['FR', 'FL'],
      physical: false,
      priority: 1500,
      props: { 'application.name': 'screen-sound' },
    });
    dump.defaults({ sink: 'both_screens' });
    const list = dump.build();
    const { outputs, defaultOutputName } = readAudioGraph(list);
    expect(outputs[0]).toMatchObject({
      id: 'both_screens',
      name: 'Screens (same sound on all)',
      short: 'Screens',
      channels: 2,
      isDefault: true,
    });
    expect(defaultOutputName).toBe('Screens (same sound on all)');
    expect(enginePicks(list, 'output', outputs[0]!.match)).toEqual([
      'both_screens playback_FL',
      'both_screens playback_FR',
    ]);
    // Chosen, it is told to the engine by the same text.
    const chosen = savedDevice(outputs[0]!);
    const args = engineArguments({ output: chosen }, { inputs: [], outputs });
    expect(argument(args, '--output-match')).toBe(outputs[0]!.match);
  });

  it('tells a device from one whose name ends the same', () => {
    const dump = new DumpBuilder();
    const add = (name: string, description: string, physical: boolean) =>
      dump.node({
        mediaClass: 'Audio/Sink',
        name,
        description,
        channels: ['FL', 'FR'],
        physical,
      });
    add('acme', 'Acme Audio', true);
    add('plain', 'Audio', true);
    add('acme_mix', 'Acme Mix', true);
    add('mix', 'Mix', false);
    const list = dump.build();
    for (const { id, match, twin } of readAudioGraph(list).outputs) {
      expect([id, twin]).toEqual([id, undefined]);
      const own = [`${id} playback_FL`, `${id} playback_FR`];
      expect(enginePicks(list, 'output', match)).toEqual(own);
    }
  });

  it('tells two devices apart whose names differ only in capitals', () => {
    const dump = new DumpBuilder();
    const add = (name: string, description: string, physical: boolean) =>
      dump.node({
        mediaClass: 'Audio/Sink',
        name,
        description,
        channels: ['FL', 'FR'],
        physical,
      });
    add('box_a', 'Box', true);
    add('box_b', 'BOX', true);
    add('mix_a', 'Mix', false);
    add('mix_b', 'mix', false);
    const list = dump.build();
    const { outputs } = readAudioGraph(list);
    for (const { id, match, twin } of outputs) {
      expect([id, twin]).toEqual([id, undefined]);
      const own = [`${id} playback_FL`, `${id} playback_FR`];
      expect(enginePicks(list, 'output', match)).toEqual(own);
    }
    // The status bar writes them in capitals.
    expect(outputs.map((d) => d.short)).toEqual(['Box', 'BOX (2)', 'Mix', 'mix (2)']);
  });

  it('does not offer the silent sink of a PC without sound cards', () => {
    const dump = new DumpBuilder();
    dump.node({
      mediaClass: 'Audio/Sink',
      name: 'auto_null',
      description: 'Dummy Output',
      channels: ['FL', 'FR'],
      physical: false,
    });
    expect(readAudioGraph(dump.build()).outputs).toEqual([]);
  });

  it('shows the outputs of a split interface once, not each pair as a sink of its own', () => {
    const dump = new DumpBuilder();
    const card = dump.card('Quad USB', 'alsa_card.usb-Acme_Quad-00');
    dump.node({
      mediaClass: 'Audio/Sink/Internal',
      name: 'alsa_output.hw_Quad_0',
      description: 'Quad USB 0',
      card,
      channels: ['AUX0', 'AUX1', 'AUX2', 'AUX3'],
      props: { 'api.alsa.split.parent': true, 'api.alsa.split.name': 'alsa_output.hw_Quad_0' },
    });
    [1, 2].forEach((pair) =>
      dump.node({
        mediaClass: 'Audio/Sink',
        name: `alsa_output.usb-Acme_Quad-00.HiFi__Line${pair}__sink`,
        description: `Quad USB Line ${pair}`,
        card,
        channels: ['FL', 'FR'],
        physical: false,
        props: {
          'api.alsa.split.name': 'alsa_output.hw_Quad_0',
          'api.alsa.split.position': `[AUX${pair * 2 - 2},AUX${pair * 2 - 1}]`,
        },
      }),
    );
    expect(readAudioGraph(dump.build()).outputs.map((d) => d.name)).toEqual(['Quad USB']);
  });

  it('says so when two sinks made of others have the same name', () => {
    const dump = new DumpBuilder();
    for (const name of ['mix_a', 'mix_b']) {
      dump.node({
        mediaClass: 'Audio/Sink',
        name,
        description: 'Mix',
        channels: ['FL', 'FR'],
        physical: false,
      });
    }
    const { outputs } = readAudioGraph(dump.build());
    expect(outputs.map((d) => [d.short, d.twin])).toEqual([
      ['Mix', true],
      ['Mix (2)', true],
    ]);
  });

  it('leaves out monitors, MIDI and what has no way in for sound', () => {
    const dump = new DumpBuilder();
    dump.node({
      mediaClass: 'Audio/Sink',
      name: 'being_made',
      description: 'All speakers',
      channels: [],
      physical: false,
    });
    const midi = dump.node({
      mediaClass: 'Midi/Bridge',
      name: 'Midi-Bridge',
      description: 'Midi-Bridge',
      channels: [],
    });
    dump.port(midi, 0, 'Pads (capture)', 'out', {
      'format.dsp': '8 bit raw midi',
      'port.physical': true,
    });
    dump.defaults({ sink: 'being_made' });
    expect(readAudioGraph(dump.build())).toMatchObject({
      inputs: [],
      outputs: [],
      defaultOutputName: 'All speakers',
    });
  });

  it('reads ids and numbers written as text, and default devices written as JSON text', () => {
    const dump = new DumpBuilder();
    addProInterface(dump);
    dump.defaults({ source: 'alsa_input.usb-Acme_Duo-00.pro-input-0' });
    const list = dump.build() as {
      info?: { props?: Record<string, unknown> };
      metadata?: { value: unknown }[];
    }[];
    for (const object of list) {
      const props = object.info?.props;
      for (const key of ['node.id', 'device.id', 'port.physical', 'priority.session']) {
        if (props?.[key] !== undefined) props[key] = String(props[key]);
      }
      for (const entry of object.metadata ?? []) entry.value = JSON.stringify(entry.value);
    }
    expect(readAudioGraph(list).inputs).toMatchObject([{ name: 'Duo USB', isDefault: true }]);
  });

  it('makes nothing of a list it does not understand', () => {
    for (const junk of [null, {}, 'x', [null, 1, { type: 'PipeWire:Interface:Node' }]]) {
      expect(readAudioGraph(junk)).toMatchObject({ inputs: [], outputs: [] });
    }
  });
});

describe('what the engine is told', () => {
  it('takes the default input when nothing is chosen, and leaves the output to the desktop', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    addProInterface(dump);
    dump.defaults({ source: 'alsa_input.pci-0000_00_1f.3.analog-stereo' });
    const list = dump.build();
    const args = engineArguments(undefined, readAudioGraph(list));
    expect(enginePicks(list, 'input', argument(args, '--input-match')!)).toEqual([
      'alsa_input.pci-0000_00_1f.3.analog-stereo capture_FL',
      'alsa_input.pci-0000_00_1f.3.analog-stereo capture_FR',
    ]);
    expect(args).not.toContain('--output-match');
    expect(argument(args, '--block-size')).toBe('256');
  });

  it('takes the best hardware input when the default input is not hardware', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    addProInterface(dump);
    dump.node({
      mediaClass: 'Audio/Source',
      name: 'noise_filter',
      description: 'Noise filter',
      channels: ['MONO'],
      physical: false,
    });
    dump.defaults({ source: 'noise_filter' });
    const list = dump.build();
    const args = engineArguments({}, readAudioGraph(list));
    expect(enginePicks(list, 'input', argument(args, '--input-match')!)[0]).toBe(
      'alsa_input.usb-Acme_Duo-00.pro-input-0 capture_AUX0',
    );
  });

  it('never hands over an empty text, which would match every input', () => {
    const empty = readAudioGraph([]);
    expect(argument(engineArguments(undefined, empty), '--input-match')).toBe(NO_INPUT_MATCH);
    expect(argument(engineArguments(undefined, null), '--input-match')).toBe(NO_INPUT_MATCH);
    expect(NO_INPUT_MATCH.trim()).not.toBe('');
    const dump = new DumpBuilder();
    addLaptop(dump);
    addProInterface(dump);
    addSplitInterface(dump);
    const graph = readAudioGraph(dump.build());
    for (const device of [...graph.inputs, ...graph.outputs]) {
      expect(device.match.trim()).not.toBe('');
    }
  });

  it('hands over the chosen devices and block size', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    addProInterface(dump);
    const list = dump.build();
    const graph = readAudioGraph(list);
    const args = engineArguments(
      {
        input: savedDevice(find(graph.inputs, 'Duo USB')),
        output: savedDevice(find(graph.outputs, 'Built-in Audio')),
        bufferSize: 128,
      },
      graph,
    );
    expect(enginePicks(list, 'input', argument(args, '--input-match')!)[0]).toMatch(/Duo/);
    expect(enginePicks(list, 'output', argument(args, '--output-match')!)[0]).toMatch(/1f\.3/);
    expect(argument(args, '--block-size')).toBe('128');
  });

  it('waits for a chosen device that is unplugged instead of taking another one', () => {
    const before = new DumpBuilder();
    addLaptop(before);
    addProInterface(before);
    const chosen = savedDevice(find(readAudioGraph(before.build()).inputs, 'Duo USB'));

    const without = new DumpBuilder();
    addLaptop(without);
    without.defaults({ source: 'alsa_input.pci-0000_00_1f.3.analog-stereo' });
    const args = engineArguments({ input: chosen }, readAudioGraph(without.build()));
    expect(enginePicks(without.build(), 'input', argument(args, '--input-match')!)).toEqual([]);
    // The same text takes the interface once it is back.
    expect(enginePicks(before.build(), 'input', argument(args, '--input-match')!)).toHaveLength(2);
  });

  it('finds the chosen interface again after its profile changed in the desktop settings', () => {
    const pro = new DumpBuilder();
    addLaptop(pro);
    addProInterface(pro, 'Quad USB', 'usb-Acme_Quad-00');
    const chosen = savedDevice(find(readAudioGraph(pro.build()).inputs, 'Quad USB'));

    const split = new DumpBuilder();
    addLaptop(split);
    addSplitInterface(split);
    const list = split.build();
    const graph = readAudioGraph(list);
    expect(findDevice(graph.inputs, chosen)?.name).toBe('Quad USB');
    const args = engineArguments({ input: chosen }, graph);
    expect(enginePicks(list, 'input', argument(args, '--input-match')!)).toEqual([
      'alsa_input.hw_Quad_0 capture_AUX0',
      'alsa_input.hw_Quad_0 capture_AUX1',
    ]);
  });

  it('tells a running engine the same text as one that starts', () => {
    const dump = new DumpBuilder();
    addLaptop(dump);
    addProInterface(dump);
    const graph = readAudioGraph(dump.build());
    const output = savedDevice(find(graph.outputs, 'Built-in Audio'));
    const told = argument(engineArguments({ output }, graph), '--output-match');
    expect(outputMatchOf({ output }, graph)).toBe(told);
    // Away: its saved text. Nothing chosen: none, which follows the desktop.
    const gone = { inputs: [], outputs: [] };
    expect(outputMatchOf({ output }, gone)).toBe(output.match);
    expect(outputMatchOf({}, graph)).toBe('');
  });

  it('remembers the short name of a screen, which its long name does not tell', () => {
    const screen = { id: 's', name: 'Graphics Audio Pro 3 (SCREEN A)', match: 'Pro 3:' };
    const found = { ...screen, short: 'SCREEN A', channels: 2, isDefault: false } as FoundDevice;
    expect(savedDevice(found)).toEqual({ ...screen, short: 'SCREEN A' });
    expect(audioSettings({ output: savedDevice(found) }).output).toEqual(savedDevice(found));
    // Where the long name says it, there is nothing to remember.
    const plain = { ...found, name: 'Duo USB 3rd Gen', short: 'Duo USB' };
    expect(savedDevice(plain)).toEqual({ id: 's', name: 'Duo USB 3rd Gen', match: 'Pro 3:' });
  });

  it('uses the normal block size when the saved one is not a size the engine offers', () => {
    const args = engineArguments({ bufferSize: 333 }, null);
    expect(argument(args, '--block-size')).toBe('256');
  });
});

describe('names and delay', () => {
  it('shortens a device name for the status bar', () => {
    expect(shortDeviceName('Duo 2i2 3rd Gen')).toBe('Duo 2i2');
    expect(shortDeviceName('Duo 4 (4th Gen)')).toBe('Duo 4');
    expect(shortDeviceName('Built-in Audio')).toBe('Built-in Audio');
    expect(shortDeviceName('USB Audio')).toBe('USB Audio');
    // What stands in brackets goes before a word of the name does.
    expect(shortDeviceName('Screens (same sound on all)')).toBe('Screens');
    const long = shortDeviceName('Raptor Lake High Definition Audio Controller');
    expect(long.length).toBeLessThanOrEqual(24);
    expect('Raptor Lake High Definition Audio Controller'.startsWith(long)).toBe(true);
  });

  it('reads the round trip PipeWire reports for the engine', () => {
    const dump = new DumpBuilder();
    const node = dump.node({
      mediaClass: 'Stream/Input/Audio',
      name: 'KrasiBeats',
      channels: [],
      props: { 'client.api': 'jack' },
    });
    const latency = (direction: string, quanta: number, frames: number) => ({
      direction,
      minQuantum: quanta,
      maxQuantum: quanta,
      minRate: frames,
      maxRate: frames,
      minNs: 0,
      maxNs: 0,
    });
    dump.port(node, 0, 'in_1', 'in', {});
    dump.port(node, 1, 'out_L', 'out', {});
    const list = dump.build() as { info: { props: Record<string, unknown>; params?: unknown } }[];
    for (const object of list) {
      if (object.info.props['port.name'] === 'in_1') {
        object.info.params = { Latency: [latency('Input', 0, 0), latency('Output', 1, 24)] };
      }
      if (object.info.props['port.name'] === 'out_L') {
        object.info.params = { Latency: [latency('Output', 0, 0), latency('Input', 1, 24)] };
      }
    }
    // Two blocks of 256 and 48 frames of the hardware at 48 kHz.
    expect(roundTripMs(list, 256, 48000)).toBeCloseTo((2 * 256 + 48) / 48, 6);
    expect(roundTripMs([], 256, 48000)).toBeUndefined();
  });
});
