import { drag, expect, openApp, test } from './helpers.ts';

const centre = async (loc: import('@playwright/test').Locator): Promise<[number, number]> => {
  const b = await loc.boundingBox();
  if (!b) throw new Error('not on screen');
  return [b.x + b.width / 2, b.y + b.height / 2];
};

test('add an effect from an empty slot, then turn one of its knobs', async ({ page, core }) => {
  await openApp(page, core);
  const strip = page.getByRole('group', { name: 'DOUBLE channel' });
  await strip.getByRole('button', { name: 'Add an effect' }).first().click();
  const menu = page.getByRole('menu', { name: 'Add an effect' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'NOISE GATE',
    'EQ',
    'COMPRESSOR',
    'DELAY',
    'REVERB',
    'LIMITER',
  ]);
  await menu.getByRole('menuitem', { name: 'DELAY' }).click();
  expect((await core.waitFor('effect.add')).args).toEqual({ target: 't3', type: 'delay' });
  await expect(strip.getByRole('button', { name: 'DELAY: open the editor' })).toBeVisible();

  const editor = page.getByRole('dialog', { name: 'DELAY on DOUBLE' });
  await expect(editor).toBeVisible();
  const time = editor.getByRole('slider', { name: 'TIME' });
  await expect(time).toHaveAttribute('aria-valuetext', '375 ms');
  const at = await centre(time);
  await drag(page, at, [at[0], at[1] - 40], 8);
  const set = await core.waitFor('effect.set');
  const effectId = core.song.tracks
    .find((t) => t.id === 't3')
    ?.effects.find((e) => e.type === 'delay')?.id;
  expect(set.args.target).toBe('t3');
  expect(set.args.effectId).toBe(effectId);
  expect(Object.keys(set.args.params)).toEqual(['time']);
  expect(set.args.params.time).toBeGreaterThan(375);
  expect(core.edits().filter((c) => c.name === 'effect.set')).toHaveLength(1);

  await editor.getByRole('button', { name: 'DELAY on' }).click();
  expect((await core.waitFor('effect.toggle')).args).toEqual({ target: 't3', effectId, on: false });
  await editor.getByRole('button', { name: /remove/i }).click();
  expect((await core.waitFor('effect.remove')).args).toEqual({ target: 't3', effectId });
  await expect(editor).toHaveCount(0);
});

test('a full strip has no empty slot; its editor adds an effect after the open one', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const strip = page.getByRole('group', { name: 'RHYTHM channel' });
  await expect(strip.getByRole('button', { name: 'Add an effect' })).toHaveCount(0);
  await strip.getByRole('button', { name: 'NOISE GATE: open the editor' }).click();
  await page.getByRole('button', { name: 'Add an effect after this one' }).click();
  await page
    .getByRole('menu', { name: 'Add an effect' })
    .getByRole('menuitem', { name: 'DELAY' })
    .click();
  expect((await core.waitFor('effect.add')).args).toEqual({
    target: 't1',
    type: 'delay',
    index: 1,
  });
  await expect(page.getByRole('dialog', { name: 'DELAY on RHYTHM' })).toBeVisible();
  const types = core.song.tracks.find((t) => t.id === 't1')?.effects.map((e) => e.type);
  expect(types).toEqual(['gate', 'delay', 'eq', 'compressor']);
});

test('fader, pan and master send one command each on release', async ({ page, core }) => {
  await openApp(page, core);
  const strip = page.getByRole('group', { name: 'LEAD channel' });
  const thumb = strip.locator('.thumb');
  const at = await centre(thumb);
  await drag(page, at, [at[0], at[1] + 25], 6);
  const vol = await core.waitFor('track.setVolume');
  expect(vol.args.trackId).toBe('t24');
  expect(vol.args.db).toBeLessThan(-4);
  expect(Math.round(vol.args.db * 10) / 10).toBe(vol.args.db);
  expect(core.edits().filter((c) => c.name === 'track.setVolume')).toHaveLength(1);

  const pan = strip.getByRole('slider', { name: 'PAN' });
  const p = await centre(pan);
  await drag(page, p, [p[0], p[1] - 40], 6);
  const panCmd = await core.waitFor('track.setPan');
  expect(panCmd.args.trackId).toBe('t24');
  expect(panCmd.args.pan).toBeCloseTo(0.5, 1);

  const master = page.getByRole('group', { name: 'MASTER channel' });
  await master.getByRole('slider', { name: 'MASTER volume' }).dblclick();
  expect((await core.waitFor('bus.setVolume')).args).toEqual({ bus: 'master', db: 0 });
});

test('a knob also turns when it is dragged sideways: right is more, left is less', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const strip = page.getByRole('group', { name: 'LEAD channel' });
  const pan = strip.getByRole('slider', { name: 'PAN' });
  await expect(pan).toHaveAttribute('aria-valuetext', 'C');
  const p = await centre(pan);
  await drag(page, p, [p[0] + 40, p[1]], 6);
  const right = await core.waitFor('track.setPan');
  expect(right.args.trackId).toBe('t24');
  expect(right.args.pan).toBeCloseTo(0.5, 1);
  await expect(pan).toHaveAttribute('aria-valuetext', 'R50');

  await drag(page, p, [p[0] - 80, p[1]], 6);
  const left = await core.waitFor('track.setPan', 2);
  expect(left.args.pan).toBeCloseTo(-0.5, 1);
  expect(core.edits().filter((c) => c.name === 'track.setPan')).toHaveLength(2);
});

test('mute and solo buttons on a strip', async ({ page, core }) => {
  await openApp(page, core);
  const strip = page.getByRole('group', { name: 'DRUMS channel' });
  await strip.getByRole('button', { name: 'Mute DRUMS' }).click();
  expect((await core.waitFor('track.mute')).args).toEqual({ trackId: 't5', on: true });
  await expect(strip.getByRole('button', { name: 'Mute DRUMS' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await strip.getByRole('button', { name: 'Solo DRUMS' }).click();
  expect((await core.waitFor('track.solo')).args).toEqual({ trackId: 't5', on: true });
});

test('a refused command shows its message and the fader goes back', async ({ page, core }) => {
  await openApp(page, core);
  core.failNext('track.setVolume', 'The engine said no');
  const strip = page.getByRole('group', { name: 'RHYTHM channel' });
  const slider = strip.getByRole('slider', { name: 'RHYTHM volume' });
  const before = await slider.getAttribute('aria-valuenow');
  const at = await centre(strip.locator('.thumb'));
  await drag(page, at, [at[0], at[1] + 30], 6);
  await core.waitFor('track.setVolume');
  await expect(page.locator('.toast')).toContainText('The engine said no');
  await expect(slider).toHaveAttribute('aria-valuenow', before ?? '', { timeout: 4000 });
});

test('the input menu offers no IN 1+2 · STEREO; a song that has it plays as IN 1', async ({
  page,
  core,
}) => {
  const vocals = core.song.tracks.find((t) => t.name === 'VOCALS');
  if (!vocals) throw new Error('no VOCALS');
  // An old song, with its armed vocal track on both inputs.
  (core.song.session.tracks[vocals.id] as { input: string }).input = 'in12';
  await openApp(page, core);
  const rhythm = page.getByRole('combobox', { name: 'RHYTHM input' });
  await expect(rhythm.locator('option')).toHaveText([
    'IN 1 · GUITAR',
    'IN 2 · VOCAL',
    'NO INPUT',
    'REMOVE TRACK',
  ]);
  const legacy = page.getByRole('combobox', { name: 'VOCALS input' });
  await expect(legacy).toHaveValue('in12');
  await expect(legacy.locator('option')).toHaveText([
    'IN 1+2 · PLAYS AS IN 1',
    'IN 1 · GUITAR',
    'IN 2 · VOCAL',
    'NO INPUT',
    'REMOVE TRACK',
  ]);
  // The top bar names the armed track on IN 1 only.
  await expect(page.locator('.topbar')).toContainText('IN 1 · VOCALS');
  await expect(page.locator('.topbar')).toContainText('IN 2 · Vocal');
  expect(core.edits()).toEqual([]);
});

test.describe('the sound follows a control while it is held (mix.preview)', () => {
  const previews = (core: { commands: { name: string; args: Record<string, any> }[] }) =>
    core.commands.filter((c) => c.name === 'mix.preview');

  test('a fader sends previews while it is dragged, then one command, then lets go', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const strip = page.getByRole('group', { name: 'LEAD channel' });
    const at = await centre(strip.locator('.thumb'));
    await page.mouse.move(at[0], at[1]);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(at[0], at[1] + i * 5);
      await page.waitForTimeout(45);
    }
    // Still held: the engine already plays the new level, the song is untouched.
    await expect.poll(() => previews(core).length).toBeGreaterThanOrEqual(3);
    const held = previews(core);
    expect(held.every((c) => c.args.target === 't24' && typeof c.args.volume === 'number')).toBe(
      true,
    );
    expect(held.at(-1)!.args.volume).toBeLessThan(held[0]!.args.volume);
    expect(core.edits()).toEqual([]);

    await page.mouse.up();
    const vol = await core.waitFor('track.setVolume');
    await expect.poll(() => previews(core).at(-1)?.args).toEqual({ target: 't24', clear: true });
    // The command of the release comes after every preview and before the letting go.
    const names = core.commands.map((c) =>
      c.name === 'mix.preview' && c.args.clear ? 'clear' : c.name,
    );
    const commit = names.indexOf('track.setVolume');
    expect(names.lastIndexOf('mix.preview')).toBeLessThan(commit);
    expect(names.indexOf('clear')).toBeGreaterThan(commit);
    expect(core.edits().filter((c) => c.name === 'track.setVolume')).toHaveLength(1);
    // What was heard last is what was committed, or the step before it: never something else.
    const heard = previews(core)
      .filter((c) => !c.args.clear)
      .at(-1)!.args.volume;
    expect(Math.abs(heard - vol.args.db)).toBeLessThan(3);
  });

  test('pan previews as pan, the reverb knob as send, the master fader as the master volume', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const strip = page.getByRole('group', { name: 'LEAD channel' });
    const slow = async (from: [number, number], dy: number) => {
      await page.mouse.move(from[0], from[1]);
      await page.mouse.down();
      for (let i = 1; i <= 4; i++) {
        await page.mouse.move(from[0], from[1] + (dy * i) / 4);
        await page.waitForTimeout(45);
      }
      await page.mouse.up();
    };
    await slow(await centre(strip.getByRole('slider', { name: 'PAN' })), -40);
    const pan = await core.waitFor('track.setPan');
    await slow(await centre(strip.getByRole('slider', { name: 'REVERB' })), -60);
    await core.waitFor('track.setSend');
    const master = page.getByRole('group', { name: 'MASTER channel' });
    await slow(await centre(master.locator('.thumb')), 20);
    await core.waitFor('bus.setVolume');

    const values = previews(core).filter((c) => !c.args.clear);
    const pans = values.filter((c) => 'pan' in c.args);
    expect(pans.length).toBeGreaterThan(0);
    expect(pans.every((c) => c.args.target === 't24')).toBe(true);
    expect(pans.at(-1)!.args.pan).toBeCloseTo(pan.args.pan, 1);
    const sends = values.filter((c) => 'send' in c.args);
    expect(sends.length).toBeGreaterThan(0);
    expect(sends.at(-1)!.args.send).toBeGreaterThan(-60);
    const masters = values.filter((c) => c.args.target === 'master');
    expect(masters.length).toBeGreaterThan(0);
    expect(masters.every((c) => typeof c.args.volume === 'number')).toBe(true);
    await expect
      .poll(() =>
        previews(core)
          .filter((c) => c.args.clear)
          .map((c) => c.args.target),
      )
      .toEqual(['t24', 't24', 'master']);
  });

  test('the volume readout on a track header previews too', async ({ page, core }) => {
    await openApp(page, core);
    const at = await centre(page.locator('.hdb').first());
    await page.mouse.move(at[0], at[1]);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) {
      await page.mouse.move(at[0], at[1] - i * 8);
      await page.waitForTimeout(45);
    }
    await expect.poll(() => previews(core).length).toBeGreaterThanOrEqual(2);
    expect(previews(core)[0]!.args.target).toBe('t1');
    await page.mouse.up();
    await core.waitFor('track.setVolume');
    await expect.poll(() => previews(core).at(-1)?.args).toEqual({ target: 't1', clear: true });
  });

  test('a fast drag does not flood the core: previews are spaced out', async ({ page, core }) => {
    await openApp(page, core);
    const strip = page.getByRole('group', { name: 'LEAD channel' });
    const at = await centre(strip.locator('.thumb'));
    const t0 = Date.now();
    await drag(page, at, [at[0], at[1] + 60], 60);
    const took = Date.now() - t0;
    await core.waitFor('track.setVolume');
    const sent = previews(core).filter((c) => !c.args.clear).length;
    // At most one every 30 ms (and one to start with), however many moves the mouse made. A fixed
    // limit would only measure the computer: a slow one needs longer for the drag.
    expect(sent).toBeLessThanOrEqual(Math.ceil(took / 30) + 2);
  });

  test('a refused release still lets go, so the engine goes back to the song', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    core.failNext('track.setVolume', 'The engine said no');
    const strip = page.getByRole('group', { name: 'RHYTHM channel' });
    const at = await centre(strip.locator('.thumb'));
    await drag(page, at, [at[0], at[1] + 30], 6);
    await core.waitFor('track.setVolume');
    await expect(page.locator('.toast')).toContainText('The engine said no');
    await expect.poll(() => previews(core).at(-1)?.args).toEqual({ target: 't1', clear: true });
  });

  test('a drag that ends where it began sends no command and lets go', async ({ page, core }) => {
    await openApp(page, core);
    const strip = page.getByRole('group', { name: 'LEAD channel' });
    const at = await centre(strip.locator('.thumb'));
    await page.mouse.move(at[0], at[1]);
    await page.mouse.down();
    await page.mouse.move(at[0], at[1] + 30, { steps: 4 });
    await page.waitForTimeout(60);
    await page.mouse.move(at[0], at[1], { steps: 4 });
    await page.waitForTimeout(60);
    await page.mouse.up();
    await expect.poll(() => previews(core).at(-1)?.args).toEqual({ target: 't24', clear: true });
    expect(core.edits()).toEqual([]);
  });
});

test.describe('a core from before mix.preview', () => {
  test.use({ coreOptions: { noPreview: true } });
  test('refuses the previews: no error is shown and the release still works', async ({
    page,
    core,
  }) => {
    await openApp(page, core);
    const strip = page.getByRole('group', { name: 'LEAD channel' });
    const at = await centre(strip.locator('.thumb'));
    await page.mouse.move(at[0], at[1]);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) {
      await page.mouse.move(at[0], at[1] + i * 6);
      await page.waitForTimeout(45);
    }
    await page.mouse.up();
    const vol = await core.waitFor('track.setVolume');
    expect(vol.args.trackId).toBe('t24');
    await page.waitForTimeout(300);
    await expect(page.locator('.toast')).toHaveCount(0);
  });
});
