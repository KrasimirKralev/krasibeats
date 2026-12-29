import type { Page } from '@playwright/test';
import { charShows, drag, expect, openApp, test } from './helpers.ts';
import type { MockCore } from './mock-core.ts';

test('Ctrl+K opens the agent; it drags by its header; Esc closes it', async ({ page, core }) => {
  await openApp(page, core);
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(agent).toBeVisible();
  await expect(agent.getByRole('textbox', { name: 'Tell the agent' })).toBeFocused();

  const before = await agent.boundingBox();
  const grip = await agent.locator('.grip').boundingBox();
  if (!before || !grip) throw new Error('no agent');
  await drag(page, [grip.x + 10, grip.y + 5], [grip.x - 290, grip.y + 105], 10);
  const after = await agent.boundingBox();
  expect(Math.round((after?.x ?? 0) - before.x)).toBe(-300);
  expect(Math.round((after?.y ?? 0) - before.y)).toBe(100);

  await page.keyboard.press('Escape');
  await expect(agent).toHaveCount(0);
  await page.getByRole('button', { name: 'Agent (Ctrl+K)' }).click();
  await expect(agent).toBeVisible();
  expect(Math.round((await agent.boundingBox())?.x ?? 0)).toBe(Math.round(after?.x ?? -1));
  await agent.getByRole('button', { name: 'Close the agent (Esc)' }).click();
  await expect(agent).toHaveCount(0);
  expect(core.edits()).toEqual([]);
});

/** The agent pop-up open at a window size, with a check that it is whole inside the window. */
async function agentAt(page: Page, core: MockCore, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent).toBeVisible();
  const inside = async () => {
    const b = (await agent.boundingBox())!;
    const { w, h } = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    return b.x >= 0 && b.y >= 0 && b.x + b.width <= w && b.y + b.height <= h;
  };
  const grip = async () => {
    const g = (await agent.locator('.grip').boundingBox())!;
    return [g.x + 10, g.y + 5] as [number, number];
  };
  return { agent, inside, grip };
}

test('the agent pop-up stays inside a window made smaller', async ({ page, core }) => {
  const { agent, inside, grip } = await agentAt(page, core, 1440, 900);
  // Moved a little right and down, then the window is made 1280x720.
  const from = await grip();
  await drag(page, from, [from[0] + 60, from[1] + 100], 6);
  expect(await inside()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(inside).toBe(true);
  // Its text box takes typing and ✕ closes it with the mouse.
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27', { timeout: 2000 });
  await expect(input).toHaveValue('tighten bars 25-27');
  await agent.getByRole('button', { name: 'Close the agent (Esc)' }).click({ timeout: 2000 });
  await expect(agent).toHaveCount(0);
});

test('a drag cannot push the agent pop-up out of the window', async ({ page, core }) => {
  const { agent, inside, grip } = await agentAt(page, core, 1280, 720);
  // Hard into the bottom-right corner, then the top-left: it stops at the window's edges.
  await drag(page, await grip(), [1275, 715], 10);
  expect(await inside()).toBe(true);
  await drag(page, await grip(), [2, 2], 10);
  expect(await inside()).toBe(true);
  await agent.getByRole('button', { name: 'Close the agent (Esc)' }).click({ timeout: 2000 });
  await expect(agent).toHaveCount(0);
});

test('send a message: the reply streams in with UNDO and PLAY IT', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  // Typing a space in the box must not start playback.
  await input.pressSequentially('tighten bars 25-27 on Rhythm');
  await input.press('Enter');
  expect((await core.waitFor('agent.send')).args).toEqual({ text: 'tighten bars 25-27 on Rhythm' });
  await expect(input).toHaveValue('');
  await expect(agent.locator('.me')).toHaveText(['tighten bars 25-27 on Rhythm']);
  const reply = agent.locator('.ai').nth(0);
  await expect(reply).toContainText('Done: 14 hits moved onto the 1/16 grid in bars 25-27.');
  const undo = reply.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeEnabled();
  // What it did, from the core's labels of the steps it took.
  await expect(reply.locator('.did')).toHaveText('Move 14 hits');
  await reply.getByRole('button', { name: 'Play it' }).click();
  expect((await core.waitFor('transport.play')).args).toEqual({ from: 96 });

  // A second message keeps the conversation; the first reply's UNDO is no longer the latest.
  await input.fill('make the chorus vocals louder');
  await input.press('Enter');
  expect((await core.waitFor('agent.send', 2)).args).toEqual({
    text: 'make the chorus vocals louder',
    conversationId: 'conv-1',
  });
  const second = agent.locator('.ai').nth(1);
  await expect(second).toContainText('VOCALS +3 dB in bars 29-36.');
  await expect(second.locator('.did')).toHaveText('Volume VOCALS +3 dB');
  const undoSecond = second.getByRole('button', { name: 'Undo' });
  await expect(undoSecond).toBeEnabled();
  await expect(undo).toBeDisabled();
  await expect(undo).toHaveAttribute('title', /changed after this reply/);

  await undoSecond.click();
  await core.waitFor('undo');
  await expect(undoSecond).toBeDisabled();
  // It is undone: nothing newer stands in the way, as the words for the first one said.
  await expect(undoSecond).toHaveAttribute('title', 'Nothing of this reply is left to undo');
  await expect(undo).toBeEnabled();
  expect(core.edits().map((c) => c.name)).toEqual([
    'agent.send',
    'transport.play',
    'agent.send',
    'undo',
  ]);
});

test('a double-click on the reply UNDO undoes only the agent step', async ({ page, core }) => {
  await openApp(page, core);
  // The user's own edit, before the agent's turn: a second UNDO would take it away.
  await page.getByRole('button', { name: 'Add an audio track' }).click();
  await core.waitFor('track.add');
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27 on Rhythm');
  await input.press('Enter');
  const undo = agent.locator('.ai').nth(0).getByRole('button', { name: 'Undo' });
  await expect(undo).toBeEnabled();
  await undo.dblclick();
  await core.waitFor('undo');
  await page.waitForTimeout(500);
  expect(core.edits().filter((c) => c.name === 'undo')).toHaveLength(1);
  expect(core.song.tracks.some((t) => t.name === 'AUDIO')).toBe(true);
  await expect(undo).toBeDisabled();
});

test('Enter while the agent works keeps the text; STOP cancels the turn', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  core.holdAgent(true);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27');
  await input.press('Enter');
  await core.waitFor('agent.send');
  await input.fill('and the chorus');
  await input.press('Enter');
  await expect(input).toHaveValue('and the chorus');
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['agent.send']);
  await agent.getByRole('button', { name: 'Stop' }).click();
  expect((await core.waitFor('agent.cancel')).args).toEqual({ conversationId: 'conv-1' });
  await expect(agent.locator('.ai').last()).toContainText('Stopped.');
  await expect(agent.getByRole('button', { name: 'Send' })).toBeVisible();
});

test('a turn lost in a core restart is closed after the reconnect', async ({ page, core }) => {
  await openApp(page, core);
  core.holdAgent(true);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27');
  await input.press('Enter');
  await expect(agent.getByRole('button', { name: 'Stop' })).toBeVisible();
  core.forgetAgent();
  core.dropEvents();
  await expect(agent.getByRole('button', { name: 'Send' })).toBeVisible({ timeout: 5000 });
  await expect(agent.locator('.ai').last()).toContainText(/connection/i);
  core.holdAgent(false);
  await input.fill('make the chorus vocals louder');
  await input.press('Enter');
  await core.waitFor('agent.send', 2);
});

test('STOP frees the panel when the core has no such turn any more', async ({ page, core }) => {
  await openApp(page, core);
  core.holdAgent(true);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27');
  await input.press('Enter');
  await expect(agent.getByRole('button', { name: 'Stop' })).toBeVisible();
  core.forgetAgent();
  await agent.getByRole('button', { name: 'Stop' }).click();
  await core.waitFor('agent.cancel');
  await expect(agent.getByRole('button', { name: 'Send' })).toBeVisible();
  await expect(agent.locator('.ai').last()).toContainText('Stopped.');
});

test('after SEND or a chip the keys go on to the input, not the song', async ({ page, core }) => {
  await openApp(page, core);
  core.holdAgent(true);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27');
  await agent.getByRole('button', { name: 'Send' }).click();
  await core.waitFor('agent.send');
  await expect(input).toBeFocused();
  // Enter keeps the text for later, Space is a space: no STOP, no playback.
  await page.keyboard.type('and the chorus');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('and the chorus');

  core.forgetAgent();
  await agent.getByRole('button', { name: 'Stop' }).click();
  await expect(agent.getByRole('button', { name: 'Send' })).toBeVisible();
  await input.fill('');
  await agent.getByRole('button', { name: 'LOOP CHORUS' }).click();
  await core.waitFor('agent.send', 2);
  await expect(input).toBeFocused();
  await page.keyboard.type('x y');
  await page.keyboard.press('Backspace');
  await expect(input).toHaveValue('x ');
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['agent.send', 'agent.cancel', 'agent.send']);
});

test('in the transcript the song keys rest and Ctrl+C copies the words', async ({ page, core }) => {
  await openApp(page, core);
  await page.evaluate(() => {
    document.addEventListener('copy', () => {
      (window as unknown as { copied: string }).copied = String(getSelection());
    });
  });
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27');
  await input.press('Enter');
  const words = agent.locator('.ai p').first();
  await expect(words).toContainText('14 hits moved');
  await words.click({ clickCount: 3 });
  await page.keyboard.press('Control+c');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { copied?: string }).copied))
    .toContain('14 hits moved');
  await page.keyboard.press('Space');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('KeyW');
  await page.waitForTimeout(200);
  expect(core.edits().map((c) => c.name)).toEqual(['agent.send']);
  await expect(agent).toBeVisible();
});

/** The agent open after one turn, its reply with UNDO and PLAY IT. */
async function agentAfterTurn(page: Page, core: MockCore) {
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  const input = agent.getByRole('textbox', { name: 'Tell the agent' });
  await input.fill('tighten bars 25-27 on Rhythm');
  await input.press('Enter');
  const reply = agent.locator('.ai').first();
  await expect(reply.getByRole('button', { name: 'Undo' })).toBeEnabled();
  const count = (name: string) => core.commands.filter((c) => c.name === name).length;
  return { agent, input, reply, count, playing: page.locator('.t-play') };
}

test('Space after PLAY IT stops the song instead of pressing PLAY IT again', async ({
  page,
  core,
}) => {
  const { reply, count, playing } = await agentAfterTurn(page, core);
  const playIt = reply.getByRole('button', { name: 'Play it' });
  await playIt.click();
  await core.waitFor('transport.play');
  await expect(playing).toHaveText('■ STOP');
  await expect(playIt).toBeFocused();
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  // Pressed again, PLAY IT restarted the song at the marker and it never stopped.
  expect(count('transport.play')).toBe(1);
  await expect.poll(() => count('transport.stop')).toBe(1);
  await expect(playing).toHaveText('▶ PLAY');
});

// Each button of the pop-up with the keyboard focus on it: Space starts the song and stops it,
// and the button does nothing.
const FOCUSED = [
  { label: 'UNDO', name: 'Undo' },
  { label: 'POP OUT', name: 'Pop out into its own window' },
  { label: 'the close button', name: 'Close the agent (Esc)' },
  { label: 'a chip', name: 'LOOP CHORUS' },
  { label: 'SEND', name: 'Send' },
];
for (const { label, name } of FOCUSED) {
  test(`Space on a focused ${label} plays and stops; the button does nothing`, async ({
    page,
    core,
  }) => {
    const { agent, input, count, playing } = await agentAfterTurn(page, core);
    let popups = 0;
    page.on('popup', () => (popups += 1));
    await input.fill('make the chorus vocals louder');
    await agent.getByRole('button', { name, exact: true }).focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    // What the button would have done: no undo, no pop-out window, no message, still open.
    expect(count('undo')).toBe(0);
    expect(popups).toBe(0);
    expect(count('agent.send')).toBe(1);
    await expect(agent).toBeVisible();
    await expect(input).toHaveValue('make the chorus vocals louder');
    await expect.poll(() => count('transport.play')).toBe(1);
    await expect(playing).toHaveText('■ STOP');
    await page.keyboard.press('Space');
    await expect.poll(() => count('transport.stop')).toBe(1);
    await expect(playing).toHaveText('▶ PLAY');
  });
}

test('UNDO clicked greys out under the focus, and Space still plays', async ({ page, core }) => {
  const { reply, count, playing } = await agentAfterTurn(page, core);
  const undo = reply.getByRole('button', { name: 'Undo' });
  await undo.click();
  await core.waitFor('undo');
  await expect(undo).toBeDisabled();
  await page.keyboard.press('Space');
  await expect.poll(() => count('transport.play')).toBe(1);
  await expect(playing).toHaveText('■ STOP');
  expect(count('undo')).toBe(1);
});

test('a chip sends its phrase', async ({ page, core }) => {
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  await page
    .getByRole('dialog', { name: 'Agent' })
    .getByRole('button', { name: 'BOUNCE MIX' })
    .click();
  expect((await core.waitFor('agent.send')).args).toEqual({ text: 'bounce mix' });
  await expect(page.locator('.agent .ai').last()).toContainText('Rendering the mix to an MP3');
  await expect(page.locator('.ain .send')).toHaveText('Send');
  // It only read the song: no "did" line and nothing to undo.
  await expect(page.locator('.agent .ai').last().locator('.did')).toHaveCount(0);
  await expect(page.locator('.agent .ai').last().getByRole('button', { name: 'Undo' })).toHaveCount(
    0,
  );
});

test('POP OUT opens the agent alone in its own window with the same conversation', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await agent.getByRole('textbox', { name: 'Tell the agent' }).fill('tighten bars 25-27');
  await agent.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
  await expect(agent.locator('.ai').last()).toContainText('14 hits moved');
  const popup = page.waitForEvent('popup');
  await agent.getByRole('button', { name: 'Pop out into its own window' }).click();
  const win = await popup;
  await expect(agent).toHaveCount(0);
  expect(new URL(win.url()).hash).toBe(`#view=agent&t=${core.token}`);
  const panel = win.getByRole('dialog', { name: 'Agent' });
  await expect(panel).toBeVisible();
  await expect(win.locator('.arr')).toHaveCount(0);
  await expect(panel.locator('.me')).toHaveText(['tighten bars 25-27']);
  await panel
    .getByRole('textbox', { name: 'Tell the agent' })
    .fill('make the chorus vocals louder');
  await panel.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
  expect((await core.waitFor('agent.send', 2)).args.conversationId).toBe('conv-1');
  await expect(panel.locator('.ai').last()).toContainText('VOCALS +3 dB');
});

for (const [key, does, command] of [
  ['F9', 'stops a take', 'transport.stop'],
  ['F10', 'starts a take again', 'transport.retake'],
] as const) {
  test(`${key} in the agent’s own window ${does}; it starts none, the cursor is not there`, async ({
    page,
    core,
  }) => {
    await page.goto(`${core.url}/#view=agent&t=${core.token}`);
    const field = page.getByRole('textbox', { name: 'Tell the agent' });
    await field.fill('louder');
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    expect(core.edits()).toEqual([]);
    core.emit('transport', {
      playing: true,
      recording: true,
      countIn: false,
      looping: false,
      beat: 97,
    });
    // This window shows nothing of a take, so the key is tried until the event is in.
    await expect
      .poll(async () => {
        if (core.edits().length === 0) await page.keyboard.press(key);
        return core.edits().map((c) => c.name);
      })
      .toEqual([command]);
    await expect(field).toHaveValue('louder');
  });
}

// F6 (real agent turns): a reply's line breaks collapsed into one run-on
// paragraph. Each line stays a line, in both styles; the pop-up keeps its size.
for (const style of ['cream', 'night'] as const) {
  test(`${style}: a reply written in lines keeps its lines`, async ({ page, core }) => {
    await openApp(page, core, { style });
    await page.keyboard.press('Control+k');
    const agent = page.getByRole('dialog', { name: 'Agent' });
    const size = await agent.boundingBox();
    const input = agent.getByRole('textbox', { name: 'Tell the agent' });
    await input.fill('what is in this song?');
    await input.press('Enter');
    const words = agent.locator('.ai p').first();
    await expect(words).toContainText('RHYTHM: guitar');
    // innerText is the text as drawn: a collapsed break reads as a space.
    expect(await words.innerText()).toBe(
      'RHYTHM: guitar, bars 17-36.\n2 TRACK: a second guitar, bars 17-36.\nDRUMS: bars 17-36.',
    );
    const lines = await words.evaluate((el) => {
      const tops = new Set<number>();
      const range = document.createRange();
      range.selectNodeContents(el);
      for (const r of range.getClientRects()) tops.add(Math.round(r.top));
      return tops.size;
    });
    expect(lines).toBe(3);
    expect(await agent.boundingBox()).toEqual(size);
  });
}

// Two chips for the parts that follow a recording.
const DRUMS_RHYTHM =
  'Write drums that follow the track "RHYTHM": listen to it first, play on its beats and leave ' +
  'its breaks and pauses silent.';
const BASS_PICK =
  'Write a bass line that follows my guitar: pick the guitar recording, play its riff an octave ' +
  'lower, like a bass player, and rest in its breaks and pauses.';
const CHIP_LABELS = [
  'LOOP CHORUS',
  'CLEAN NOISE',
  'BOUNCE MIX',
  'DRUMS FOR THE GUITAR',
  'BASS FOR THE GUITAR',
];

test('DRUMS FOR THE GUITAR names the chosen audio track; its words show on hover', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.locator('.hname', { hasText: 'RHYTHM' }).click();
  await expect(page.locator('.hd.selected .hname')).toHaveText('RHYTHM');
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent.locator('.chips button')).toHaveText(CHIP_LABELS);
  const drums = agent.getByRole('button', { name: 'DRUMS FOR THE GUITAR' });
  await expect(drums).toHaveAttribute('title', DRUMS_RHYTHM);
  await drums.click();
  expect((await core.waitFor('agent.send')).args).toEqual({ text: DRUMS_RHYTHM });
  await expect(agent.locator('.me')).toHaveText([DRUMS_RHYTHM]);
  // The chip sends; the input keeps the focus for what is typed next (as the other chips).
  await expect(agent.getByRole('textbox', { name: 'Tell the agent' })).toBeFocused();
});

test('with no track chosen, BASS FOR THE GUITAR asks the agent to pick the guitar recording', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await expect(page.locator('.hd.selected')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await agent.getByRole('button', { name: 'BASS FOR THE GUITAR' }).click();
  expect((await core.waitFor('agent.send')).args).toEqual({ text: BASS_PICK });
});

test('the five chips show whole in the pop-up at 1280×720, also at its shortest', async ({
  page,
  core,
}) => {
  const { agent, grip } = await agentAt(page, core, 1280, 720);
  const whole = async () => {
    const box = (await agent.boundingBox())!;
    for (const name of CHIP_LABELS) {
      const b = (await agent.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(b.x, name).toBeGreaterThanOrEqual(box.x);
      expect(b.x + b.width, name).toBeLessThanOrEqual(box.x + box.width);
      expect(b.y + b.height, name).toBeLessThanOrEqual(box.y + box.height);
      expect(await charShows(page, '.agent .chips', name), name).toBe(true);
    }
    const input = (await agent.getByRole('textbox', { name: 'Tell the agent' }).boundingBox())!;
    expect(input.y + input.height).toBeLessThanOrEqual(box.y + box.height);
    // The transcript keeps room for a few lines.
    expect((await agent.locator('.msgs').boundingBox())!.height).toBeGreaterThan(100);
  };
  await whole();
  // Down to the window's foot: the pop-up at its shortest.
  await drag(page, await grip(), [600, 715], 10);
  await whole();
});
