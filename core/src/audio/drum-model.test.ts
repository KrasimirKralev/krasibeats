import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drumModelPath, fetchDrumModel, hasDrumModel, tensorsOf } from './drum-model.ts';
import { madeUpBeatWeights, madeUpWeights, weightsFile } from './fixtures/made-up-net.ts';

const FILE = Buffer.from('all the numbers of a drum reader');
const SOURCE = {
  url: 'https://example.org/weights',
  bytes: FILE.length,
  sha256: createHash('sha256').update(FILE).digest('hex'),
};
const answers = (body: Buffer | null, status = 200) =>
  vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(body && Uint8Array.from(body), { status })),
  );

describe('fetchDrumModel', () => {
  let configDir = '';
  let path = '';
  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'kb-drum-model-'));
    path = drumModelPath(configDir);
  });
  afterEach(() => rm(configDir, { recursive: true, force: true }));
  const left = () => readdir(dirname(path)).catch(() => []);

  it('downloads the file once', async () => {
    const get = answers(FILE);
    await fetchDrumModel(path, SOURCE, { get });
    await fetchDrumModel(path, SOURCE, { get });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]![0]).toBe(SOURCE.url);
    expect(await readFile(path)).toEqual(FILE);
    expect(await left()).toEqual(['adtof.pth']);
  });

  it('downloads it again when the one that is here was damaged', async () => {
    await fetchDrumModel(path, SOURCE, { get: answers(FILE) });
    await writeFile(path, FILE.subarray(3));
    expect(await hasDrumModel(path, SOURCE)).toBe(false);
    await fetchDrumModel(path, SOURCE, { get: answers(FILE) });
    expect(await hasDrumModel(path, SOURCE)).toBe(true);
  });

  it('never keeps another file', async () => {
    const other = Buffer.from(FILE).fill('x', 0, 1);
    await expect(fetchDrumModel(path, SOURCE, { get: answers(other) })).rejects.toThrow(
      'is not the known one',
    );
    expect(await left()).toEqual([]);
  });

  it.each([
    ['the server refuses', answers(null, 404)],
    ['there is no network', vi.fn<typeof fetch>(() => Promise.reject(new TypeError('failed')))],
  ])('says what to do when %s', async (_, get) => {
    await expect(fetchDrumModel(path, SOURCE, { get })).rejects.toThrow('check the internet');
  });

  /** A server that never answers. */
  const silent = () =>
    vi.fn<typeof fetch>(
      (_, init) =>
        new Promise((__, reject) => {
          const { signal } = init!;
          signal!.addEventListener('abort', () => reject(signal!.reason as Error));
        }),
    );

  it('waits for a server as long as the file is worth it', async () => {
    const short = { ...SOURCE, limitMs: 20 };
    await expect(fetchDrumModel(path, short, { get: silent() })).rejects.toThrow('check the');
  });

  it('is stopped at once, and keeps nothing', async () => {
    const stop = new AbortController();
    const never = silent();
    const fetching = fetchDrumModel(path, SOURCE, { get: never, signal: stop.signal });
    const refused = expect(fetching).rejects.toThrow('stopped by the player');
    await vi.waitFor(() => expect(never).toHaveBeenCalled());
    stop.abort(new Error('stopped by the player'));
    await refused;
    expect(await left()).toEqual([]);
  });

  it('says so when the disk takes no file', async () => {
    await writeFile(join(configDir, 'drum-reader'), 'a file where the folder should be');
    const get = answers(FILE);
    await expect(fetchDrumModel(path, SOURCE, { get })).rejects.toThrow('free some space');
  });
});

describe('tensorsOf', () => {
  it('finds every tensor by its number', () => {
    const tensor = tensorsOf(weightsFile());
    for (const [index, length] of [
      [0, 288],
      [1, 32],
      [24, 180 * 640],
      [49, 5],
    ] as const) {
      expect(tensor(index, length)).toEqual(madeUpWeights(index, length));
    }
  });

  it('reads numbers of four bytes too, and leaves out what is not asked for', () => {
    const file = weightsFile(madeUpBeatWeights, [6, undefined, 3], 4);
    const tensor = tensorsOf(file, 4);
    const rounded = (index: number, length: number) =>
      Float64Array.from(Float32Array.from(madeUpBeatWeights(index, length)));
    expect(tensor(0, 6)).toEqual(rounded(0, 6));
    expect(tensor(2, 3)).toEqual(rounded(2, 3));
    expect(() => tensor(2, 4)).toThrow('has 12 bytes, not 16');
  });

  it('refuses a tensor of another size, one that is not there and what is no such file', () => {
    const tensor = tensorsOf(weightsFile());
    expect(() => tensor(49, 6)).toThrow('has 40 bytes, not 48');
    expect(() => tensor(50, 1)).toThrow('has undefined bytes');
    expect(() => tensorsOf(Buffer.from('nothing'))).toThrow('not a zip');
  });
});
