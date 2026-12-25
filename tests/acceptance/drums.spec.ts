// The drum grid by mouse, heard through a capture; pads recorded from virtual MIDI.
import type { DrumClip, Song } from '../../core/src/model/types.ts';
import { expect, openWindow, test } from './fixture.ts';
import { sleep } from './stack.ts';
import { crossingRate, mono, riseOnsets } from './wav.ts';

const SR = 48000;
const drumClip = (s: Song, trackId: string): DrumClip | undefined => {
  const c = s.tracks.find((t) => t.id === trackId)?.clips[0];
  return c?.kind === 'drums' ? c : undefined;
};
const notesOf = (c: DrumClip | undefined) =>
  [...(c?.notes ?? [])].sort((a, b) => a.beat - b.beat).map((n) => [n.beat, n.drum, n.velocity]);

// WHEN: every hit relative to a 20 ms reference burst placed at beat 0 on an audio track, at
// its grid time (120 bpm) ± 3 ms; nothing else sounds. WHAT: the kick's zero-crossing rate in
// its first 30 ms is below the snare's, the snare's below the closed hi-hat's.
test('drum grid hits sound at the right time', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  const drums = song.tracks.find((t) => t.name === 'DRUMS')!;
  await stack.placeTone(guitar.id, 0, 1, { hz: 1000, burstMs: 20, name: 'ref' });
  const screen = await openWindow(stack);
  const page = screen.page;

  // Double-click the empty drum lane: a 4-bar clip at bar 1, its grid open.
  await page.mouse.dblclick(await screen.beatX(1.5), await screen.laneY(2));
  await expect(page.locator('.drums')).toBeVisible();
  const made = await stack.diskSong((s) => !!drumClip(s, drums.id), 'a drum clip');
  expect(drumClip(made, drums.id)).toMatchObject({ start: 0, length: 16, notes: [] });

  const hits: [string, number][] = [
    ['kick', 1],
    ['snare', 2],
    ['hatClosed', 2.5],
    ['kick', 3.5],
  ];
  for (const [drum, beat] of hits) {
    const cell = page.locator(`.drums [data-drum="${drum}"][data-col="${beat * 4}"]`);
    await cell.click();
    await expect(cell).toHaveAttribute('data-velocity', '100');
  }
  const disk = await stack.diskSong(
    (s) => (drumClip(s, drums.id)?.notes.length ?? 0) === 4,
    'four hits in song.json',
  );
  expect(notesOf(drumClip(disk, drums.id))).toEqual(hits.map(([d, b]) => [b, d, 100]));
  await page.keyboard.press('Escape');
  await expect(page.locator('.mixer')).toBeVisible();

  const cap = mono(await stack.capture('a8', () => stack.playFor(0, 2.4)));
  const onsets = riseOnsets(cap, SR, { thresholdDb: -45 });
  expect(onsets.length).toBe(1 + hits.length);
  const t0 = onsets[0]!;
  expect(crossingRate(cap, SR, t0, 15)).toBeGreaterThan(1800);
  const rel = onsets.slice(1).map((o) => (o - t0) / SR);
  hits.forEach(([, beat], i) => {
    expect(Math.abs(rel[i]! - beat * 0.5), `hit ${i} at beat ${beat}`).toBeLessThan(0.003);
  });
  const zc = onsets.slice(1).map((o) => crossingRate(cap, SR, o, 30));
  expect(zc[0]!).toBeLessThan(zc[1]!);
  expect(zc[1]!).toBeLessThan(zc[2]!);
  expect(zc[3]!).toBeLessThan(zc[1]!);
});

// Tolerance: pads played 0.25 s apart land 0.5 beat apart ± 0.01 beat (the engine shifts recorded
// MIDI by 1.5 blocks and lands within half a block, 2.7 ms ≈ 0.0054 beat); the first lands at or
// after the record start, within 2 beats (the hook's timing is loose).
test('MIDI pad recording lands as drum hits', async ({ stack }) => {
  await stack.cmd('click.set', { on: false });
  const { song } = await stack.song();
  const drums = song.tracks.find((t) => t.name === 'DRUMS')!;
  expect(song.session.tracks[drums.id]?.input).toBe('midi');
  const screen = await openWindow(stack);
  const page = screen.page;
  await page.getByRole('button', { name: 'Arm DRUMS for recording' }).click();
  await stack.diskSong((s) => s.session.tracks[drums.id]?.armed === true, 'DRUMS armed');
  await page.mouse.click(await screen.beatX(4), await screen.laneY(2));
  const since = stack.mark();
  await page.keyboard.press('F9');
  await stack.waitEvent('transport', (t) => t.countIn, { since });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, { since });
  const pads = [
    { at: 0.25, note: 36, velocity: 100 },
    { at: 0.5, note: 38, velocity: 90 },
    { at: 0.75, note: 42, velocity: 80 },
    { at: 1.0, note: 36, velocity: 110 },
  ];
  await stack.virtual('virtual.midi', { events: pads });
  await sleep(1800);
  await page.keyboard.press('Space');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 15_000 });
  const disk = await stack.diskSong((s) => !!drumClip(s, drums.id), 'a drum clip with the pads');
  const clip = drumClip(disk, drums.id)!;
  const notes = [...clip.notes].sort((a, b) => a.beat - b.beat);
  expect(notes.map((n) => [n.drum, n.velocity])).toEqual([
    ['kick', 100],
    ['snare', 90],
    ['hatClosed', 80],
    ['kick', 110],
  ]);
  for (let i = 1; i < notes.length; i++) {
    expect(Math.abs(notes[i]!.beat - notes[i - 1]!.beat - 0.5)).toBeLessThan(0.01);
  }
  const first = clip.start + notes[0]!.beat;
  expect(first).toBeGreaterThanOrEqual(4);
  expect(first).toBeLessThan(6);
  await expect(page.locator(`[data-clip-id="${clip.id}"]`)).toBeVisible();
});
