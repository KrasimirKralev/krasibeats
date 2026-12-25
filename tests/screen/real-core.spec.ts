// The screen against the real core (fake engine): the contract, end to end, through the UI.
import type { Song } from '../../core/src/model/types.ts';
import { expect, type Page } from '@playwright/test';
import { drag } from './helpers.ts';
import { test, type RealCore } from './real-core.ts';

// One core for the file: the tests take turns on it.
test.describe.configure({ mode: 'serial' });

let page: Page;
const song = async (real: RealCore) => (await real.cmd<{ song: Song }>('song.get')).song;

test.beforeAll(async ({ browser, real }) => {
  test.skip(!real, 'no real core: set KB_REAL_CORE_CONFIG or add core/src/main.ts');
  if (!real) return;
  await real.cmd('song.new', { name: 'Screen Smoke' });
  page = await browser.newPage();
  await page.addInitScript(() => localStorage.clear());
  await page.goto(`${real.url}/#t=${real.token}`);
  await expect(page.locator('.songname')).toContainText('SCREEN SMOKE');
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
});

test.afterAll(async () => {
  await page?.close();
});

test('add an audio and a drum track from the corner', async ({ real }) => {
  if (!real) return;
  const before = (await song(real)).tracks.length;
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await page.getByRole('button', { name: 'Add a drum track' }).click();
  await expect(page.locator('.hd')).toHaveCount(before + 2);
  const tracks = (await song(real)).tracks;
  expect(tracks.slice(-2).map((t) => t.kind)).toEqual(['audio', 'drums']);
});

test('drag the drum track by its name to the top', async ({ real }) => {
  if (!real) return;
  const tracks = (await song(real)).tracks;
  const drums = tracks[tracks.length - 1];
  const name = await page.locator('.hd').last().locator('.hname').boundingBox();
  const head = await page.locator('.headcol').boundingBox();
  if (!name || !head || !drums) throw new Error('no header');
  await drag(page, [name.x + 20, name.y + 8], [name.x + 20, head.y + 4], 12);
  await expect.poll(async () => (await song(real)).tracks[0]?.id).toBe(drums.id);
  await expect(page.locator('.hd').first().locator('.hname')).toHaveText(drums.name);
});

test('double-click the empty drum lane, then add, re-velocity and remove a hit', async ({
  real,
}) => {
  if (!real) return;
  const lanes = await page.locator('.lanes').boundingBox();
  if (!lanes) throw new Error('no lanes');
  await page.mouse.dblclick(lanes.x + 40, lanes.y + 42);
  await expect(page.locator('.drums')).toBeVisible();
  const clip = (await song(real)).tracks[0]?.clips[0];
  expect(clip?.kind).toBe('drums');
  expect(clip?.length).toBe(16);

  const cell = page.locator('.drums [data-drum="snare"][data-col="4"]');
  await cell.click();
  await expect(cell).toHaveAttribute('data-velocity', '100');
  const note = async () => {
    const c = (await song(real)).tracks[0]?.clips[0];
    return c?.kind === 'drums' ? c.notes.find((n) => n.drum === 'snare') : undefined;
  };
  expect((await note())?.beat).toBe(1);
  const box = await cell.boundingBox();
  if (!box) throw new Error('no cell');
  await drag(
    page,
    [box.x + box.width / 2, box.y + box.height / 2],
    [box.x + box.width / 2, box.y + box.height / 2 + 20],
    5,
  );
  await expect.poll(async () => (await note())?.velocity).toBe(80);
  await cell.click();
  await expect.poll(async () => (await note()) === undefined).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.mixer')).toBeVisible();
});

/** A stepped drag that lets go only once the screen shows the dragged result. */
async function dragUntil(
  from: [number, number],
  to: [number, number],
  shown: () => Promise<boolean>,
) {
  await page.mouse.move(...from);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / 10,
      from[1] + ((to[1] - from[1]) * i) / 10,
    );
  }
  await expect.poll(shown).toBe(true);
  await page.mouse.up();
}

test('move the drum clip by its top bar and trim its end', async ({ real }) => {
  if (!real) return;
  const clipEl = page.locator('.clip').first();
  await expect.poll(async () => (await song(real)).tracks[0]?.clips[0]?.start).toBe(0);
  const box = await clipEl.boundingBox();
  if (!box) throw new Error('no clip');
  const pxPerBeat = box.width / 16;
  const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 2;
  const y = box.y + 12;
  await dragUntil(
    [box.x + box.width / 2, y],
    [box.x + box.width / 2 + 4 * pxPerBeat, y],
    async () => near((await clipEl.boundingBox())?.x, box.x + 4 * pxPerBeat),
  );
  await expect.poll(async () => (await song(real)).tracks[0]?.clips[0]?.start).toBe(4);
  const moved = await clipEl.boundingBox();
  if (!moved) throw new Error('no clip');
  const edge = moved.x + moved.width - 4;
  await dragUntil([edge, moved.y + 50], [edge - 4 * pxPerBeat, moved.y + 50], async () =>
    near((await clipEl.boundingBox())?.width, moved.width - 4 * pxPerBeat),
  );
  await expect.poll(async () => (await song(real)).tracks[0]?.clips[0]?.length).toBe(12);
});

test('add an effect and turn a knob; the fader sets the level; undo and redo', async ({ real }) => {
  if (!real) return;
  const audio = (await song(real)).tracks.find((t) => t.kind === 'audio');
  if (!audio) throw new Error('no audio track');
  const strip = page.getByRole('group', { name: `${audio.name} channel` });
  await strip.getByRole('button', { name: 'Add an effect' }).first().click();
  await page.getByRole('menuitem', { name: 'DELAY' }).click();
  const editor = page.getByRole('dialog', { name: `DELAY on ${audio.name}` });
  const knob = await editor.getByRole('slider', { name: 'MIX' }).boundingBox();
  if (!knob) throw new Error('no knob');
  await drag(
    page,
    [knob.x + knob.width / 2, knob.y + 20],
    [knob.x + knob.width / 2, knob.y - 20],
    6,
  );
  const delay = async () =>
    (await song(real)).tracks
      .find((t) => t.id === audio.id)
      ?.effects.find((e) => e.type === 'delay');
  await expect.poll(async () => (await delay())?.params.mix).toBeGreaterThan(25);
  await page.keyboard.press('Escape');

  const thumb = await strip.locator('.thumb').boundingBox();
  if (!thumb) throw new Error('no thumb');
  const volume = async () => (await song(real)).tracks.find((t) => t.id === audio.id)?.volume;
  const v0 = await volume();
  await drag(
    page,
    [thumb.x + thumb.width / 2, thumb.y + 10],
    [thumb.x + thumb.width / 2, thumb.y + 40],
    6,
  );
  await expect.poll(volume).not.toBe(v0);
  await page.keyboard.press('Control+z');
  await expect.poll(volume).toBe(v0);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(volume).not.toBe(v0);
});

test('Space plays and stops the fake engine; the song menu renames', async ({ real }) => {
  if (!real) return;
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Space');
  await expect(page.locator('.t-play')).toHaveText('■ STOP');
  await page.keyboard.press('Space');
  await expect(page.locator('.t-play')).toHaveText('▶ PLAY');
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Song name' }).fill('Smoke Renamed');
  await page.getByRole('textbox', { name: 'Song name' }).press('Enter');
  await expect(page.locator('.songname')).toContainText('SMOKE RENAMED');
  expect((await song(real)).name).toBe('Smoke Renamed');
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
});

test('the SAVED badge comes back after a session change (mute) and after an edit', async ({
  real,
}) => {
  if (!real) return;
  const audio = (await song(real)).tracks.find((t) => t.kind === 'audio');
  if (!audio) throw new Error('no audio track');
  const strip = page.getByRole('group', { name: `${audio.name} channel` });
  await strip.getByRole('button', { name: `Mute ${audio.name}` }).click();
  await expect.poll(async () => (await song(real)).session.tracks[audio.id]?.mute).toBe(true);
  await expect(page.locator('.t-saved')).toHaveText('SAVED', { timeout: 8000 });
  await strip.getByRole('button', { name: `Mute ${audio.name}` }).click();
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Song name' }).fill('Smoke Saved');
  await page.getByRole('textbox', { name: 'Song name' }).press('Enter');
  await expect(page.locator('.t-saved')).toHaveText('SAVED', { timeout: 8000 });
});

test('a message to the agent ends in a reply or a visible error, never a stuck turn', async ({
  real,
}) => {
  if (!real) return;
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await agent.getByRole('textbox', { name: 'Tell the agent' }).fill('what is on bar 1?');
  await agent.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
  await expect(agent.locator('.ain .send')).toHaveText('Send', { timeout: 15_000 });
  // The test core's agent is /bin/false: its error must stay visible after the closing `done`.
  await expect(agent.locator('.ai').last()).toContainText(/\S/);
  await expect(agent.locator('.ai').last().locator('.err')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('REMOVE TRACK removes the track; Ctrl+Z brings it back with its input', async ({ real }) => {
  if (!real) return;
  const before = (await song(real)).tracks;
  const last = before[before.length - 1];
  if (!last) throw new Error('no track');
  const input = (await song(real)).session.tracks[last.id]?.input;
  await page.getByRole('combobox', { name: `${last.name} input` }).selectOption({
    label: 'REMOVE TRACK',
  });
  await expect(page.locator('.hd')).toHaveCount(before.length - 1);
  expect((await song(real)).tracks.map((t) => t.id)).not.toContain(last.id);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.hd')).toHaveCount(before.length);
  const back = await song(real);
  expect(back.tracks.map((t) => t.id)).toContain(last.id);
  expect(back.session.tracks[last.id]?.input).toBe(input);
  await expect(page.getByRole('combobox', { name: `${last.name} input` })).toHaveValue(input ?? '');
});

test('two songs with one name: OPEN SONG marks the open one by its folder', async ({ real }) => {
  if (!real) return;
  const first = await real.cmd<{ songDir: string }>('song.new', { name: 'Twin' });
  const second = await real.cmd<{ songDir: string }>('song.new', { name: 'Twin' });
  expect(second.songDir).not.toBe(first.songDir);
  await expect(page.locator('.songname')).toContainText('TWIN');
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Open song' }).click();
  const twins = page.getByRole('menuitem').filter({ hasText: /^Twin/ });
  await expect(twins).toHaveCount(2);
  // The core's list paths and its songDir are the same strings: one row is the open song.
  const hot = page.locator('.menu .item.hot');
  await expect(hot).toHaveCount(1);
  await expect(hot).toContainText(`folder ${second.songDir.split('/').pop()}`);
  await page.keyboard.press('Escape');
});

test('a nudge goes over the clip beside it as a drag does: the two touch, and Ctrl+Z mends it', async ({
  real,
}) => {
  if (!real) return;
  await real.cmd('song.new', { name: 'Side By Side' });
  await expect(page.locator('.songname')).toContainText('SIDE BY SIDE');
  const { trackId } = await real.cmd('track.add', { kind: 'drums' });
  await real.cmd('drums.addClip', { trackId, start: 4, length: 4 });
  const { clipId } = await real.cmd('drums.addClip', { trackId, start: 8, length: 4 });
  const places = async () =>
    (await song(real)).tracks
      .find((t) => t.id === trackId)!
      .clips.map((c) => [c.start, c.start + c.length].map((beat) => Math.round(beat * 1e6) / 1e6));
  const late = page.locator(`.lanes [data-clip-id="${clipId}"]`);
  await late.click({ position: { x: 24, y: 8 } });
  await expect(late).toHaveClass(/sel/);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect(page.locator('.notice')).toHaveText(/: 30 ms earlier · covers the end of /);
  // 30 ms are 0.06 beats at 120 bpm: no overlap, and no gap where they meet.
  await expect.poll(places).toEqual([
    [4, 7.94],
    [7.94, 11.94],
  ]);
  await page.keyboard.press('Control+z');
  await expect.poll(places).toEqual([
    [4, 8],
    [8, 12],
  ]);
});

test('in the drum grid QUANTIZE moves a played hit, and the play line runs with the song', async ({
  real,
}) => {
  if (!real) return;
  await real.cmd('song.new', { name: 'In The Grid' });
  await expect(page.locator('.songname')).toContainText('IN THE GRID');
  const { trackId } = await real.cmd('track.add', { kind: 'drums' });
  const { clipId } = await real.cmd('drums.addClip', { trackId, start: 0, length: 16 });
  await real.cmd('drums.addNote', { clipId, beat: 1.07, drum: 'snare', velocity: 90 });
  const beats = async () => {
    const clip = (await song(real)).tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
    return clip?.kind === 'drums' ? clip.notes.map((n) => n.beat) : null;
  };
  await page.locator(`.lanes [data-clip-id="${clipId}"]`).dblclick({ position: { x: 24, y: 8 } });
  await page.getByRole('button', { name: 'Quantize', exact: true }).click();
  await page.getByRole('menuitem', { name: '1/16', exact: true }).click();
  await expect(page.locator('.notice')).toHaveText(
    'Quantized to 1/16: 1 hit moved · CTRL+Z undoes it',
  );
  expect(await beats()).toEqual([1]);
  await page.keyboard.press('Control+z');
  await expect.poll(beats).toEqual([1.07]);

  const x = async () => (await page.locator('.dplay').boundingBox())?.x ?? 0;
  const before = await x();
  await page.keyboard.press('Space');
  await expect.poll(x).toBeGreaterThan(before + 40);
  await page.keyboard.press('Space');
  // Stopped, it is back at the cursor, where the next play starts.
  await expect.poll(x).toBeCloseTo(before, 0);
});

test('a tapped tempo is the tempo of the song', async ({ real }) => {
  if (!real) return;
  const number = page.locator('.t-tempo b');
  // In real time a busy machine may stretch a gap, and the count begins anew: tap on, as a hand
  // does, until the box shows a tempo.
  const tap = async () => {
    await page.keyboard.press('t');
    return number.textContent();
  };
  await expect.poll(tap, { intervals: [400], timeout: 15_000 }).not.toBe('120');
  await expect(page.locator('.notice')).toHaveText(/^Tempo [\d.]+ · CTRL\+Z undoes it$/);
  const { tempo } = await song(real);
  expect(tempo).not.toBe(120);
  await expect(number).toHaveText(String(tempo));
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await song(real)).tempo).toBe(120);
});
