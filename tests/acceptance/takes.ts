// Recording helpers shared by the specs that kill things mid-take (reliability, regressions).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AudioClip, Song } from '../../core/src/model/types.ts';
import { expect, type Screen } from './fixture.ts';
import type { Stack } from './stack.ts';
import { rmsDb } from './wav.ts';

export const SR = 48000;
/** One engine audio block (the engine logs block=256 at 48 kHz): its timing grain. */
export const BLOCK = 256 / SR;

export interface Journal {
  files: string[];
  start: number;
  fileStart: number;
  tempo: number;
  loop?: { start: number; end: number };
}

/** The take running now, as its journal names it. */
export function readJournal(songDir: string): Journal {
  return JSON.parse(readFileSync(join(songDir, '.recording.json'), 'utf8')) as Journal;
}

/** Arms GUITAR on screen, a 440 Hz sine on IN 1, F9 at `from`; resolves once past the count-in. */
export async function armGuitarAndRecord(stack: Stack, screen: Screen, from: number) {
  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.name === 'GUITAR')!;
  await screen.page.getByRole('button', { name: 'Arm GUITAR for recording' }).click();
  await stack.diskSong((s) => s.session.tracks[guitar.id]?.armed === true, 'GUITAR armed');
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  await screen.page.mouse.click(await screen.beatX(from), await screen.laneY(0));
  const since = stack.mark();
  await screen.page.keyboard.press('F9');
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, { since });
  const { songDir } = await stack.song();
  const journal = readJournal(songDir);
  return { guitar, songDir, journal, file: join(songDir, journal.files[0]!), since };
}

/**
 * Records GUITAR through the API from `from`: IN 1 silent for `silenceMs` after the count-in,
 * then a 440 Hz sine, stopped once the play line passes `until`. Every copy of such a take starts
 * with a clear rise to time it by. Resolves with the landed clip.
 */
export async function recordRiseTake(
  stack: Stack,
  { from = 0, until = 3, silenceMs = 300 } = {},
): Promise<{ clip: AudioClip; trackId: string; song: Song }> {
  const { song } = await stack.song();
  const trackId = song.tracks.find((t) => t.name === 'GUITAR')!.id;
  await stack.cmd('track.arm', { trackId, on: true });
  await stack.virtual('virtual.input', { channel: 1, kind: 'silence' });
  const since = stack.mark();
  await stack.cmd('transport.record', { from });
  await stack.waitEvent('transport', (t) => t.recording && !t.countIn, {
    since,
    timeoutMs: 20_000,
  });
  await new Promise((r) => setTimeout(r, silenceMs));
  await stack.virtual('virtual.input', { channel: 1, kind: 'sine', hz: 440, amp: 0.5 });
  await stack.waitEvent('transport', (t) => t.recording && t.beat >= until, { since });
  await stack.cmd('transport.stop');
  await stack.waitEvent('recorded', () => true, { since, timeoutMs: 30_000 });
  const disk = await stack.diskSong((s) => !!clipOn(s, trackId), 'the take on GUITAR');
  return { clip: clipOn(disk, trackId)!, trackId, song: disk };
}

export const clipOn = (s: Song, trackId: string, index = 0): AudioClip | undefined => {
  const c = s.tracks.find((t) => t.id === trackId)?.clips[index];
  return c?.kind === 'audio' ? c : undefined;
};

/** 50 ms windows over [from, to) s: every one holds the −6 dB sine (no gap, no dropout). */
export function continuousSine(x: Float32Array, from: number, to: number): void {
  for (let t = from; t + 0.05 <= to; t += 0.05) {
    const db = rmsDb(x, t * SR, (t + 0.05) * SR);
    expect(Math.abs(db - -9.03), `RMS at ${t.toFixed(2)} s`).toBeLessThan(0.5);
  }
}
