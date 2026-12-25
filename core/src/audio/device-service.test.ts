import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempDir, waitFor } from '../../test/helpers.ts';
import { systemAudioHost } from './device-service.ts';

let nodes: string;
let stop = () => {};

afterEach(async () => {
  stop();
  await rm(nodes, { recursive: true, force: true });
});

describe('the sound cards of this computer', () => {
  it('are heard as they come and go, and not for the MIDI that a program plays', async () => {
    nodes = await makeTempDir('nodes');
    let heard = 0;
    stop = systemAudioHost({}, nodes).watchCards!(() => {
      heard += 1;
    });
    for (let i = 0; i < 20; i++) await writeFile(join(nodes, 'seq'), 'note');
    await writeFile(join(nodes, 'midiC1D0'), 'note');
    // A folder stands for the node of a card: it comes and goes with one event each.
    await mkdir(join(nodes, 'controlC1'));
    await waitFor(() => heard > 0);
    const came = heard;
    await rm(join(nodes, 'controlC1'), { recursive: true });
    await waitFor(() => heard > came);
    expect([came, heard]).toEqual([1, 2]);
  });
});
