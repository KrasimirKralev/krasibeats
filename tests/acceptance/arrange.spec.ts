// The keys of the timeline on the real window: clips moved by Alt+← and Alt+→. The song on the
// disk and the sound the engine plays are the proof.
import { BAR, expect, openWindow, test } from './fixture.ts';
import type { Stack } from './stack.ts';
import { clipAt } from './sweep-kit.ts';
import { mono, riseOnsets } from './wav.ts';

const SR = 48000;

/** Undo steps, the newest last. */
const steps = async (stack: Stack) =>
  (await stack.cmd<{ undo: { label: string }[] }>('history')).undo.map((u) => u.label);

test('Alt+Shift+→ three times: the sound comes 30 ms later, one undo step; Alt+← by the grid', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const [guitar, vocals] = ['GUITAR', 'VOCALS'].map((n) => song.tracks.find((t) => t.name === n)!);
  // A short sound on VOCALS a second before the one on GUITAR: the gap is what the keys change.
  await stack.placeTone(vocals!.id, 2, 1, { hz: 880, burstMs: 120, name: 'mark' });
  await stack.placeTone(guitar!.id, 4, 4, { hz: 440, burstMs: 120, name: 'riff' });
  const gap = async (name: string) => {
    const cap = mono(await stack.capture(name, () => stack.playFor(1, 2.6)));
    const on = riseOnsets(cap, SR);
    expect(on).toHaveLength(2);
    return (on[1]! - on[0]!) / SR;
  };
  const screen = await openWindow(stack);
  const { page } = screen;
  const at = (beat: number) =>
    stack.diskSong((s) => {
      const clip = s.tracks.find((t) => t.id === guitar!.id)!.clips[0]!;
      return Math.abs(clip.start - beat) < 1e-6;
    }, `the clip at beat ${beat}`);
  const before = await gap('before');
  const had = await steps(stack);

  await clipAt(stack, screen, 0, 5, BAR);
  await page.mouse.click(await screen.beatX(5), await screen.laneY(0, BAR));
  for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+Shift+ArrowRight');
  await expect(page.locator('.notice')).toHaveText('RIFF: 30 ms later');
  // 30 ms are 0.06 beats at 120 bpm.
  await at(4.06);
  expect(await steps(stack)).toEqual([...had, 'Move clip']);
  expect((await gap('after')) - before).toBeCloseTo(0.03, 3);

  for (let i = 0; i < 2; i++) await page.keyboard.press('Alt+ArrowLeft');
  await at(3.56);
  await page.keyboard.press('Control+z');
  await at(4.06);
  await page.keyboard.press('Control+z');
  await at(4);
  expect(await steps(stack)).toEqual(had);
});
