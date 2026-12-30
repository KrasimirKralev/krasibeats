// Groups of tracks are readable in both styles (WCAG AA), in every state: the row, the lane, the
// strip, the menus and the panel; and nothing on the row is cut or pushed out.
import type { Page } from '@playwright/test';
import { lowIn } from './contrast-audit.ts';
import { files, withShell } from './file-helpers.ts';
import { bar, grouped, guitars, onLane, opener } from './group-helpers.ts';
import { beatX, expect, openApp, test } from './helpers.ts';

const nameOf = (page: Page, id: string) => page.locator(`[data-track-name="${id}"]`);

for (const style of ['cream', 'night'] as const) {
  test(`${style}: groups, their switches and menus are readable (AA)`, async ({ page, core }) => {
    const id = guitars(core);
    grouped(core, ['t99'], 'VOICES', { open: false });
    await openApp(page, core, { style });
    const low = await lowIn(page, 'an open and a closed group');
    await bar(page).getByRole('button', { name: 'Mute GUITARS' }).click();
    await bar(page).getByRole('button', { name: 'Solo GUITARS' }).click();
    await expect(page.locator('.hd .by-group')).toHaveCount(6);
    low.push(...(await lowIn(page, 'a group with M and S on')));
    await nameOf(page, id).click({ button: 'right' });
    await expect(page.getByText('GUITARS is muted: switch its M off first')).toBeVisible();
    low.push(...(await lowIn(page, 'the menu of a group')));
    await page.keyboard.press('Escape');
    await bar(page).getByRole('button', { name: 'Mute GUITARS' }).click();
    core.holdCommand('track.consolidate', true);
    await nameOf(page, id).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'MAKE ONE TRACK…' }).click();
    low.push(...(await lowIn(page, 'the question before one track is made')));
    await page.getByRole('button', { name: 'MAKE ONE TRACK' }).click();
    await expect(page.locator('.jobbadge')).toHaveCount(3);
    await nameOf(page, id).click({ button: 'right' });
    low.push(...(await lowIn(page, 'one track being made')));
    await page.keyboard.press('Escape');
    await nameOf(page, 't3').click({ button: 'right' });
    low.push(...(await lowIn(page, 'the menu of a track in a group')));
    await page.getByRole('menuitem', { name: /^TRACKS OF/ }).click();
    low.push(...(await lowIn(page, 'the panel TRACKS OF')));
    await page.keyboard.press('Escape');
    await nameOf(page, 't5').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^GROUP TRACKS/ }).click();
    low.push(...(await lowIn(page, 'the panel GROUP TRACKS')));
    await page.keyboard.press('Escape');
    await nameOf(page, id).dblclick();
    low.push(...(await lowIn(page, 'the name of a group being typed')));
    await page.keyboard.press('Escape');
    expect(low).toEqual([]);
  });

  test(`${style}: a closed group in a take, and files over it, are readable (AA)`, async ({
    page,
    core,
  }) => {
    const id = grouped(core, ['t24', 't99'], 'VOICES', { open: false });
    core.song.session.loop.on = false;
    await withShell(page);
    await openApp(page, core, { style });
    const point = await onLane(page, id, await beatX(page, 72));
    await files(page, 'dragover', ['a.wav'], point);
    await expect(page.locator('.dropin-tag')).toContainText('NEW TRACK IN VOICES');
    const low = await lowIn(page, 'a file over a closed group');
    await files(page, 'dragleave', ['a.wav'], point);
    await expect(page.locator('.dropin-tag')).toHaveCount(0);
    core.emit('recording', { takeNumber: 4, tracks: ['t99'] });
    const roll = (countIn: boolean, beat: number) =>
      core.emit('transport', { playing: true, recording: true, countIn, looping: false, beat });
    const said = bar(page, 'VOICES').getByRole('status');
    await expect(async () => {
      roll(true, 94);
      await expect(said).toHaveText('COUNT-IN', { timeout: 250 });
    }).toPass({ timeout: 8000 });
    low.push(...(await lowIn(page, 'a closed group in the count-in')));
    roll(false, 97);
    await expect(said).toHaveText('● REC');
    low.push(...(await lowIn(page, 'a closed group in a take')));
    expect(low).toEqual([]);
  });
}

for (const [width, height] of [
  [1280, 720],
  [1600, 1011],
] as const)
  test(`${width}: all of a group's controls are inside its row, which is as wide as a track's`, async ({
    page,
    core,
  }) => {
    await page.setViewportSize({ width, height });
    const id = guitars(core);
    // The widest it gets: a long name, two digits, a long level.
    const group = core.song.groups[0]!;
    group.name = 'ALL THE GUITARS OF THE HEAVY PART';
    for (const t of core.song.tracks) t.volume = -10.5;
    await openApp(page, core);
    const row = (await bar(page, group.name).boundingBox())!;
    const track = (await page.locator('.hd').first().boundingBox())!;
    expect(row.width).toBeCloseTo(track.width, 0);
    for (const part of ['.gopen', '.hname', '.gcount', '.sq', '.hdb', '.vmeter']) {
      for (const el of await bar(page, group.name).locator(part).all()) {
        const box = (await el.boundingBox())!;
        expect(box.x, part).toBeGreaterThanOrEqual(row.x + 3);
        expect(box.x + box.width, part).toBeLessThanOrEqual(row.x + row.width - 3);
        expect(box.y, part).toBeGreaterThanOrEqual(row.y + 3);
        expect(box.y + box.height, part).toBeLessThanOrEqual(row.y + row.height - 3);
      }
    }
    // The name gives way, and still says which group it is.
    expect((await nameOf(page, id).boundingBox())!.width).toBeGreaterThan(85);
    // M and S stay where they are when the level gets shorter.
    const mute = bar(page, group.name).getByRole('button', { name: /^Mute/ });
    const before = (await mute.boundingBox())!.x;
    await bar(page, group.name).getByRole('slider').focus();
    for (let n = 0; n < 21; n++) await page.keyboard.press('ArrowUp');
    await expect(bar(page, group.name).getByRole('slider')).toHaveText('0.0 dB');
    expect((await mute.boundingBox())!.x).toBe(before);
    await opener(bar(page, group.name)).click();
    await expect(page.locator('.hd')).toHaveCount(2);
  });
