// Sweep, the track header and its menu: rename, move, solo, colour and the dB readout, on the
// real window with the real core, each checked on the core.
import { expect, openWindow, test } from './fixture.ts';
import {
  expectQuiet,
  oneStep,
  sessionOf,
  sessionOnly,
  snap,
  track,
  undoOnce,
} from './sweep-kit.ts';
import { until } from './stack.ts';

const order = (s: { tracks: { name: string }[] }) => s.tracks.map((t) => t.name).join(',');

test('the track menu: MOVE DOWN, MOVE UP by keys, the ends greyed; one Ctrl+Z each', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const menu = page.getByRole('menu', { name: /^Track / });
  const item = (name: string | RegExp) => menu.getByRole('menuitem', { name });
  const before = await snap(stack);
  expect(order(before.song)).toBe('GUITAR,VOCALS,DRUMS');
  const nameOf = (n: string) => page.locator(`[data-track-name="${track(before.song, n).id}"]`);

  // The top track cannot go up.
  await nameOf('GUITAR').click({ button: 'right' });
  await expect(menu).toHaveAccessibleName('Track GUITAR');
  await expect(item('MOVE UP')).toBeDisabled();
  await item('MOVE DOWN').click();
  await oneStep(stack, before, (s) => order(s) === 'VOCALS,GUITAR,DRUMS', 'GUITAR down one');
  await undoOnce(screen, stack, before, 'MOVE DOWN');

  // The bottom track cannot go down; the arrows skip the greyed row: RENAME, then MOVE UP.
  await nameOf('DRUMS').click({ button: 'right' });
  await expect(item('MOVE DOWN')).toBeDisabled();
  await expect(item(/^RENAME/)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item('MOVE UP')).toBeFocused();
  await page.keyboard.press('Enter');
  await oneStep(stack, before, (s) => order(s) === 'GUITAR,DRUMS,VOCALS', 'DRUMS up one');
  await expect(menu).toHaveCount(0);
  await undoOnce(screen, stack, before, 'MOVE UP');
  await expectQuiet(stack, screen);
});

test('rename by double-click and by F2; Esc in the field keeps the old name', async ({ stack }) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const id = track(before.song, 'GUITAR').id;
  const name = page.locator(`[data-track-name="${id}"]`);
  const field = page.getByRole('textbox', { name: 'Track name' });

  await name.dblclick();
  await field.fill('RHYTHM');
  await field.press('Enter');
  await oneStep(stack, before, (s) => s.tracks[0]!.name === 'RHYTHM', 'renamed RHYTHM');
  await undoOnce(screen, stack, before, 'the double-click rename');
  await expect(name).toHaveText('GUITAR');

  // F2 on the focused name opens the field; Esc leaves the name as it was and sends nothing.
  const pre = await snap(stack);
  await name.focus();
  await page.keyboard.press('F2');
  await field.fill('LEAD');
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  const kept = await snap(stack);
  expect(kept.rev).toBe(pre.rev);
  expect(kept.song.tracks[0]!.name).toBe('GUITAR');

  await name.focus();
  await page.keyboard.press('F2');
  await field.fill('LEAD');
  await field.press('Enter');
  await oneStep(stack, before, (s) => s.tracks[0]!.name === 'LEAD', 'renamed LEAD');
  await undoOnce(screen, stack, before, 'the F2 rename');
  await expectQuiet(stack, screen);
});

test('Alt+Down and Alt+Up on a focused name move the track; the menu key opens its menu', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const name = page.locator(`[data-track-name="${track(before.song, 'GUITAR').id}"]`);

  const names = page.locator('.hd .hname');
  await name.focus();
  await page.keyboard.press('Alt+ArrowDown');
  const down = await oneStep(stack, before, (s) => order(s) === 'VOCALS,GUITAR,DRUMS', 'down');
  // The hand sees the track move before the next press (the header's place is the window's
  // copy of the song: a press before its song event would still move from the old place).
  await expect(names).toHaveText(['VOCALS', 'GUITAR', 'DRUMS']);
  await name.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await oneStep(stack, down, (s) => order(s) === 'GUITAR,VOCALS,DRUMS', 'up again');
  await undoOnce(screen, stack, down, 'Alt+Up');

  // The menu key (and Shift+F10) open the track's menu with no pointer; Esc closes it.
  const menu = page.getByRole('menu', { name: 'Track GUITAR' });
  await name.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect(order((await snap(stack)).song)).toBe('VOCALS,GUITAR,DRUMS');
  await expectQuiet(stack, screen);
});

test('S on a header and S on a strip solo; the SOLO ON pill names them and CLEAR unsolos', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  let before = await snap(stack);
  const pill = page.getByRole('button', { name: /^Solo is on for/ });
  await expect(pill).toHaveCount(0);

  await page.locator('.hd').first().getByRole('button', { name: 'Solo GUITAR' }).click();
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'GUITAR').solo, 'GUITAR solo');
  const strip = page.getByRole('group', { name: 'VOCALS channel' });
  await strip.getByRole('button', { name: 'Solo VOCALS' }).click();
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'VOCALS').solo, 'VOCALS solo');
  await expect(pill).toHaveAccessibleName(
    'Solo is on for GUITAR and VOCALS: click to clear every solo',
  );
  await expect(pill).toContainText('GUITAR +1');

  // M on a strip too, on and off.
  await strip.getByRole('button', { name: 'Mute VOCALS' }).click();
  before = await sessionOnly(stack, before, (s) => sessionOf(s, 'VOCALS').mute, 'VOCALS mute');
  await strip.getByRole('button', { name: 'Mute VOCALS' }).click();
  before = await sessionOnly(stack, before, (s) => !sessionOf(s, 'VOCALS').mute, 'VOCALS unmute');

  await pill.click();
  await sessionOnly(
    stack,
    before,
    (s) => s.tracks.every((t) => !s.session.tracks[t.id]!.solo),
    'no solo left',
  );
  await expect(pill).toHaveCount(0);
  await expectQuiet(stack, screen);
});

test("a header's dB readout by keys: quick presses add up in one step; a held key too", async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const readout = page.locator('.hd').first().getByRole('slider', { name: 'GUITAR volume' });
  expect(track(before.song, 'GUITAR').volume).toBe(0);

  // Three quick presses: +1.5 dB, one command and one undo step once the keys settle.
  await readout.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(readout).toHaveAttribute('aria-valuenow', '1.5');
  const up = await oneStep(
    stack,
    before,
    (s) => track(s, 'GUITAR').volume === 1.5,
    '+1.5 dB',
    'Change volume',
  );
  await page.waitForTimeout(500);
  expect((await snap(stack)).undo).toEqual(up.undo);

  // ArrowDown held: the key repeats ten times, -5 dB in one step.
  await page.keyboard.down('ArrowDown');
  for (let i = 0; i < 9; i++) await page.keyboard.down('ArrowDown');
  await page.keyboard.up('ArrowDown');
  await expect(readout).toHaveAttribute('aria-valuetext', '-3.5 dB');
  await oneStep(stack, up, (s) => track(s, 'GUITAR').volume === -3.5, '-3.5 dB held');
  await undoOnce(screen, stack, up, 'the held key');
  await expectQuiet(stack, screen);
});

test("a right-click on a strip's name in the mixer opens the track menu; a colour from it", async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  const id = track(before.song, 'VOCALS').id;
  expect(track(before.song, 'VOCALS').color).not.toBe('blue');
  await page.locator(`.strip[data-strip="${id}"] .sname`).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Track VOCALS' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemradio', { name: 'Colour blue' }).click();
  await oneStep(stack, before, (s) => track(s, 'VOCALS').color === 'blue', 'VOCALS blue');
  await expect(menu).toHaveCount(0);
  await undoOnce(screen, stack, before, 'the colour');
  await until(
    async () => track((await snap(stack)).song, 'VOCALS').color !== 'blue',
    'colour back',
  );
  await expectQuiet(stack, screen);
});
