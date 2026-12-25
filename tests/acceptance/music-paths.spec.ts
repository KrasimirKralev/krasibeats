// The music paths in the real window, against the real core and engine (virtual
// driver, nothing reaches the speakers): MAKE DRUMS FROM THIS, MAKE BASS FROM THIS, CONSOLIDATE
// CLIPS and CHECK SYNC… with FIX, each from an audio track's right-click menu. song.json on disk
// is the proof, and one Ctrl+Z takes each back.
//
// ON A NEW TRACK needs `newTrack: true` on drums.fromTrack. The sound is made here with known
// beats, a known pause and a known lateness (ground truth is made, not guessed); nothing is judged
// by ear.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DrumClip, Song } from '../../core/src/model/types.ts';
import { expect, openWindow, test, type Screen } from './fixture.ts';
import type { Stack } from './stack.ts';
import { floatWav } from './wav.ts';

const trackNamed = (s: Song, name: string) => s.tracks.find((t) => t.name === name);

/**
 * Test setup, not a gesture: a mono WAV of plucks on every beat (a decaying 110 Hz tone, the
 * root of A, with five overtones), `bars` long at the song's tempo, silent in `rest` (bars counted
 * from the clip's start, end excluded), every pluck `lateMs` after its beat. Pasted as one clip
 * at `at`; returns its id.
 */
async function placePlucks(
  stack: Stack,
  trackId: string,
  at: number,
  bars: number,
  { lateMs = 0, rest = null as [number, number] | null, name = 'plucks' } = {},
): Promise<string> {
  const { song, songDir } = await stack.song();
  const sr = song.sampleRate;
  const beat = 60 / song.tempo;
  const beats = bars * 4;
  const x = new Float32Array(Math.round(beats * beat * sr));
  for (let b = 0; b < beats; b++) {
    const bar = Math.floor(b / 4);
    if (rest && bar >= rest[0] && bar < rest[1]) continue;
    const from = Math.round((b * beat + lateMs / 1000) * sr);
    const len = Math.round(0.3 * sr);
    for (let i = 0; i < len && from + i < x.length; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 12);
      // Six harmonics, like a string: the hearing names no note for a tone with fewer than three.
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 110 * h * t) / h;
      x[from + i] = 0.3 * env * v;
    }
  }
  const file = `${name}-${Date.now()}.wav`;
  await mkdir(join(songDir, 'audio'), { recursive: true });
  await writeFile(join(songDir, 'audio', file), floatWav(x, sr));
  const { created } = await stack.cmd<{ created: string[] }>('clip.paste', {
    trackId,
    at,
    clips: [
      {
        kind: 'audio',
        name: name.toUpperCase(),
        start: 0,
        length: beats,
        gain: 0,
        fadeIn: 0,
        fadeOut: 0,
        takes: [{ id: 'x', file: `audio/${file}`, offset: 0 }],
        activeTake: 0,
      },
    ],
  });
  return created[0]!;
}

async function trackMenu(screen: Screen, trackId: string, row: string) {
  const page = screen.page;
  await page.locator(`[data-track-name="${trackId}"]`).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: /^Track / });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: new RegExp(`^${row}`) }).click();
}

test('MAKE DRUMS FROM THIS writes drums over the recording, silent in its pause; Ctrl+Z takes them back', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = trackNamed(song, 'GUITAR')!;
  const drums = trackNamed(song, 'DRUMS')!;
  // Bars 3-10 of the song (beats 8-40), with bars 5-6 of the song (the clip's 3rd and 4th) silent.
  await placePlucks(stack, guitar.id, 8, 8, { rest: [2, 4] });
  const screen = await openWindow(stack);
  await trackMenu(screen, guitar.id, 'MAKE DRUMS FROM THIS');
  await expect(screen.page.locator('.jobbadge')).toHaveText('LISTENING…');
  await expect(screen.page.locator('.toast')).toContainText('CTRL+Z undoes it', {
    timeout: 60_000,
  });
  await expect(screen.page.locator('.jobbadge')).toHaveCount(0);
  const disk = await stack.diskSong(
    (s) => (trackNamed(s, 'DRUMS')?.clips.length ?? 0) > 0,
    'a drum clip on DRUMS',
  );
  const clip = trackNamed(disk, 'DRUMS')!.clips.find((c) => c.kind === 'drums') as DrumClip;
  expect(clip.start).toBeGreaterThanOrEqual(8 - 1e-6);
  expect(clip.start + clip.length).toBeLessThanOrEqual(40 + 1e-6);
  const hits = clip.notes.map((n) => clip.start + n.beat);
  expect(hits.length).toBeGreaterThan(8);
  // The pause (song beats 16-24) stays silent; a bar's edge may hold the hit that ends a phrase.
  expect(hits.filter((b) => b > 16.5 && b < 23.5)).toEqual([]);

  await screen.page.keyboard.press('Control+z');
  await stack.diskSong(
    (s) => s.tracks.find((t) => t.id === drums.id)!.clips.length === 0,
    'Ctrl+Z takes the drums back',
  );
});

test('MAKE DRUMS over a drum clip: ON A NEW TRACK leaves it, writes on DRUMS 2; Ctrl+Z takes that back', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = trackNamed(song, 'GUITAR')!;
  const drums = trackNamed(song, 'DRUMS')!;
  await placePlucks(stack, guitar.id, 8, 8, { rest: [2, 4] });
  // The user's own drum clip over all of the guitar's bars: the drums cannot go on DRUMS as it is.
  const { clipId } = await stack.cmd<{ clipId: string }>('drums.addClip', {
    trackId: drums.id,
    start: 8,
    length: 32,
  });
  const screen = await openWindow(stack);
  const page = screen.page;
  await trackMenu(screen, guitar.id, 'MAKE DRUMS FROM THIS');
  const ask = page.getByRole('alertdialog');
  // The question names whose clips are in the way.
  await expect(ask).toContainText(/DRUMS already has clips in bars? \d/, { timeout: 60_000 });
  await ask.getByRole('button', { name: 'ON A NEW TRACK' }).click();
  await expect(page.locator('.toast')).toContainText('CTRL+Z undoes it', { timeout: 60_000 });
  const disk = await stack.diskSong(
    (s) => s.tracks.length === song.tracks.length + 1,
    'the drums on a new track',
  );
  // DRUMS keeps its clip as it was.
  expect(disk.tracks.find((t) => t.id === drums.id)!.clips.map((c) => c.id)).toEqual([clipId]);
  const added = disk.tracks.find((t) => !song.tracks.some((o) => o.id === t.id))!;
  expect([added.kind, added.name]).toEqual(['drums', 'DRUMS 2']);
  expect(added.clips).toHaveLength(1);
  expect((added.clips[0] as DrumClip).notes.length).toBeGreaterThan(8);

  // One step: the new track goes with its drums, and DRUMS still holds the user's clip.
  await page.keyboard.press('Control+z');
  const back = await stack.diskSong(
    (s) => s.tracks.length === song.tracks.length,
    'Ctrl+Z takes the new track back',
  );
  expect(back.tracks.find((t) => t.id === drums.id)!.clips.map((c) => c.id)).toEqual([clipId]);
});

test('MAKE BASS FROM THIS writes a bass take on a new BASS track; Ctrl+Z takes it back', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = trackNamed(song, 'GUITAR')!;
  await placePlucks(stack, guitar.id, 8, 8, { rest: [2, 4] });
  const screen = await openWindow(stack);
  await trackMenu(screen, guitar.id, 'MAKE BASS FROM THIS');
  await expect(screen.page.locator('.jobbadge')).toHaveText('LISTENING…');
  await expect(screen.page.locator('.toast')).toContainText('CTRL+Z undoes it', {
    timeout: 90_000,
  });
  const disk = await stack.diskSong(
    (s) => (trackNamed(s, 'BASS')?.clips.length ?? 0) > 0,
    'a clip on a BASS track',
  );
  const bass = trackNamed(disk, 'BASS')!;
  expect(bass.kind).toBe('audio');
  const c = bass.clips[0]!;
  expect(c.start).toBeGreaterThanOrEqual(8 - 1e-6);
  expect(c.start + c.length).toBeLessThanOrEqual(40 + 1e-6);

  // One step: the BASS track it made goes with its take.
  await screen.page.keyboard.press('Control+z');
  await stack.diskSong((s) => !trackNamed(s, 'BASS'), 'Ctrl+Z takes the BASS track back');
});

test('CONSOLIDATE CLIPS asks about the gap, joins the clips into one; Ctrl+Z gives both back', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = trackNamed(song, 'GUITAR')!;
  await stack.placeTone(guitar.id, 0, 8, { hz: 220, name: 'first' });
  await stack.placeTone(guitar.id, 16, 8, { hz: 330, name: 'second' });
  const screen = await openWindow(stack);
  const page = screen.page;
  await trackMenu(screen, guitar.id, 'CONSOLIDATE CLIPS');
  // Beats 8-16 at 120 bpm: 4 s become silence in the joined clip.
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(
    'The gaps between its clips (4 s in all) become silence in the joined clip.',
  );
  await ask.getByRole('button', { name: 'CONSOLIDATE' }).click();
  await expect(page.locator('.toast')).toContainText('2 clips on GUITAR consolidated into one', {
    timeout: 30_000,
  });
  const joined = await stack.diskSong(
    (s) => s.tracks.find((t) => t.id === guitar.id)!.clips.length === 1,
    'one clip on GUITAR',
  );
  const one = joined.tracks.find((t) => t.id === guitar.id)!.clips[0]!;
  expect([one.start, one.length]).toEqual([0, 24]);

  await page.keyboard.press('Control+z');
  await stack.diskSong(
    (s) => s.tracks.find((t) => t.id === guitar.id)!.clips.length === 2,
    'Ctrl+Z gives both clips back',
  );
});

test('CHECK SYNC… reads a take 30 ms late against another recording, FIX moves it; Ctrl+Z puts it back', async ({
  stack,
}) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = trackNamed(song, 'GUITAR')!;
  const vocals = trackNamed(song, 'VOCALS')!;
  // FIX goes only by another recording (against the grid or drum notes chords read late, so the
  // core moves nothing there): the same plucks on time on VOCALS, the take on GUITAR 30 ms late.
  await placePlucks(stack, vocals.id, 8, 8, { name: 'ontime' });
  const id = await placePlucks(stack, guitar.id, 8, 8, { lateMs: 30 });
  const screen = await openWindow(stack);
  const page = screen.page;
  await trackMenu(screen, guitar.id, 'CHECK SYNC…');
  const panel = page.getByRole('dialog', { name: `Check sync: ${guitar.name}` });
  // The other recording is offered first and measured against.
  await expect(panel.getByRole('combobox', { name: 'Measure against' })).toHaveValue(vocals.id);
  const tag = panel.locator('.sy-row .sy-tag').first();
  await expect(tag).toHaveText(/^(2[6-9]|3[0-4]) MS LATE$/, { timeout: 60_000 });
  // Nothing moved by reading.
  const before = (await stack.songOnDisk()).tracks
    .find((t) => t.id === guitar.id)!
    .clips.find((c) => c.id === id)!;
  expect(before.start).toBe(8);

  await panel.getByRole('button', { name: /^Fix PLUCKS at / }).click();
  await expect(panel.locator('.sy-status')).toContainText('ms earlier · CTRL+Z undoes it', {
    timeout: 60_000,
  });
  // 30 ms at 120 bpm is 0.06 beats.
  const moved = await stack.diskSong((s) => {
    const c = s.tracks.find((t) => t.id === guitar.id)!.clips.find((x) => x.id === id);
    return !!c && Math.abs(c.start - 7.94) < 0.01;
  }, 'the take moved 30 ms earlier');
  expect(moved.tracks.find((t) => t.id === guitar.id)!.clips).toHaveLength(1);
  await expect(tag).toHaveText('IN SYNC', { timeout: 60_000 });

  await page.keyboard.press('Control+z');
  await stack.diskSong((s) => {
    const c = s.tracks.find((t) => t.id === guitar.id)!.clips.find((x) => x.id === id);
    return c?.start === 8;
  }, 'Ctrl+Z puts it back');
});
