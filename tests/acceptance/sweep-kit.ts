// What every sweep-*.spec.ts checks around a gesture on the real window: the core's song, rev and
// undo history before and after, one Ctrl+Z through the window back to the start, and nothing
// logged as an error by the window or the core. (Not sweep.ts: that one kills stray processes.)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Song } from '../../core/src/model/types.ts';
import { expect, type Screen } from './fixture.ts';
import { until, type Stack } from './stack.ts';

export interface Snap {
  song: Song;
  rev: number;
  undo: string[];
}

/** The core as it is now: its song, its rev and the labels of its undo history. */
export async function snap(stack: Stack): Promise<Snap> {
  const got = await stack.cmdRaw<{ song: Song }>('song.get');
  if (!got.ok) throw new Error(`song.get: ${got.error}`);
  const history = await stack.cmd<{ undo: { label: string }[] }>('history');
  return { song: got.result!.song, rev: got.rev ?? -1, undo: history.undo.map((u) => u.label) };
}

/** The song without its session (arm, mute, loop…), which undo never takes back. */
export function edited(song: Song): string {
  const { session: _session, ...rest } = song;
  return JSON.stringify(rest);
}

export const track = (s: Song, name: string) => {
  const t = s.tracks.find((x) => x.name === name);
  if (!t) throw new Error(`no track ${name} in ${s.tracks.map((x) => x.name).join(', ')}`);
  return t;
};

export const sessionOf = (s: Song, name: string) => s.session.tracks[track(s, name).id]!;

/** Clip spans [start, length] of a track, in time order. */
export const spans = (s: Song, name: string) =>
  track(s, name)
    .clips.map((c) => [c.start, c.length] as [number, number])
    .sort((a, b) => a[0] - b[0]);

export const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

export const sameSpans = (a: [number, number][], b: [number, number][]) =>
  a.length === b.length && a.every((x, i) => near(x[0], b[i]![0]) && near(x[1], b[i]![1]));

/**
 * Waits until the core's song passes `check`, then asserts that it took exactly one undo step on
 * top of `before` (named `label` when given). Returns the state after.
 */
export async function oneStep(
  stack: Stack,
  before: Snap,
  check: (s: Song) => boolean,
  what: string,
  label?: string | RegExp,
): Promise<Snap> {
  const after = await until(
    async () => {
      const s = await snap(stack);
      return check(s.song) ? s : null;
    },
    `the core: ${what}`,
    8000,
    50,
  );
  // The step and its label land with the song change; give a late history a moment.
  const settled = await until(
    async () => {
      const s = await snap(stack);
      return s.undo.length > before.undo.length ? s : null;
    },
    `one undo step for ${what}`,
    3000,
    50,
  ).catch(() => after);
  expect(settled.undo.slice(0, before.undo.length), `history under ${what}`).toEqual(before.undo);
  expect(settled.undo.length, `undo steps for ${what}`).toBe(before.undo.length + 1);
  if (label !== undefined) expect(settled.undo.at(-1)).toMatch(label);
  return settled;
}

/**
 * Waits until the core's session passes `check` and asserts the gesture left the undo history and
 * the edited song (everything but the session) as they were: a session change is never undone.
 */
export async function sessionOnly(
  stack: Stack,
  before: Snap,
  check: (s: Song) => boolean,
  what: string,
): Promise<Snap> {
  const after = await until(
    async () => {
      const s = await snap(stack);
      return check(s.song) ? s : null;
    },
    `the core: ${what}`,
    8000,
    50,
  );
  expect(after.undo, `no undo step for ${what}`).toEqual(before.undo);
  expect(edited(after.song), `nothing but the session changed for ${what}`).toBe(
    edited(before.song),
  );
  return after;
}

/**
 * The point on lane `row` at `beat` (`offset` px into the lane), once the window draws there the
 * clip the core has there (polled, up to 2 s). A core wait (`oneStep`, `undoOnce`, a disk wait)
 * returns when the CORE has the change; the window can be a few ms behind, so a click sent at once
 * lands on empty lane (a clip just pasted) or on a clip the core no longer has (a clip just split).
 */
export async function clipAt(
  stack: Stack,
  screen: Screen,
  row: number,
  beat: number,
  offset: number,
): Promise<[number, number]> {
  const x = await screen.beatX(beat);
  const y = await screen.laneY(row, offset);
  await until(
    async () => {
      const drawn = await screen.page.evaluate(
        ([px, py]) => {
          const clip = document.elementFromPoint(px!, py!)?.closest<HTMLElement>('.clip');
          return clip ? { id: clip.dataset.clipId, trackId: clip.dataset.trackId } : null;
        },
        [x, y],
      );
      if (!drawn) return null;
      const { song } = await snap(stack);
      const c = song.tracks
        .find((t) => t.id === drawn.trackId)
        ?.clips.find((clip) => clip.id === drawn.id);
      return c && c.start <= beat && beat < c.start + c.length;
    },
    `the window to draw the core's clip on lane ${row} at beat ${beat}`,
    2000,
    25,
  );
  return [x, y];
}

/** One Ctrl+Z through the window: the edited song is back as in `to`, its history too. */
export async function undoOnce(
  screen: Screen,
  stack: Stack,
  to: Snap,
  what: string,
): Promise<void> {
  await screen.focusSong();
  await screen.page.keyboard.press('Control+z');
  const back = await until(
    async () => {
      const s = await snap(stack);
      return edited(s.song) === edited(to.song) ? s : null;
    },
    `one Ctrl+Z to take back ${what}`,
    8000,
    50,
  );
  expect(back.undo, `history after undoing ${what}`).toEqual(to.undo);
}

/** Error lines the core logged (logs/core-*.log). */
export function coreErrors(stack: Stack): string[] {
  return stack
    .files(stack.logDir)
    .filter((f) => /^core-\d+\.log$/.test(f))
    .flatMap((f) => readFileSync(join(stack.logDir, f), 'utf8').split('\n'))
    .filter((line) => line.includes('[error]'));
}

/**
 * Nothing went wrong on the way: no console error or warning in the window, no error in the
 * core's log, no toast. A refused command shows as all three (a 400 in the console, the window's
 * own line, a toast), so a test that expects one names it in `allow`.
 */
export async function expectQuiet(stack: Stack, screen: Screen, allow: RegExp[] = []) {
  const allowed = (t: string) => allow.some((ok) => ok.test(t));
  expect(
    stack.consoleLines.filter((l) => !allowed(l)),
    'window console',
  ).toEqual([]);
  expect(coreErrors(stack), 'core log errors').toEqual([]);
  const shown = await screen.page.locator('.toast').allInnerTexts();
  expect(
    shown.filter((t) => !allowed(t)),
    'toasts nobody asked for',
  ).toEqual([]);
}
