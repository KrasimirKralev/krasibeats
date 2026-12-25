// Sweep, the agent pop-up with the fake agent (core/test/fixtures/fake-claude.ts, never the real
// one): the AGENT button, a chip, SEND by pointer, STOP and ✕, each checked on the core.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, openWindow, test } from './fixture.ts';
import { expectQuiet, snap } from './sweep-kit.ts';
import { until, type Stack } from './stack.ts';

const prompts = (stack: Stack) => {
  try {
    return readFileSync(join(stack.logDir, 'fake-claude.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { event: string; argv?: string[] })
      .filter((e) => e.event === 'start')
      .map((e) => e.argv?.[1] ?? '');
  } catch {
    return [];
  }
};

test('the AGENT button opens it; a chip sends its words, one undo step; ✕', async ({ stack }) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  expect(before.song.markers).toEqual([]);

  const button = page.getByRole('button', { name: 'Agent (Ctrl+K)' });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent).toBeVisible();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(agent.getByRole('textbox', { name: 'Tell the agent' })).toBeFocused();

  await agent.getByRole('button', { name: 'LOOP CHORUS' }).click();
  // The fake agent adds VERSE and CHORUS for any words but a few; the core makes it one step.
  const after = await until(
    async () => {
      const s = await snap(stack);
      return s.song.markers.length === 2 && s.undo.length === before.undo.length + 1 ? s : null;
    },
    'two markers from the agent, in one step',
    20_000,
  );
  expect(after.song.markers.map((m) => m.name).sort()).toEqual(['CHORUS', 'VERSE']);
  expect(prompts(stack).some((p) => p.includes('loop chorus'))).toBe(true);
  await expect(agent.locator('.ai').last()).toContainText('Added VERSE at bar 3');

  await agent.getByRole('button', { name: 'Close the agent (Esc)' }).click();
  await expect(agent).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expectQuiet(stack, screen);
});

test('SEND by pointer; STOP ends a turn that hangs and changes nothing', async ({ stack }) => {
  const screen = await openWindow(stack);
  const page = screen.page;
  const before = await snap(stack);
  await screen.focusSong();
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const field = agent.getByRole('textbox', { name: 'Tell the agent' });

  await field.fill('hang on a moment');
  await agent.getByRole('button', { name: 'Send' }).click();
  const stop = agent.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeVisible();
  await expect(agent.locator('.ai').last()).toContainText('Working on it.', { timeout: 15_000 });
  await stop.click();
  await expect(agent.locator('.ai').last()).toContainText('Stopped.', { timeout: 15_000 });
  await expect(agent.getByRole('button', { name: 'Send' })).toBeVisible();
  const after = await snap(stack);
  expect(after.song.markers).toEqual([]);
  expect(after.undo).toEqual(before.undo);

  // The panel works again: a chat reply comes back.
  await field.fill('chat: how is it?');
  await agent.getByRole('button', { name: 'Send' }).click();
  await expect(agent.locator('.ai').last()).toContainText('the song looks good', {
    timeout: 15_000,
  });
  expect(prompts(stack)).toEqual(
    ['hang on a moment', 'chat: how is it?'].map((p) => expect.stringContaining(p)),
  );
  await expectQuiet(stack, screen);
});
