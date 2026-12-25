// The sound follows a control while it is held: `mix.preview` calls to the core, which plays the
// value without changing the song. One line per drag; the command of the release is what
// changes the song, and it is always the last thing the core hears before the letting go.
import { useEffect, useMemo, useRef } from 'react';
import { call } from './client.ts';

export type PreviewKind = 'volume' | 'pan' | 'send';

export interface PreviewSpec {
  /** Track id, 'reverb' or 'master'. */
  target: string;
  kind: PreviewKind;
}

/** Never more previews than this: a fast drag makes hundreds of pointer moves a second. */
const MIN_GAP_MS = 30;
/** A hand that holds still sends nothing; this keeps its preview from running out (3 s). */
const KEEP_ALIVE_MS = 1000;
/**
 * A drag waits at most this long for the one before it to let go: that one ends with its command,
 * which a long edit in the core can hold up for many seconds, and the hand must still be heard.
 */
const LET_GO_MS = 2000;

export interface PreviewLine {
  /** The newest value; older ones not yet sent are dropped. */
  push(value: number): void;
  /** No more previews; resolves when the one on the way has been answered. */
  end(): Promise<void>;
  /** Ends the line and tells the core to let go of the control. */
  clear(): Promise<void>;
}

/**
 * `after`: the line before it letting go; nothing is previewed until it has, or until
 * `LET_GO_MS` are over.
 */
export function startPreview(spec: PreviewSpec, after?: Promise<void>): PreviewLine {
  let waiting: number | null = null;
  let lastSent: number | null = null;
  let inFlight: Promise<void> | null = null;
  let lastAt = -Infinity;
  let gap: ReturnType<typeof setTimeout> | null = null;
  let ended = false;
  let cleared = false;

  const send = (value: number) => {
    lastAt = performance.now();
    lastSent = value;
    // A refused preview (an older core, a track just removed) is not the user's problem: the
    // control still moves and its release still sends the real command.
    inFlight = call('mix.preview', { target: spec.target, [spec.kind]: value })
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        inFlight = null;
        pump();
      });
  };
  const pump = () => {
    if (ended || inFlight || waiting === null || gap) return;
    const wait = MIN_GAP_MS - (performance.now() - lastAt);
    if (wait > 0) {
      gap = setTimeout(() => {
        gap = null;
        pump();
      }, wait);
      return;
    }
    const value = waiting;
    waiting = null;
    send(value);
  };
  // Held as if a preview were on the way, so the first one goes only after the old line's
  // `clear`: otherwise that clear can reach the core after it and the level falls back.
  if (after) {
    const longEnough = new Promise<void>((resolve) => setTimeout(resolve, LET_GO_MS));
    inFlight = Promise.race([after, longEnough]).then(() => {
      inFlight = null;
      pump();
    });
  }
  const keepAlive = setInterval(() => {
    if (!ended && !inFlight && waiting === null && lastSent !== null) send(lastSent);
  }, KEEP_ALIVE_MS);

  const end = async () => {
    ended = true;
    waiting = null;
    if (gap) clearTimeout(gap);
    gap = null;
    clearInterval(keepAlive);
    await inFlight;
  };
  return {
    push(value) {
      if (ended || (waiting === null && value === lastSent)) return;
      waiting = value;
      pump();
    },
    end,
    async clear() {
      await end();
      // Nothing was ever previewed: nothing to let go of.
      if (cleared || lastSent === null) return;
      cleared = true;
      await call('mix.preview', { target: spec.target, clear: true }).catch(() => undefined);
    },
  };
}

/**
 * A control's preview over its drags: `start` on press, `push` on every move, `finish` on
 * release (with the commit, if the value changed) or on a cancel (without).
 */
export function useMixPreview(spec: PreviewSpec | undefined) {
  const line = useRef<PreviewLine | null>(null);
  /** The last release still on its way: its command, then its letting go. Never rejects. */
  const release = useRef<Promise<void> | undefined>(undefined);
  const target = spec?.target;
  const kind = spec?.kind;
  useEffect(
    () => () => {
      // The control went away mid-drag (its track was removed, another song opened).
      void line.current?.clear();
      line.current = null;
    },
    [target, kind],
  );
  return useMemo(
    () => ({
      start() {
        // A press right after a release finds no line, but that release has still to let go: its
        // `clear` would land on this drag's first previews.
        const letGo = line.current?.clear() ?? release.current;
        line.current = target && kind ? startPreview({ target, kind }, letGo) : null;
      },
      push(value: number) {
        line.current?.push(value);
      },
      /**
       * Waits for the preview on the way, runs the commit, and only then lets the core go: the
       * level never falls back to the old value between the last preview and the commit.
       */
      finish(commit?: () => unknown): Promise<void> {
        const mine = line.current;
        line.current = null;
        const done = (async () => {
          try {
            await mine?.end();
            await commit?.();
          } finally {
            await mine?.clear();
          }
        })();
        release.current = done.catch(() => undefined);
        return done;
      },
    }),
    [target, kind],
  );
}
