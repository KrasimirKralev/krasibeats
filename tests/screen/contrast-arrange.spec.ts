// The timeline's own controls against what is behind them, in both styles (WCAG AA): the clip's
// part of the right-click menu, a name being typed, a fade in the hand.
import { lowIn } from './contrast-audit.ts';
import { beatX, expect, holdTime, laneY, openApp, test } from './helpers.ts';

for (const style of ['cream', 'night'] as const) {
  test(`${style}: the clip menu, a clip’s name and its fades are readable (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    const menu = page.getByRole('menu', { name: 'Edit' });
    const low: string[] = [];
    const openOn = async (beat: number, row: number) => {
      await page.mouse.click(await beatX(page, beat), await laneY(page, row, 50), {
        button: 'right',
      });
      await expect(menu).toBeVisible();
    };

    // VOCALS holds a clip with three takes: every row there is.
    await openOn(88, 4);
    await expect(menu.getByRole('menuitemradio')).toHaveCount(3);
    low.push(...(await lowIn(page, 'the menu of a clip with takes')));
    await menu.getByRole('button', { name: 'Fade in up' }).hover();
    low.push(...(await lowIn(page, 'a number under the pointer')));
    await menu.getByRole('spinbutton', { name: 'Gain' }).click();
    await expect(menu.getByRole('textbox', { name: 'Gain' })).toBeFocused();
    low.push(...(await lowIn(page, 'a number being typed')));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Two clips: the line that says why the rows of one clip are off.
    await page.mouse.click(await beatX(page, 100), await laneY(page, 0, 20));
    await page.keyboard.down('Shift');
    await page.mouse.click(await beatX(page, 104), await laneY(page, 2, 20));
    await page.keyboard.up('Shift');
    await openOn(104, 2);
    await expect(menu).toContainText('one clip at a time');
    low.push(...(await lowIn(page, 'the menu of several clips')));
    await page.keyboard.press('Escape');

    await page.mouse.click(await beatX(page, 70), await laneY(page, 2, 50));
    await openOn(104, 2);
    await menu.getByRole('menuitem', { name: 'RENAME' }).click();
    await expect(page.getByRole('textbox', { name: 'Clip name' })).toBeFocused();
    low.push(...(await lowIn(page, 'a clip’s name being typed')));
    await page.keyboard.press('Escape');

    const grip = page.locator('.clip[data-clip-id="c180"] [data-fade-grip="in"]');
    const box = (await grip.boundingBox())!;
    await page.mouse.move(box.x + 6, box.y + 6);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 6, { steps: 4 });
    await expect(page.locator('.fadetag')).toBeVisible();
    low.push(...(await lowIn(page, 'a fade in the hand')));
    await page.keyboard.press('Escape');
    await page.mouse.up();

    // LEAD's first clip with Ctrl held: the copy in the hand, over the clip after it.
    await page.keyboard.down('Control');
    await page.mouse.move(await beatX(page, 100), await laneY(page, 2, 20));
    await page.mouse.down();
    await page.mouse.move(await beatX(page, 108), await laneY(page, 2, 20), { steps: 4 });
    await expect(page.locator('.clip.ghost')).toHaveCount(1);
    low.push(...(await lowIn(page, 'a copy in the hand')));
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Control');
    expect(low).toEqual([]);
  });

  test(`${style}: markers are readable on the ruler, in the loop and in the hand (AA)`, async ({
    page,
    core,
  }) => {
    core.song.markers = [
      { id: 'a', beat: 72, name: 'VERSE' },
      { id: 'b', beat: 124, name: 'IN THE LOOP' },
    ];
    await page.clock.install();
    await openApp(page, core, { style });
    const flag = (name: string) => page.locator('.marker').filter({ hasText: name });
    const low = await lowIn(page, 'markers');
    await flag('VERSE').hover();
    low.push(...(await lowIn(page, 'a marker under the pointer')));
    await flag('IN THE LOOP').hover();
    low.push(...(await lowIn(page, 'a marker in the loop under the pointer')));
    await flag('VERSE').dblclick();
    await expect(page.getByRole('textbox', { name: 'Marker name' })).toBeFocused();
    low.push(...(await lowIn(page, 'a marker’s name being typed')));
    await page.keyboard.press('Escape');
    // The clicks took the cursor to VERSE, where one marker is enough.
    await page.keyboard.press('ArrowRight');
    // Held: a notice that is gone when the words are measured would pass unread.
    await holdTime(page);
    await page.keyboard.press('KeyK');
    await expect(page.locator('.notice')).toContainText('MARKER 1');
    low.push(...(await lowIn(page, 'the notice of a new marker')));
    expect(low).toEqual([]);
  });

  test(`${style}: sound files over the song and on their way are readable (AA)`, async ({
    page,
    core,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as { kbShell: object }).kbShell = {
        pathForFile: (file: File) => `/files/${file.name}`,
      };
    });
    await openApp(page, core, { style });
    const send = async (type: 'dragover' | 'drop', beat: number, row: number) => {
      const p = { type, x: await beatX(page, beat), y: await laneY(page, row) };
      await page.evaluate(({ type, x, y }) => {
        const dataTransfer = new DataTransfer();
        for (const name of ['riff.wav', 'notes.txt']) dataTransfer.items.add(new File(['x'], name));
        document
          .elementFromPoint(x, y)!
          .dispatchEvent(
            new DragEvent(type, { dataTransfer, clientX: x, clientY: y, bubbles: true }),
          );
      }, p);
    };
    await send('dragover', 104, 2);
    await expect(page.locator('.dropin-tag')).toHaveText(/^2 NEW TRACKS UNDER LEAD/);
    const low = await lowIn(page, 'files held over a clip');
    core.holdCommand('audio.import', true);
    await send('drop', 72, 2);
    await expect(page.locator('.dropin-tag')).toHaveText('IMPORTING 2 FILES…');
    low.push(...(await lowIn(page, 'files being read')));
    core.holdCommand('audio.import', false);
    await expect(page.locator('.toasts')).toContainText('Not imported: notes.txt');
    low.push(...(await lowIn(page, 'what came of it')));
    expect(low).toEqual([]);
  });

  test(`${style}: the track menu’s lines and the word on a doubled track are readable (AA)`, async ({
    page,
    core,
  }) => {
    await openApp(page, core, { style });
    const menu = page.getByRole('menu', { name: /^Track / });
    const open = (trackId: string) =>
      page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });
    await open('t5');
    await expect(menu).toContainText('Only an audio track can be doubled');
    const low = await lowIn(page, 'the menu of a drum track');
    await open('t24');
    await menu.getByRole('menuitem', { name: 'DOUBLE TRACK' }).hover();
    low.push(...(await lowIn(page, 'the menu of an audio track')));
    await menu.getByRole('menuitem', { name: 'DOUBLE TRACK' }).click();
    await expect(page.locator('.notice')).toContainText('for your second take');
    low.push(...(await lowIn(page, 'a doubled track')));
    expect(low).toEqual([]);
  });

  test(`${style}: TAP, its blink and a tapped tempo are readable (AA)`, async ({ page, core }) => {
    await page.clock.install();
    await openApp(page, core, { style });
    await holdTime(page);
    await page.getByRole('button', { name: 'Tap the tempo (T)' }).hover();
    const low = await lowIn(page, 'TAP under the pointer');
    // The blink of one tap, held for the audit.
    await page.addStyleTag({ content: '.t-tap { animation-duration: 1000s !important; }' });
    for (let i = 0; i < 4; i++) {
      await page.clock.runFor(467);
      await page.keyboard.press('t');
    }
    await expect(page.locator('.t-tempo b')).toHaveText('128.5');
    await expect(page.locator('.notice')).toContainText('stop to set it');
    low.push(...(await lowIn(page, 'the tap that makes a tempo')));
    expect(low).toEqual([]);
  });

  test(`${style}: QUANTIZE and its menu are readable (AA)`, async ({ page, core }) => {
    await openApp(page, core, { style });
    await page.locator('.lanes .clip[data-clip-id="c419"]').dblclick({ position: { x: 60, y: 8 } });
    await page.getByRole('button', { name: 'Quantize' }).click();
    const menu = page.getByRole('menu', { name: 'Quantize' });
    await menu.getByRole('menuitem', { name: '1/8', exact: true }).hover();
    const low = await lowIn(page, 'the menu of QUANTIZE');
    await menu.getByRole('menuitem', { name: '1/8', exact: true }).click();
    await expect(page.locator('.notice')).toContainText('Quantized to 1/8');
    low.push(...(await lowIn(page, 'quantized')));
    expect(low).toEqual([]);
  });
}
