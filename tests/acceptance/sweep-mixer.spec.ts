// Sweep, the mixer and the effects: knobs, faders, the buses and the effect editor, by pointer
// and key on the real window, each checked on the core and taken back with one Ctrl+Z.
import type { Locator } from '@playwright/test';
import { expect, openWindow, test, type Screen } from './fixture.ts';
import { expectQuiet, oneStep, snap, track, undoOnce } from './sweep-kit.ts';

/** Drags the middle of `el` by (dx, dy) with a real mouse. */
async function dragBy(screen: Screen, el: Locator, dx: number, dy: number) {
  const box = (await el.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await screen.drag([x, y], [x + dx, y + dy], 8);
}

const fxOrder = (s: Parameters<typeof track>[0]) =>
  track(s, 'GUITAR')
    .effects.map((e) => e.type)
    .join(',');

test('PAN and REVERB send knobs on a strip: drag, double-click reset, arrow keys', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const strip = page.getByRole('group', { name: 'GUITAR channel' });
  const pan = strip.getByRole('slider', { name: 'PAN' });
  const send = strip.getByRole('slider', { name: 'REVERB' });
  const start = await snap(stack);
  expect(track(start.song, 'GUITAR').pan).toBe(0);
  expect(track(start.song, 'GUITAR').reverbSend).toBe(-60);

  // Up 40 px of 160 is a quarter turn: pan 0 → +0.5 (right).
  await dragBy(screen, pan, 0, -40);
  let now = await oneStep(
    stack,
    start,
    (s) => Math.abs(track(s, 'GUITAR').pan - 0.5) < 0.03,
    'pan right',
    'Change pan',
  );
  // A double-click puts it back in the middle, in one step.
  await pan.dblclick();
  now = await oneStep(stack, now, (s) => track(s, 'GUITAR').pan === 0, 'pan centred', 'Change pan');
  // Two presses of Left, one command once the keys settle: 0.04 of a turn each, so -0.16. Keys
  // build on what the knob shows: first the window has the centred pan, as a hand would see.
  await expect(pan).toHaveAttribute('aria-valuenow', '50');
  await pan.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  now = await oneStep(
    stack,
    now,
    (s) => Math.abs(track(s, 'GUITAR').pan + 0.16) < 0.005,
    'pan -0.16 by keys',
  );

  // REVERB send: up 80 px is half a turn, -60 dB → -27 dB; a double-click is -60 again.
  await dragBy(screen, send, 0, -80);
  now = await oneStep(
    stack,
    now,
    (s) => Math.abs(track(s, 'GUITAR').reverbSend - -27) < 1,
    'send -27 dB',
    'Change reverb send',
  );
  await send.dblclick();
  await oneStep(stack, now, (s) => track(s, 'GUITAR').reverbSend === -60, 'send back to -60');
  await expectQuiet(stack, screen);
});

test('a fader: a double-click sets 0 dB; arrow keys move it in one step once they settle', async ({
  stack,
}) => {
  const id = track((await snap(stack)).song, 'GUITAR').id;
  await stack.cmd('track.setVolume', { trackId: id, db: -6 });
  const screen = await openWindow(stack);
  const page = screen.page;
  const fader = page
    .getByRole('group', { name: 'GUITAR channel' })
    .getByRole('slider', { name: 'GUITAR volume' });
  const before = await snap(stack);
  expect(track(before.song, 'GUITAR').volume).toBe(-6);

  await fader.dblclick();
  const zero = await oneStep(stack, before, (s) => track(s, 'GUITAR').volume === 0, '0 dB');
  await undoOnce(screen, stack, before, 'the double-click');
  // Keys build on what the fader shows: wait until the window has the undo, as a hand would.
  await expect(fader).toHaveAttribute('aria-valuenow', '-6');

  await fader.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await oneStep(stack, before, (s) => track(s, 'GUITAR').volume === -7.1, '-7.1 dB by keys');
  expect(zero.undo.at(-1)).toBe('Change volume');
  await expectQuiet(stack, screen);
});

test('the REVERB and MASTER buses: their faders and their SIZE and CEILING knobs', async ({
  stack,
}) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const reverb = page.getByRole('group', { name: 'REVERB channel' });
  const master = page.getByRole('group', { name: 'MASTER channel' });
  const before = await snap(stack);
  expect(before.song.reverb.volume).toBe(0);
  expect(before.song.master.volume).toBe(0);
  const size = () => before.song.reverb.effects.find((e) => e.type === 'reverb')!;
  expect(size().params.size).toBe(60);

  await dragBy(screen, reverb.locator('.thumb'), 0, 30);
  let now = await oneStep(
    stack,
    before,
    (s) => s.reverb.volume < -3,
    'the reverb bus down',
    'Change reverb volume',
  );
  await dragBy(screen, master.locator('.thumb'), 0, 30);
  now = await oneStep(
    stack,
    now,
    (s) => s.master.volume < -3,
    'the master down',
    'Change master volume',
  );
  expect(now.song.reverb.volume).toBeLessThan(-3);

  // SIZE 60 % → 80 % (up 32 px = 0.2 of a turn); CEILING -1 dB → -4 dB (down 40 px).
  await dragBy(screen, reverb.getByRole('slider', { name: 'SIZE' }), 0, -32);
  now = await oneStep(
    stack,
    now,
    (s) => Math.abs(s.reverb.effects.find((e) => e.type === 'reverb')!.params.size! - 80) < 1,
    'reverb size 80',
    'Change effect',
  );
  await dragBy(screen, master.getByRole('slider', { name: 'CEILING' }), 0, 40);
  now = await oneStep(
    stack,
    now,
    (s) => Math.abs(s.master.effects.find((e) => e.type === 'limiter')!.params.ceiling! + 4) < 0.2,
    'ceiling -4 dB',
    'Change effect',
  );
  await expectQuiet(stack, screen);
});

test('the effect editor: open a slot, Later, Earlier, + Add after it, Remove, ✕', async ({
  stack,
}) => {
  const id = track((await snap(stack)).song, 'GUITAR').id;
  await stack.cmd('effect.add', { target: id, type: 'eq' });
  await stack.cmd('effect.add', { target: id, type: 'compressor' });
  const screen = await openWindow(stack);
  const page = screen.page;
  const strip = page.getByRole('group', { name: 'GUITAR channel' });
  const editor = (name: string) => page.getByRole('dialog', { name: `${name} on GUITAR` });
  const before = await snap(stack);
  expect(fxOrder(before.song)).toBe('eq,compressor');

  await strip.getByRole('button', { name: 'EQ: open the editor' }).click();
  await expect(editor('EQ')).toBeVisible();
  await expect(
    editor('EQ').getByRole('button', { name: 'Move earlier in the chain' }),
  ).toBeDisabled();
  await editor('EQ').getByRole('button', { name: 'Move later in the chain' }).click();
  let now = await oneStep(
    stack,
    before,
    (s) => fxOrder(s) === 'compressor,eq',
    'EQ last',
    'Move effect',
  );
  await editor('EQ').getByRole('button', { name: 'Move earlier in the chain' }).click();
  now = await oneStep(stack, now, (s) => fxOrder(s) === 'eq,compressor', 'EQ first again');

  // + Add after the EQ: a DELAY between the two, and its editor opens.
  await editor('EQ').getByRole('button', { name: 'Add an effect after this one' }).click();
  await page
    .getByRole('menu', { name: 'Add an effect' })
    .getByRole('menuitem', { name: 'DELAY' })
    .click();
  now = await oneStep(
    stack,
    now,
    (s) => fxOrder(s) === 'eq,delay,compressor',
    'DELAY after EQ',
    'Add delay',
  );
  await expect(editor('DELAY')).toBeVisible();

  // Remove takes the DELAY away and closes its editor.
  const withDelay = now;
  await editor('DELAY').getByRole('button', { name: 'Remove' }).click();
  now = await oneStep(
    stack,
    now,
    (s) => fxOrder(s) === 'eq,compressor',
    'DELAY removed',
    'Remove effect',
  );
  await expect(editor('DELAY')).toHaveCount(0);

  // ✕ closes an editor and sends nothing.
  await strip.getByRole('button', { name: 'COMPRESSOR: open the editor' }).click();
  await editor('COMPRESSOR').getByRole('button', { name: 'Close the effect editor' }).click();
  await expect(editor('COMPRESSOR')).toHaveCount(0);
  expect((await snap(stack)).rev).toBe(now.rev);

  await undoOnce(screen, stack, withDelay, 'Remove');
  await expectQuiet(stack, screen);
});
