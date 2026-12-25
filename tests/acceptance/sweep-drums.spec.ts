// Sweep, the drum grid: open a drum clip, remove a hit, change its velocity, the grid's keys and
// resolution, Close; on the real window with the real core, each checked on the core.
import { BODY, expect, openWindow, test, type Screen } from './fixture.ts';
import { expectQuiet, oneStep, snap, track, undoOnce, type Snap } from './sweep-kit.ts';
import { until, type Stack } from './stack.ts';

const notes = (s: Snap['song']) => {
  const clip = track(s, 'DRUMS').clips[0];
  return clip?.kind === 'drums'
    ? clip.notes.map((n) => [n.beat, n.drum, n.velocity] as const).sort((a, b) => a[0] - b[0])
    : [];
};

/** A 4-bar drum clip at bar 1 with `hits`, made through the API (setup, not a gesture). */
async function drumClip(stack: Stack, hits: { beat: number; drum: string; velocity: number }[]) {
  const drumsId = track((await snap(stack)).song, 'DRUMS').id;
  const { clipId } = await stack.cmd<{ clipId: string }>('drums.addClip', {
    trackId: drumsId,
    start: 0,
    length: 16,
  });
  for (const h of hits) await stack.cmd('drums.addNote', { clipId, ...h });
  return clipId;
}

/** A double-click on the drum clip's body opens its grid; nothing is sent. */
async function openGrid(screen: Screen, stack: Stack) {
  const rev = (await snap(stack)).rev;
  await screen.page.mouse.dblclick(await screen.beatX(6), await screen.laneY(2, BODY));
  await expect(screen.page.getByRole('grid', { name: /^Drum hits/ })).toBeVisible();
  expect((await snap(stack)).rev).toBe(rev);
}

test('double-click opens a drum clip; drag a hit for velocity, click it away; Close', async ({
  stack,
}) => {
  await drumClip(stack, [{ beat: 1, drum: 'kick', velocity: 80 }]);
  const screen = await openWindow(stack);
  const page = screen.page;
  await openGrid(screen, stack);
  const before = await snap(stack);
  expect(notes(before.song)).toEqual([[1, 'kick', 80]]);

  // The hit at beat 1 is column 4 on the 1/16 grid. Up 20 px: velocity 80 → 100.
  const cell = page.locator('.drums [data-drum="kick"][data-col="4"]');
  await expect(cell).toHaveAttribute('data-velocity', '80');
  const box = (await cell.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await screen.drag([x, y], [x, y - 20], 8);
  const louder = await oneStep(
    stack,
    before,
    (s) => notes(s)[0]?.[2] === 100,
    'velocity 100',
    'Change velocity',
  );
  await expect(cell).toHaveAttribute('data-velocity', '100');

  await cell.click();
  await oneStep(stack, louder, (s) => notes(s).length === 0, 'the hit removed', 'Remove hit');
  await expect(cell).toHaveAttribute('data-velocity', '');
  await undoOnce(screen, stack, louder, 'the removal');
  await expect(cell).toHaveAttribute('data-velocity', '100');

  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.drums')).toHaveCount(0);
  await expect(page.locator('.mixer')).toBeVisible();
  await expectQuiet(stack, screen);
});

test('the grid by keys: arrows move, Enter adds, Delete removes the focused hit; 1/8', async ({
  stack,
}) => {
  await drumClip(stack, []);
  const screen = await openWindow(stack);
  const page = screen.page;
  await openGrid(screen, stack);
  let now = await snap(stack);
  expect(notes(now.song)).toEqual([]);

  const grid = page.getByRole('grid', { name: /^Drum hits/ });
  // Delete acts on a hit the grid shows: wait for the window to show each one, as a hand would.
  const shown = (drum: string, col: number) =>
    expect(page.locator(`.drums [data-drum="${drum}"][data-col="${col}"]`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
  await grid.focus();
  // From KICK at 1.1: two Right (beat 0.5), Enter; Down to SNARE, Enter.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  now = await oneStep(stack, now, (s) => notes(s).length === 1, 'a kick at 0.5', 'Add hit');
  expect(notes(now.song)).toEqual([[0.5, 'kick', 100]]);
  await shown('kick', 2);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  now = await oneStep(stack, now, (s) => notes(s).length === 2, 'a snare at 0.5', 'Add hit');
  await shown('snare', 2);
  // Up to the kick again; Delete removes that hit, never the clip.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Delete');
  now = await oneStep(
    stack,
    now,
    (s) => notes(s).length === 1 && notes(s)[0]![1] === 'snare',
    'the kick removed, the snare kept',
  );
  expect(track(now.song, 'DRUMS').clips).toHaveLength(1);

  // 1/8: the snare at beat 0.5 is column 1; the view changes, the song does not.
  await page.getByRole('button', { name: '1/8', exact: true }).click();
  await expect(page.locator('.drums [data-drum="snare"][data-col="1"]')).toHaveAttribute(
    'data-velocity',
    '100',
  );
  expect((await snap(stack)).rev).toBe(now.rev);
  await expectQuiet(stack, screen);
});

test('a cell holding two hits: one click removes both, two Ctrl+Z (by design)', async ({
  stack,
}) => {
  // On the 1/8 grid beats 0 and 0.125 share column 0.
  await drumClip(stack, [
    { beat: 0, drum: 'snare', velocity: 90 },
    { beat: 0.125, drum: 'snare', velocity: 70 },
  ]);
  const screen = await openWindow(stack);
  const page = screen.page;
  await openGrid(screen, stack);
  await page.getByRole('button', { name: '1/8', exact: true }).click();
  const before = await snap(stack);
  expect(notes(before.song)).toHaveLength(2);

  await page.locator('.drums [data-drum="snare"][data-col="0"]').click();
  // docs/design-decisions.md: clicking a cell with hits removes all of them (one command each).
  const gone = await until(async () => {
    const s = await snap(stack);
    return notes(s.song).length === 0 && s.undo.length === before.undo.length + 2 ? s : null;
  }, 'both hits gone, one step each');
  expect(gone.undo.slice(-2)).toEqual(['Remove hit', 'Remove hit']);
  await screen.focusSong();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await until(async () => notes((await snap(stack)).song).length === 2, 'both hits back');
  await expectQuiet(stack, screen);
});
