// Groups of tracks in the song: their rows, open and closed, by mouse and by keys.
import type { Page } from '@playwright/test';
import { bar, grouped, guitars, onLane, opener, rows } from './group-helpers.ts';
import { beatX, drag, expect, landTake, meanwhile, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

const headers = (page: Page) => page.locator('.hd');
const header = (page: Page, trackId: string) =>
  page.locator('.hcell', { has: page.locator(`[data-track-name="${trackId}"]`) });
const nameOf = (page: Page, id: string) => page.locator(`[data-track-name="${id}"]`);
const sent = (core: MockCore, name: string) =>
  core
    .edits()
    .filter((c) => c.name === name)
    .map((c) => c.args);
/** Free of buttons, at the left end of the bar. */
const grip = async (page: Page): Promise<[number, number]> => {
  const box = (await nameOf(page, await groupId(page)).boundingBox())!;
  return [box.x + 10, box.y + box.height / 2];
};
const groupId = async (page: Page) =>
  (await page.locator('.hcell.group .hname').first().getAttribute('data-track-name'))!;

test('a group stands over its tracks; closed, its one row stands for them', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  expect(await rows(page)).toEqual(['[GUITARS]', 'RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS']);
  await expect(page.locator('.hcell.grouped')).toHaveCount(3);
  await expect(bar(page).locator('.gcount')).toHaveText('3');
  await expect(opener(bar(page))).toHaveAccessibleName('3 tracks of GUITARS');
  await expect(opener(bar(page))).toHaveAttribute('aria-expanded', 'true');

  await opener(bar(page)).click();
  expect((await core.waitFor('group.open')).args).toEqual({ groupId: id, on: false });
  await expect(headers(page)).toHaveCount(2);
  expect(await rows(page)).toEqual(['[GUITARS]', 'DRUMS', 'VOCALS']);
  await expect(opener(bar(page))).toHaveAttribute('aria-expanded', 'false');
  // The same button opens it again: the hand and the keyboard are still on it.
  await expect(opener(bar(page))).toBeFocused();
  // Every lane is beside its header.
  for (const lane of ['t5', 't99']) {
    const [head, row] = [header(page, lane), page.locator(`.lane[data-lane="${lane}"]`)];
    expect((await row.boundingBox())!.y).toBeCloseTo((await head.boundingBox())!.y, 0);
  }

  await page.keyboard.press('Enter');
  await expect(headers(page)).toHaveCount(5);
});

test('its lane shows where each of its tracks has something, open or closed', async ({
  page,
  core,
}) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  const lane = page.locator(`[data-lane="${id}"]`);
  const bars = lane.locator('.gbar');
  // LEAD begins at bar 25; the two others are there from the first bar.
  const at = await beatX(page, 96);
  const lead = await bars.evaluateAll((els) =>
    els
      .map((el) => el.getBoundingClientRect())
      .filter((_, i) => (els[i] as HTMLElement).style.background === 'var(--c-pink)')
      .map((r) => ({ left: r.left, top: r.top, bottom: r.bottom })),
  );
  expect(lead[0]!.left).toBeCloseTo(at, 0);
  const box = (await lane.boundingBox())!;
  for (const { top, bottom } of lead) {
    expect(top).toBeGreaterThan(box.y);
    expect(bottom).toBeLessThan(box.y + box.height);
  }
  // Three tracks, three lines one under the other.
  const tops = await bars.evaluateAll((els) => [
    ...new Set(els.map((el) => (el as HTMLElement).style.top)),
  ]);
  expect(tops).toHaveLength(3);
});

test('a double-click on its lane opens and closes it', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await page.mouse.dblclick(...(await onLane(page, id, await beatX(page, 70))));
  await expect(headers(page)).toHaveCount(2);
  await page.mouse.dblclick(...(await onLane(page, id, await beatX(page, 70))));
  await expect(headers(page)).toHaveCount(5);
  expect(sent(core, 'group.open')).toEqual([
    { groupId: id, on: false },
    { groupId: id, on: true },
  ]);
});

test('Alt+arrows take a track into a group, through it and out of it again', async ({
  page,
  core,
}) => {
  const id = grouped(core, ['t3', 't24'], 'GUITARS');
  await openApp(page, core);
  await nameOf(page, 't1').focus();
  const step = async (key: string, now: string[]) => {
    await page.keyboard.press(`Alt+${key}`);
    await expect.poll(() => rows(page)).toEqual(now);
    await expect(nameOf(page, 't1')).toBeFocused();
  };
  await step('ArrowDown', ['[GUITARS]', 'RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS']);
  await expect(header(page, 't1')).toHaveClass(/grouped/);
  await step('ArrowDown', ['[GUITARS]', 'DOUBLE', 'RHYTHM', 'LEAD', 'DRUMS', 'VOCALS']);
  await step('ArrowDown', ['[GUITARS]', 'DOUBLE', 'LEAD', 'RHYTHM', 'DRUMS', 'VOCALS']);
  await expect(header(page, 't1')).toHaveClass(/grouped/);
  // The last place in the group, then the first one under it: the row is the same.
  await page.keyboard.press('Alt+ArrowDown');
  await expect(header(page, 't1')).not.toHaveClass(/grouped/);
  await step('ArrowDown', ['[GUITARS]', 'DOUBLE', 'LEAD', 'DRUMS', 'RHYTHM', 'VOCALS']);
  expect(sent(core, 'track.move')).toEqual([
    { trackId: 't1', toIndex: 0, groupId: id },
    { trackId: 't1', toIndex: 1, groupId: id },
    { trackId: 't1', toIndex: 2, groupId: id },
    { trackId: 't1', toIndex: 2, groupId: null },
    { trackId: 't1', toIndex: 3, groupId: null },
  ]);
});

test('Alt+arrows on the name of a group move it with its tracks', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await nameOf(page, id).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+ArrowDown');
  expect((await core.waitFor('group.move')).args).toEqual({ groupId: id, toIndex: 1 });
  await expect
    .poll(() => rows(page))
    .toEqual(['DRUMS', '[GUITARS]', 'RHYTHM', 'DOUBLE', 'LEAD', 'VOCALS']);
  // Up from the first place there was none.
  expect(sent(core, 'group.move')).toHaveLength(1);
});

test('a track dragged into a group: the line there has its colour', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  const from = (await nameOf(page, 't5').boundingBox())!;
  const to = (await header(page, 't3').boundingBox())!;
  const [x, y] = [from.x + 10, from.y + 8];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, to.y + 30, { steps: 8 });
  await page.mouse.move(x, to.y + 6, { steps: 4 });
  const line = page.locator('.reorderline');
  await expect(line).toHaveClass(/into/);
  await expect(line).toHaveCSS('background-color', 'rgb(255, 138, 61)');
  await page.mouse.up();
  expect((await core.waitFor('track.move')).args).toEqual({
    trackId: 't5',
    toIndex: 1,
    groupId: id,
  });
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITARS]', 'RHYTHM', 'DRUMS', 'DOUBLE', 'LEAD', 'VOCALS']);
  await expect(header(page, 't5')).toHaveClass(/grouped/);
});

test('a track dragged out of a group: the line under the last track is that of the song', async ({
  page,
  core,
}) => {
  guitars(core);
  await openApp(page, core);
  const from = (await nameOf(page, 't1').boundingBox())!;
  const last = (await header(page, 't99').boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, last.y + last.height - 4, { steps: 10 });
  await expect(page.locator('.reorderline')).toBeVisible();
  await expect(page.locator('.reorderline')).not.toHaveClass(/into/);
  await page.mouse.up();
  expect((await core.waitFor('track.move')).args).toEqual({
    trackId: 't1',
    toIndex: 4,
    groupId: null,
  });
  await expect
    .poll(() => rows(page))
    .toEqual(['[GUITARS]', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS', 'RHYTHM']);
});

test('the last track of a group leaves it under its own lower edge, also at the end of the song', async ({
  page,
  core,
}) => {
  const id = grouped(core, ['t5', 't99'], 'BAND');
  await openApp(page, core);
  await header(page, 't99').scrollIntoViewIfNeeded();
  const from = (await nameOf(page, 't99').boundingBox())!;
  const own = (await header(page, 't99').boundingBox())!;
  const [x, end] = [from.x + 10, own.y + own.height];
  const line = page.locator('.reorderline');
  await page.mouse.move(x, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(x, end - 6, { steps: 6 });
  await expect(line).toHaveClass(/into/);
  await page.mouse.move(x, end + 6, { steps: 3 });
  await expect(line).not.toHaveClass(/into/);
  await page.mouse.up();
  expect((await core.waitFor('track.move')).args).toEqual({
    trackId: 't99',
    toIndex: 4,
    groupId: null,
  });
  await expect(header(page, 't99')).not.toHaveClass(/grouped/);
  expect(core.song.tracks.filter((t) => t.groupId === id).map((t) => t.id)).toEqual(['t5']);
});

test('a group dragged by its row takes its tracks along, open or closed', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  const drums = (await header(page, 't5').boundingBox())!;
  const [x, y] = await grip(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, drums.y + drums.height + 5, { steps: 10 });
  await expect(page.locator('.hcell.dragging')).toHaveCount(4);
  await page.mouse.up();
  expect((await core.waitFor('group.move')).args).toEqual({ groupId: id, toIndex: 1 });
  await expect
    .poll(() => rows(page))
    .toEqual(['DRUMS', '[GUITARS]', 'RHYTHM', 'DOUBLE', 'LEAD', 'VOCALS']);

  await opener(bar(page)).click();
  await expect(headers(page)).toHaveCount(2);
  const top = (await header(page, 't5').boundingBox())!;
  await drag(page, await grip(page), [x, top.y + 4], 10);
  await expect.poll(() => rows(page)).toEqual(['[GUITARS]', 'DRUMS', 'VOCALS']);
  expect(sent(core, 'group.move').at(-1)).toEqual({ groupId: id, toIndex: 0 });
});

test('M and S of a group count for its tracks, whose own buttons say so', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  await bar(page).getByRole('button', { name: 'Mute GUITARS' }).click();
  expect((await core.waitFor('group.mute')).args).toEqual({ groupId: id, on: true });
  const m = header(page, 't1').getByRole('button', { name: /^Mute RHYTHM/ });
  await expect(m).toHaveAccessibleName('Mute RHYTHM, muted with GUITARS');
  await expect(m).toHaveAttribute('aria-pressed', 'false');
  await expect(m).toHaveAttribute('title', 'Muted with GUITARS');
  await expect(m).toHaveClass(/by-group/);
  await expect(header(page, 't5').getByRole('button', { name: /^Mute/ })).toHaveAccessibleName(
    'Mute DRUMS',
  );
  // Its own M is one more reason, and stays when the group's goes.
  await m.click();
  expect((await core.waitFor('track.mute')).args).toEqual({ trackId: 't1', on: true });
  await expect(m).toHaveAccessibleName('Mute RHYTHM');
  await bar(page).getByRole('button', { name: 'Mute GUITARS' }).click();
  await expect(m).toHaveAttribute('aria-pressed', 'true');
  await expect(header(page, 't3').locator('.by-group')).toHaveCount(0);
});

test('SOLO ON names a soloed group, and CLEAR ends its solo too', async ({ page, core }) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  await bar(page).getByRole('button', { name: 'Solo GUITARS' }).click();
  const pill = page.locator('.status .solopill');
  await expect(pill).toHaveText('SOLO ON · GUITARS · CLEAR');
  await header(page, 't99').getByRole('button', { name: 'Solo VOCALS' }).click();
  await expect(pill).toHaveText('SOLO ON · GUITARS +1 · CLEAR');
  await pill.click();
  await expect(pill).toHaveCount(0);
  expect(core.edits().slice(-2)).toEqual([
    { name: 'group.solo', args: { groupId: id, on: false } },
    { name: 'track.solo', args: { trackId: 't99', on: false } },
  ]);
});

test('its level goes up by a drag, heard at once, and its tracks keep their balance', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  const level = bar(page).getByRole('slider', { name: 'GUITARS volume' });
  // The loudest of the three, LEAD.
  await expect(level).toHaveText('-4.0 dB');
  const box = (await level.boundingBox())!;
  const [x, y] = [box.x + 20, box.y + box.height / 2];
  const heard = () => core.commands.filter((c) => c.name === 'mix.preview').map((c) => c.args);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 8, { steps: 8 });
  await expect.poll(() => heard().at(-1)).toEqual({ target: id, volume: -2 });
  expect(core.edits()).toEqual([]);
  await page.mouse.up();
  expect((await core.waitFor('group.setVolume')).args).toEqual({ groupId: id, db: -2 });
  await expect(level).toHaveText('-2.0 dB');
  for (const [track, db] of [
    ['t1', '-8.5 dB'],
    ['t3', '-7.6 dB'],
    ['t24', '-2.0 dB'],
  ] as const)
    await expect(header(page, track).locator('.hdb')).toHaveText(db);
  expect(sent(core, 'group.setVolume')).toHaveLength(1);
  expect(core.edits()).toHaveLength(1);
});

test('its name opens for typing with a double-click or F2', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  await nameOf(page, id).dblclick();
  const field = page.getByRole('textbox', { name: 'Group name' });
  await expect(field).toHaveValue('GUITARS');
  await field.fill('HEAVY');
  await field.press('Enter');
  expect((await core.waitFor('group.set')).args).toEqual({ groupId: id, name: 'HEAVY' });
  await expect(bar(page, 'HEAVY')).toBeVisible();
  await nameOf(page, id).focus();
  await page.keyboard.press('F2');
  await field.fill('');
  await field.press('Enter');
  // Without a name it keeps the one it has.
  await expect(bar(page, 'HEAVY')).toBeVisible();
  expect(sent(core, 'group.set')).toHaveLength(1);
});

test('typed with the keys, the name has the focus afterwards: they go on from there', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  for (const [who, field] of [
    [id, 'Group name'],
    ['t5', 'Track name'],
  ] as const) {
    for (const key of ['Enter', 'Escape']) {
      await nameOf(page, who).focus();
      await page.keyboard.press('F2');
      await page.getByRole('textbox', { name: field }).fill(`NEW ${field}`);
      await page.keyboard.press(key);
      await expect(nameOf(page, who)).toBeFocused();
    }
    await page.keyboard.press('Alt+ArrowDown');
  }
  await core.waitFor('group.move');
  await core.waitFor('track.move');
  // Tab and a click elsewhere take it along, as ever.
  await page.keyboard.press('F2');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Track name' })).toHaveCount(0);
  await expect(nameOf(page, 't5')).not.toBeFocused();
});

test('↑ and ↓ go from row to row: a closed group is one of them', async ({ page, core }) => {
  guitars(core, { open: false });
  await openApp(page, core);
  await nameOf(page, 't99').click();
  await page.keyboard.press('ArrowUp');
  await expect(headers(page).first()).toHaveClass(/selected/);
  await page.keyboard.press('ArrowUp');
  await expect(bar(page)).toHaveClass(/selected/);
  await page.keyboard.press('ArrowUp');
  await expect(bar(page)).toHaveClass(/selected/);
  await page.keyboard.press('ArrowDown');
  await expect(bar(page)).not.toHaveClass(/selected/);
  await expect(headers(page).first()).toHaveClass(/selected/);
});

test('a stretch of time swept on a closed group is on all of its tracks', async ({
  page,
  core,
}) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  const [x, y] = await onLane(page, id, await beatX(page, 72));
  await drag(page, [x, y], [await beatX(page, 80), y]);
  await expect(page.locator('.selrect')).toHaveCount(1);
  const rect = (await page.locator('.selrect').boundingBox())!;
  const lane = (await page.locator(`[data-lane="${id}"]`).boundingBox())!;
  expect(rect.y).toBeCloseTo(lane.y, 0);
  expect(rect.height).toBeCloseTo(lane.height, 0);
  await page.keyboard.press('Delete');
  expect((await core.waitFor('range.delete')).args).toMatchObject({
    trackIds: ['t1', 't3', 't24'],
    start: 72,
    end: 80,
  });
  await expect(bar(page)).toHaveClass(/selected/);
});

test('a sweep that passes the row of an open group is on the tracks it went over', async ({
  page,
  core,
}) => {
  // DRUMS over the group: the sweep begins on it and ends on RHYTHM.
  guitars(core);
  await openApp(page, core);
  await meanwhile(core, 'track.move', { trackId: 't5', toIndex: 0, groupId: null });
  await expect.poll(async () => (await rows(page))[0]).toBe('DRUMS');
  const from = await onLane(page, 't5', await beatX(page, 72), 80);
  const to = await onLane(page, 't1', await beatX(page, 80), 4);
  await drag(page, from, to);
  await expect(page.locator('.selrect')).toHaveCount(2);
  await page.keyboard.press('Delete');
  expect((await core.waitFor('range.delete')).args).toMatchObject({ trackIds: ['t5', 't1'] });
});

test('a group folded by another hand in the middle of a sweep: it stays on its track', async ({
  page,
  core,
}) => {
  const id = guitars(core);
  await openApp(page, core);
  const lane = async (beat: number) => onLane(page, 't5', await beatX(page, beat), 80);
  await page.mouse.move(...(await lane(72)));
  await page.mouse.down();
  await page.mouse.move(...(await lane(76)), { steps: 4 });
  await expect(page.locator('.selrect')).toHaveCount(1);
  await meanwhile(core, 'group.open', { groupId: id, on: false });
  await expect.poll(() => rows(page)).toEqual(['[GUITARS]', 'DRUMS', 'VOCALS']);
  await page.mouse.move(...(await lane(80)), { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press('Delete');
  expect((await core.waitFor('range.delete')).args).toMatchObject({
    trackIds: ['t5'],
    start: 72,
    end: 80,
  });
});

test('a sweep ends with the track it began on', async ({ page, core }) => {
  await openApp(page, core);
  const [x, y] = await onLane(page, 't5', await beatX(page, 72), 80);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(await beatX(page, 76), y, { steps: 4 });
  await expect(page.locator('.selrect')).toHaveCount(1);
  await meanwhile(core, 'track.remove', { trackId: 't5' });
  await expect(headers(page)).toHaveCount(4);
  await page.mouse.move(await beatX(page, 80), y, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.selrect')).toHaveCount(0);
});

test('a clip over the row of a group stays on its own track', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  const clip = (await page.locator('[data-lane="t24"] .clip').first().boundingBox())!;
  const [x, y] = [clip.x + 60, clip.y + 9];
  await page.mouse.move(x, y);
  await page.mouse.down();
  const [, up] = await onLane(page, id, x);
  await page.mouse.move(x + 62, up, { steps: 10 });
  await expect(page.locator('.lane.drop')).toHaveCount(0);
  await page.mouse.up();
  const { args } = await core.waitFor('clip.move');
  expect(args).toMatchObject({ delta: 4 });
  expect(args).not.toHaveProperty('toTrackId');
});

for (const who of ['its button', 'somebody else'] as const)
  test(`a group closed by ${who} lets go of what was chosen in it: Delete takes nothing unseen`, async ({
    page,
    core,
  }) => {
    const id = guitars(core);
    await openApp(page, core);
    await page.locator('[data-lane="t24"] .clip .cbar').first().click();
    await expect(page.locator('.clip.sel')).toHaveCount(1);
    if (who === 'its button') await opener(bar(page)).click();
    else await meanwhile(core, 'group.open', { groupId: id, on: false });
    await expect(headers(page)).toHaveCount(2);
    await page.locator('.lanes').hover();
    await page.keyboard.press('Delete');
    await page.waitForTimeout(200);
    expect(core.edits().map((c) => c.name)).toEqual(['group.open']);
  });

test('a clip pasted into a closed group opens it: there it is', async ({ page, core }) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  await page.locator('[data-lane="t99"] .clip .cbar').first().click();
  await page.keyboard.press('Control+c');
  await page.mouse.click(...(await onLane(page, id, await beatX(page, 72))));
  await expect(bar(page)).toHaveClass(/selected/);
  core.holdCommand('group.open', true);
  await page.keyboard.press('Control+v');
  expect((await core.waitFor('clip.paste')).args).toMatchObject({ trackId: 't1', at: 72 });
  expect((await core.waitFor('group.open')).args).toEqual({ groupId: id, on: true });
  // Asked for once, whatever else changes in the song meanwhile.
  await meanwhile(core, 'track.rename', { trackId: 't5', name: 'KIT' });
  await expect(nameOf(page, 't5')).toHaveText('KIT');
  core.holdCommand('group.open', false);
  await expect(page.locator('[data-lane="t1"] .clip.sel')).toHaveCount(1);
  expect(sent(core, 'group.open')).toHaveLength(1);
});

test('a group that does not open for what was pasted does not do it later by itself', async ({
  page,
  core,
}) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  await page.locator('[data-lane="t99"] .clip .cbar').first().click();
  await page.keyboard.press('Control+c');
  await page.mouse.click(...(await onLane(page, id, await beatX(page, 72))));
  await expect(bar(page)).toHaveClass(/selected/);
  core.failNext('group.open', 'The song is being saved. Try again.');
  await page.keyboard.press('Control+v');
  await expect(page.locator('.toast')).toContainText('The song is being saved');
  await meanwhile(core, 'track.rename', { trackId: 't5', name: 'KIT' });
  await expect(nameOf(page, 't5')).toHaveText('KIT');
  await page.waitForTimeout(200);
  expect(sent(core, 'group.open')).toHaveLength(1);
  expect(await rows(page)).toEqual(['[GUITARS]', 'KIT', 'VOCALS']);
});

test('a stretch of a whole closed group is copied without opening it', async ({ page, core }) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  const [x, y] = await onLane(page, id, await beatX(page, 72));
  await drag(page, [x, y], [await beatX(page, 80), y]);
  await page.keyboard.press('Control+c');
  await core.waitFor('range.copy');
  await page.mouse.click(await beatX(page, 140), y);
  await page.keyboard.press('Control+v');
  const { args } = await core.waitFor('range.paste');
  expect((args.clips as { trackId: string }[]).map((c) => c.trackId)).toContain('t3');
  // The copies are the chosen clips, as everywhere, and the row of the group shows which they are.
  await expect(page.locator(`[data-lane="${id}"] .gbar.sel`)).toHaveCount(2);
  await page.waitForTimeout(200);
  expect(sent(core, 'group.open')).toEqual([]);
  await expect(headers(page)).toHaveCount(2);
});

test('the menu key opens the menu of a clip in a closed group once that is open', async ({
  page,
  core,
}) => {
  const id = guitars(core, { open: false });
  await openApp(page, core);
  const [x, y] = await onLane(page, id, await beatX(page, 72));
  await drag(page, [x, y], [await beatX(page, 80), y]);
  await page.keyboard.press('Control+c');
  await core.waitFor('range.copy');
  await page.mouse.click(await beatX(page, 100), y);
  await page.keyboard.press('Control+v');
  await expect(page.locator(`[data-lane="${id}"] .gbar.sel`)).toHaveCount(2);

  // The core takes its time to open it.
  const menu = page.getByRole('menu', { name: 'Edit' });
  core.holdCommand('group.open', true);
  await page.keyboard.press('Shift+F10');
  await core.waitFor('group.open');
  await page.waitForTimeout(100);
  await expect(menu).toHaveCount(0);
  // Meanwhile the hand moves the song on: the menu comes where the clip is then.
  await page.mouse.move(await beatX(page, 100), y);
  await page.mouse.wheel(300, 0);
  core.holdCommand('group.open', false);
  await expect(menu).toBeVisible();
  await expect(headers(page)).toHaveCount(5);
  const at = (await menu.boundingBox())!;
  const on = (await page.locator('.lanes .clip.sel').last().boundingBox())!;
  expect(Math.abs(at.x - on.x)).toBeLessThan(40);
});

test('a take on a track in a closed group shows on the row of the group', async ({
  page,
  core,
}) => {
  const id = grouped(core, ['t24', 't99'], 'VOICES', { open: false });
  core.song.session.loop.on = false;
  await openApp(page, core, { place: { start: 80, pxPerBeat: 15.5, cursor: 88 } });
  const roll = (countIn: boolean, beat: number) =>
    core.emit('transport', { playing: true, recording: true, countIn, looping: false, beat });
  core.emit('recording', { takeNumber: 4, tracks: ['t99'] });
  const said = bar(page, 'VOICES').getByRole('status');
  // Reported again until it shows, as the engine does: in between the window counts on by itself.
  await expect(async () => {
    roll(true, 84.05);
    await expect(said).toHaveText('COUNT-IN', { timeout: 250 });
  }).toPass({ timeout: 8000 });
  await expect(said).toHaveAccessibleName('VOICES: count-in, about to record');
  roll(false, 88.01);
  await expect(said).toHaveText('● REC');
  await expect(page.locator(`[data-lane="${id}"] .takeblock`)).toBeVisible();
  // Open, the track says it itself.
  await opener(bar(page, 'VOICES')).click();
  await expect(header(page, 't99').getByRole('status')).toHaveText('● REC');
  await expect(said).toHaveCount(0);
  await expect(page.locator(`[data-lane="${id}"] .takeblock`)).toHaveCount(0);

  // Closed again it stays so when the take lands, and shows it.
  await opener(bar(page, 'VOICES')).click();
  await expect(said).toHaveText('● REC');
  const bars = page.locator(`[data-lane="${id}"] .gbar`);
  const before = await bars.count();
  landTake(core, 88, 4);
  core.emit('transport', {
    playing: false,
    recording: false,
    countIn: false,
    looping: false,
    beat: 92,
  });
  core.emit('recorded', { clipIds: ['clip-take4'] });
  await expect(bars).toHaveCount(before + 1);
  await expect(page.locator(`[data-lane="${id}"] .takeblock`)).toHaveCount(0);
  await expect(said).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(sent(core, 'group.open').map((args) => args.on)).toEqual([true, false]);
});

test('a group taken apart while its name is held is let go', async ({ page, core }) => {
  const id = guitars(core);
  await openApp(page, core);
  const [x, y] = await grip(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 200, { steps: 6 });
  await expect(page.locator('.reorderline')).toBeVisible();
  await meanwhile(core, 'group.remove', { groupId: id });
  await expect(page.locator('.reorderline')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(sent(core, 'group.move')).toEqual([]);
  expect(await rows(page)).toEqual(['RHYTHM', 'DOUBLE', 'LEAD', 'DRUMS', 'VOCALS']);
});
