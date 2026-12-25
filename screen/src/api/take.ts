// The running take as the window draws it: where it starts, how far it has got, the count-in.
// The core's events name the take and its tracks but not the beat it starts at, so the window
// works it out (docs/design-decisions.md): the loop start when the loop is on, else
// the `from` this window sent with transport.record, else the first count-in beat plus the
// pre-roll, refined by the first beat that records (at most one 30 Hz event late).
import type { Beats } from '../../../core/src/model/types.ts';
import { beatsPerBar } from '../interaction/format.ts';
import { live, type LoopRange } from './live.ts';
import type { TransportEvent } from './types.ts';

/**
 * Quarter beats the engine plays before `from` with a count-in: the count-in bars plus half a
 * time-signature beat (Tracktion's lead-in). The same sum as `prerollBeats` in core/src/recorder.ts,
 * which the window cannot import (it reads files); take.test.ts holds the two together.
 */
export function prerollBeats(bars: number, timeSig: readonly [number, number]): Beats {
  return bars > 0 ? bars * beatsPerBar(timeSig) + (0.5 * 4) / timeSig[1] : 0;
}

export interface CountPos {
  /** 1..n within the count bar; null in the half-beat lead-in before the first click. */
  beat: number | null;
  /** 1..bars. */
  bar: number;
  bars: number;
}

/** Where a count-in stands at `beat`, for a take starting at `from` (clicks fall on its beats). */
export function countAt(
  beat: Beats,
  from: Beats,
  bars: number,
  timeSig: readonly [number, number],
): CountPos {
  const perBar = beatsPerBar(timeSig);
  const unit = 4 / timeSig[1];
  // A hair of tolerance so a click reported at 83.99999 still counts as its beat.
  const c = beat - (from - bars * perBar) + 1e-6;
  if (c < 0) return { beat: null, bar: 1, bars };
  const bar = Math.min(bars, Math.floor(c / perBar) + 1);
  const inBar = c - (bar - 1) * perBar;
  return { beat: Math.min(timeSig[0], Math.floor(inBar / unit) + 1), bar, bars };
}

export interface TakeLive {
  /** A take is running (count-in or recording). */
  active: boolean;
  /** Past the count-in: audio is being recorded. */
  recording: boolean;
  /** Beat the take starts at, once known. */
  from: Beats | null;
  /** `from` is the loop start or this window's own request, not worked out from the events. */
  exact: boolean;
  /** Furthest beat recorded (null in the count-in); kept after the stop until the take shows. */
  reach: Beats | null;
  /** The loop came round at least once: the take covers the whole loop. */
  wrapped: boolean;
  /** Count-in bars this take started with. */
  bars: number;
  /** Last beat reported while recording (the loop's wrap shows as a step back). */
  last: Beats | null;
}

export const IDLE_TAKE: TakeLive = {
  active: false,
  recording: false,
  from: null,
  exact: false,
  reach: null,
  wrapped: false,
  bars: 0,
  last: null,
};

export interface TakeContext {
  /** The song's count-in bars now (the take keeps the value it started with). */
  bars: number;
  timeSig: readonly [number, number];
  loop: LoopRange;
  /** The `from` this window just sent with transport.record, if any. */
  asked: Beats | null;
}

/** The take after one transport event. Pure; the same object back when nothing changed. */
export function advanceTake(t: TakeLive, ev: TransportEvent, ctx: TakeContext): TakeLive {
  if (!ev.recording && !ev.countIn) return t.active ? { ...t, active: false, recording: false } : t;
  let next = t;
  if (!t.active) {
    const loopOn = ctx.loop.on && ctx.loop.end > ctx.loop.start;
    const known = loopOn ? ctx.loop.start : ctx.asked;
    next = {
      ...IDLE_TAKE,
      active: true,
      bars: ctx.bars,
      from: known,
      exact: known !== null,
    };
  }
  if (ev.countIn) {
    if (next.from !== null) return next;
    return { ...next, from: ev.beat + prerollBeats(next.bars, ctx.timeSig) };
  }
  if (!next.recording) {
    // The hand-over: the first beat that records is at most one event past the start.
    const from =
      next.exact || next.from === null ? (next.from ?? ev.beat) : Math.min(next.from, ev.beat);
    return { ...next, recording: true, from, reach: ev.beat, last: ev.beat };
  }
  const loop = ctx.loop;
  const wrapped =
    next.wrapped ||
    (loop.on && loop.end > loop.start && next.last !== null && ev.beat < next.last - 1e-3);
  const reach = wrapped
    ? Math.max(loop.end, next.reach ?? loop.end)
    : Math.max(next.reach ?? ev.beat, ev.beat);
  if (wrapped === next.wrapped && reach === next.reach && ev.beat === next.last) return next;
  return { ...next, wrapped, reach, last: ev.beat };
}

/** How long a `from` this window asked for waits for its take to start. */
const ASK_MS = 3000;

/** The take as the painters read it every frame (outside React, like `live`). */
export const liveTake = {
  state: IDLE_TAKE,
  asked: null as { from: Beats; until: number } | null,
};

/** transport.record is on its way with this `from`: the take about to start begins exactly there. */
export function askTake(from: Beats, now: number): void {
  liveTake.asked = { from, until: now + ASK_MS };
}

/** The core refused the take: the start asked for means nothing. */
export function dropAsk(): void {
  liveTake.asked = null;
}

/** Every transport event (30 Hz while rolling). */
export function noteTransport(ev: TransportEvent, now: number): void {
  const a = liveTake.asked;
  const asked = a && now <= a.until ? a.from : null;
  const prev = liveTake.state;
  liveTake.state = advanceTake(prev, ev, {
    bars: live.countInBars,
    timeSig: live.timeSig,
    loop: live.loop,
    asked,
  });
  if (liveTake.state.active && !prev.active) liveTake.asked = null;
}
