// MP3 export from the song menu, checked with ffprobe and a decode; the agent pop-up with
// the fake `claude` (core/test/fixtures/fake-claude.ts, set in the throwaway settings.json).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, openWindow, test } from './fixture.ts';
import { frequency, rmsDb } from './wav.ts';

const SR = 48000;

test('MP3 export: 320 kb/s, titled, the song in it', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const { song, songDir } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  await stack.placeTone(guitar.id, 0, 8, { hz: 440 });
  await stack.cmd('song.rename', { name: 'Singer Mix' });
  const screen = await openWindow(stack);
  const page = screen.page;
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Export MP3' }).click();
  const saved = page.getByText(/^Saved: /);
  await expect(saved).toBeVisible({ timeout: 60_000 });
  const file = (await saved.textContent())!.replace(/^Saved: /, '').trim();
  // Never pressed here: SHOW IN FOLDER would ask the desktop's file manager.
  await expect(page.getByRole('button', { name: 'Show in folder' })).toBeVisible();
  expect(file.startsWith(join(songDir, 'exports') + '/')).toBe(true);
  // exports/<song>-<date>.mp3, the song name made safe for a file name.
  expect(file).toMatch(/\/Singer Mix-\d{8}-\d{6}\.mp3$/);
  expect(existsSync(file)).toBe(true);
  // Only the MP3 is left: the render WAV was a hidden temp.
  expect(stack.files(join(songDir, 'exports'))).toEqual([file.split('/').pop()]);

  const probe = spawnSync(
    join(stack.binDir, 'ffprobe'),
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
    { encoding: 'utf8' },
  );
  expect(probe.status).toBe(0);
  const info = JSON.parse(probe.stdout) as {
    streams: { codec_name: string; sample_rate: string; bit_rate: string }[];
    format: { duration: string; tags?: Record<string, string> };
  };
  expect(info.streams[0]).toMatchObject({ codec_name: 'mp3', sample_rate: '48000' });
  expect(Number(info.streams[0]!.bit_rate)).toBe(320_000);
  expect(info.format.tags?.title).toBe('Singer Mix');
  // Default span: beat 0 to the last clip end (4 s) + 2 s.
  expect(Math.abs(Number(info.format.duration) - 6)).toBeLessThan(0.1);

  const pcm = spawnSync(
    join(stack.binDir, 'ffmpeg'),
    ['-v', 'error', '-i', file, '-ar', String(SR), '-f', 'f32le', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  expect(pcm.status).toBe(0);
  const buf = pcm.stdout as Buffer;
  // The left channel of the interleaved stereo (ffmpeg's own mono downmix adds 3 dB).
  const both = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
  const x = both.filter((_, i) => i % 2 === 0);
  expect(Math.abs(frequency(x, SR, 0.3 * SR, 3.7 * SR) - 440)).toBeLessThan(1);
  expect(Math.abs(rmsDb(x, 0.3 * SR, 3.7 * SR) - (-6.02 - 3.01))).toBeLessThan(1.5);
  expect(rmsDb(x, 4.3 * SR, 5.7 * SR)).toBeLessThan(-60);
});

test('agent pop-up (fake claude): reply, UNDO, PLAY IT, drag, pop out, Esc', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const screen = await openWindow(stack);
  const page = screen.page;
  await screen.focusSong();
  await page.keyboard.press('Control+k');
  const agent = page.getByRole('dialog', { name: 'Agent' });
  await expect(agent).toBeVisible();
  const box = agent.getByRole('textbox', { name: 'Tell the agent' });
  await box.fill('mark the verse and the chorus');
  await box.press('Enter');
  const reply = agent.locator('.ai').last();
  await expect(reply).toContainText('Added VERSE at bar 3 and CHORUS at bar 5.', {
    timeout: 30_000,
  });
  // It really was the fake: its own log has the turn, with the strict MCP flags.
  const log = readFileSync(join(stack.logDir, 'fake-claude.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { event: string; argv?: string[] });
  expect(log.find((e) => e.event === 'start')?.argv).toContain('--strict-mcp-config');
  const marked = await stack.diskSong((s) => s.markers.length === 2, 'two markers');
  expect(marked.markers.map((m) => [m.beat, m.name])).toEqual([
    [8, 'VERSE'],
    [16, 'CHORUS'],
  ]);
  const history = await stack.cmd<{ undo: { label: string; group?: string }[] }>('history');
  expect(history.undo.at(-1)?.label).toBe('Agent: mark the verse and the chorus');

  // PLAY IT plays from what the turn touched (the first marker, beat 8).
  const play = stack.mark();
  await reply.getByRole('button', { name: 'Play it' }).click();
  const rolling = await stack.waitEvent('transport', (t) => t.playing, { since: play });
  expect(rolling.beat).toBeGreaterThanOrEqual(8);
  expect(rolling.beat).toBeLessThan(9);
  const stop = stack.mark();
  await page.getByRole('button', { name: 'Stop (Space)' }).click();
  await stack.waitEvent('transport', (t) => !t.playing, { since: stop });

  // UNDO takes the whole turn back: both markers, one step.
  await reply.getByRole('button', { name: 'Undo' }).click();
  await stack.diskSong((s) => s.markers.length === 0, 'the markers undone');
  await expect(reply.getByRole('button', { name: 'Undo' })).toBeDisabled();

  // Drag the pop-up by its head.
  const head = agent.locator('.ahead');
  const before = (await agent.boundingBox())!;
  const h = (await head.boundingBox())!;
  await screen.drag([h.x + 60, h.y + h.height / 2], [h.x - 140, h.y + h.height / 2 + 90], 8);
  const after = (await agent.boundingBox())!;
  expect(Math.round(after.x - before.x)).toBe(-200);
  expect(Math.round(after.y - before.y)).toBe(90);

  // POP OUT: its own window on #view=agent, with the conversation so far.
  const popped = stack.app!.waitForEvent('window');
  await agent.getByRole('button', { name: 'Pop out into its own window' }).click();
  const win = await popped;
  stack.watchConsole(win);
  await win.waitForLoadState('domcontentloaded');
  expect(new URL(win.url()).hash).toBe('#view=agent');
  const panel = win.getByRole('dialog', { name: 'Agent' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('.ai').last()).toContainText('Added VERSE at bar 3');
  // The popped-out window talks to the agent too.
  await panel.getByRole('textbox', { name: 'Tell the agent' }).fill('chat: how does it sound?');
  await panel.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
  await expect(panel.locator('.ai').last()).toContainText('Nothing to change', { timeout: 30_000 });

  // Esc closes the pop-up in the main window.
  await page.bringToFront();
  if (!(await agent.isVisible())) await page.keyboard.press('Control+k');
  await expect(agent).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(agent).toHaveCount(0);
  expect(stack.consoleLines).toEqual([]);
});
