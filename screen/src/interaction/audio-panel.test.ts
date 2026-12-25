import { describe, expect, it } from 'vitest';
import type { DevicesReply, ListedDevice } from '../../../core/src/audio/device-service.ts';
import { AUTOMATIC, blockSizes, changeOf, deviceRows, deviceWords, pickOf } from './audio-panel.ts';

const BOX: ListedDevice = { id: 'box', name: 'Acme Box', channels: 2, isDefault: true };
const MIC: ListedDevice = { id: 'mic', name: 'Webcam', channels: 1, isDefault: false };

const reply = (change: Partial<DevicesReply> = {}): DevicesReply => ({
  inputs: [BOX, MIC],
  outputs: [BOX],
  input: null,
  output: null,
  bufferSize: 256,
  inUse: { input: 'Acme Box', output: 'Acme Box' },
  canRestart: true,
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
