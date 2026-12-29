import { describe, expect, it } from 'vitest';
import type { DevicesReply, ListedDevice } from '../../../core/src/audio/device-service.ts';
import {
  AUTOMATIC,
  blockSizes,
  changeOf,
  deviceRows,
  deviceWords,
  onlyMoves,
  outputRows,
  outputWords,
  pickOf,
} from './audio-panel.ts';

const device = (id: string, name: string, more: Partial<ListedDevice> = {}): ListedDevice => {
  return { id, name, short: name, channels: 2, isDefault: false, ...more };
};
const BOX = device('box', 'Acme Box', { isDefault: true });
const MIC = device('mic', 'Webcam', { channels: 1 });

const reply = (change: Partial<DevicesReply> = {}): DevicesReply => ({
  inputs: [BOX, MIC],
  outputs: [BOX],
  input: null,
  output: null,
  bufferSize: 256,
  inUse: { input: 'Acme Box', output: 'Acme Box' },
  canRestart: true,
  canMove: true,
  ...change,
});

describe('the device in the status bar', () => {
  const words = (connected: boolean, deviceOk: boolean, device?: string) => {
    const { name, state, warn } = deviceWords({ connected, deviceOk, device });
    return `${name}|${state}${warn ? '|warn' : ''}`;
  };

  it('is named with how it is', () => {
    expect(words(true, true, 'Acme Box')).toBe('ACME BOX|OK');
    expect(words(true, false, 'Acme Box')).toBe('ACME BOX|UNPLUGGED|warn');
    expect(words(true, false)).toBe('NO INPUT DEVICE||warn');
    // A core from before the names says only that there is one.
    expect(words(true, true)).toBe('INPUT|OK');
  });

  it('is not called unplugged when it is the sound engine that is away', () => {
    expect(words(false, false, 'Acme Box')).toBe('ACME BOX|');
    expect(words(false, false)).toBe('AUDIO DEVICES|');
  });
});

describe('the output in the status bar', () => {
  const words = (connected: boolean, outputOk?: boolean, output?: string, going?: string) => {
    const { name, state, warn } = outputWords({ connected, outputOk, output }, going ?? null);
    return `${name}|${state}${warn ? '|warn' : ''}`;
  };

  it('is named, and says when the sound goes nowhere', () => {
    expect(words(true, true, 'Living room TV')).toBe('LIVING ROOM TV|');
    expect(words(true, false, 'Living room TV')).toBe('LIVING ROOM TV|NOT CONNECTED|warn');
    expect(words(true, false)).toBe('NO OUTPUT||warn');
  });

  it('is no alarm while nobody knows: before the engine has looked, or without it', () => {
    expect(words(true, undefined, 'Living room TV')).toBe('LIVING ROOM TV|');
    expect(words(true)).toBe('OUTPUT|');
    expect(words(false, undefined, 'Living room TV')).toBe('LIVING ROOM TV|');
  });

  it('is the one that was clicked from the click on', () => {
    expect(words(true, false, 'Living room TV', 'Acme Box')).toBe('ACME BOX|…');
  });
});

describe('the rows of the OUT menu', () => {
  const tv = device('tv', 'Living room TV', { isDefault: true });

  it('stand by their short names, so that none moves when another one comes or is the default', () => {
    const screen = device('hdmi', 'Graphics card (L24)', { short: 'L24' });
    const outputs = [tv, screen, device('box', 'Acme Box')];
    expect(outputRows(reply({ outputs, output: 'box' }))).toEqual([
      { id: 'box', name: 'Acme Box', line: '', chosen: true },
      { id: 'hdmi', name: 'L24', line: '', chosen: false },
      { id: 'tv', name: 'Living room TV', line: '', chosen: false },
      { id: null, name: 'Automatic', line: 'as your desktop: Living room TV', chosen: false },
    ]);
  });

  it('say which one is away, and which cannot be told from another', () => {
    const outputs = [device('box', 'Acme Box', { twin: true }), { ...tv, missing: true as const }];
    const rows = outputRows(reply({ outputs, output: 'tv' }));
    expect(rows.map((r) => r.line).slice(0, 2)).toEqual(['same name as another', 'not connected']);
  });

  it('have AUTOMATIC ticked while nothing is chosen, also with no device at all', () => {
    const rows = outputRows(reply({ outputs: [], output: null }));
    expect(rows).toEqual([{ id: null, name: 'Automatic', line: 'as your desktop', chosen: true }]);
  });
});

describe('a change that the song plays through', () => {
  it('is another output alone, where the engine can take its sound there', () => {
    expect(onlyMoves(reply(), { output: 'tv' })).toBe(true);
    expect(onlyMoves(reply(), { output: null })).toBe(true);
    expect(onlyMoves(reply({ canMove: false }), { output: 'tv' })).toBe(false);
    expect(onlyMoves(reply(), { output: 'tv', bufferSize: 64 })).toBe(false);
    expect(onlyMoves(reply(), { output: 'tv', input: null })).toBe(false);
    expect(onlyMoves(reply(), {})).toBe(false);
  });
});

describe('the rows of a list', () => {
  it('AUTOMATIC comes first and says what it takes', () => {
    expect(deviceRows([BOX, MIC], null, 'Acme Box')).toEqual([
      { key: AUTOMATIC, name: 'AUTOMATIC', line: 'as your desktop: Acme Box', on: true },
      { key: 'box', name: 'Acme Box', line: '2 channels', on: true },
      { key: 'mic', name: 'Webcam', line: '1 channel', on: true },
    ]);
  });

  it('AUTOMATIC names the default also while another one is chosen, and what is no hardware', () => {
    expect(deviceRows([BOX, MIC], 'mic', 'Webcam')[0]!.line).toBe('as your desktop: Acme Box');
    // The desktop plays through something that is no device of its own, so it is not in the list.
    expect(deviceRows([MIC], null, 'Everywhere')[0]!.line).toBe('as your desktop: Everywhere');
    expect(deviceRows([MIC], 'mic', 'Webcam')[0]!.line).toBe('as your desktop');
    expect(deviceRows([], null, undefined)[0]!.line).toBe('no device found');
  });

  it('a device that is away, or has a double, says so', () => {
    const away: ListedDevice = { ...MIC, channels: 0, missing: true };
    expect(deviceRows([away], 'mic', undefined)[1]!.line).toBe('not connected');
    const twin: ListedDevice = { ...MIC, twin: true };
    expect(deviceRows([twin], null, undefined)[1]!.line).toBe('same name as another: unplug one');
  });
});

describe('block sizes', () => {
  it('each with what one block takes', () => {
    expect(blockSizes(48_000).map((s) => `${s.size} ${s.ms}`)).toEqual([
      '64 1.3 ms',
      '128 2.7 ms',
      '256 5.3 ms',
      '512 10.7 ms',
      '1024 21.3 ms',
    ]);
    expect(blockSizes(96_000)[2]!.ms).toBe('2.7 ms');
  });
});

describe('what the lists show as chosen', () => {
  it('the pick while its device is there, else what is saved', () => {
    expect(pickOf(reply(), {}, 'input')).toBe(AUTOMATIC);
    expect(pickOf(reply({ input: 'mic' }), {}, 'input')).toBe('mic');
    expect(pickOf(reply(), { input: 'mic' }, 'input')).toBe('mic');
    expect(pickOf(reply({ input: 'mic' }), { input: AUTOMATIC }, 'input')).toBe(AUTOMATIC);
    expect(pickOf(reply({ inputs: [BOX] }), { input: 'mic' }, 'input')).toBe(AUTOMATIC);
  });
});

describe('what is sent', () => {
  it('only what differs from what is in use, AUTOMATIC as null', () => {
    expect(changeOf(reply(), {})).toEqual({});
    expect(changeOf(reply(), { input: AUTOMATIC, bufferSize: 256 })).toEqual({});
    expect(changeOf(reply(), { input: 'mic', bufferSize: 128 })).toEqual({
      input: 'mic',
      bufferSize: 128,
    });
    expect(changeOf(reply({ input: 'mic' }), { input: AUTOMATIC })).toEqual({ input: null });
  });

  it('nothing for a device that went away since it was picked', () => {
    expect(changeOf(reply({ inputs: [BOX] }), { input: 'mic', bufferSize: 64 })).toEqual({
      bufferSize: 64,
    });
  });
});
