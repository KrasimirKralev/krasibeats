import { useEffect, useRef, useState } from 'react';
import { server } from '../api/store.ts';

/** A command on its way: the rev the song has with it, or null when the core refused. */
export type Sent = Promise<{ rev: number } | null>;

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/**
 * A number of the song that a hand moves. It shows the hand's value while that is held, and after
 * the release until the song has the command or the core refuses it. There is no clock in this:
 * however late the song event is, the old value never flashes up in between. A change from
 * elsewhere never takes the value out of the hand.
 */
export function useHeld(value: number) {
  const [local, setLocal] = useState<number | null>(null);
  const held = useRef(false);
  /** Commands of this control without an answer yet. */
  const flying = useRef(0);
  /** Set while an answered command waits for its song event: ends that wait. */
  const unwatch = useRef<(() => void) | null>(null);
  const song = useRef(value);
  song.current = value;

  const stopWatching = () => {
    unwatch.current?.();
    unwatch.current = null;
  };
  /** Back to the song's own value as soon as the song is at `rev` (it may be there already). */
  const showSongAt = (rev: number) => {
    stopWatching();
    const there = () => {
      if (server.get().rev < rev) return;
      stopWatching();
      setLocal(null);
    };
    unwatch.current = server.subscribe(there);
    there();
  };
  useEffect(() => {
    if (held.current) return;
    setLocal((l) => (l !== null && flying.current > 0 && !near(l, value) ? l : null));
  }, [value]);
  useEffect(() => stopWatching, []);

  return {
    shown: local ?? value,
    /** In the hand: nothing is sent yet. */
    hold(v: number) {
      held.current = true;
      stopWatching();
      setLocal(v);
    },
    /** Let go without a command: the song's own value is back. */
    drop() {
      held.current = false;
      setLocal(null);
    },
    /** Let go with this value; the command goes unless the song has it already. */
    release(v: number, send: (v: number) => Sent) {
      held.current = false;
      stopWatching();
      if (near(v, song.current) && flying.current === 0) {
        setLocal(null);
        return;
      }
      setLocal(v);
      flying.current++;
      void send(v).then((res) => {
        flying.current--;
        if (held.current || flying.current > 0) return;
        if (res) showSongAt(res.rev);
        else setLocal(null);
      });
    },
  };
}

/**
 * Esc while the mouse holds a control: `drop` puts the song's value back, and nothing else closes.
 * The button is still down then; moving on does not take the control up again.
 */
export function useEscape(drop: () => void) {
  const latest = useRef(drop);
  latest.current = drop;
  const off = useRef<(() => void) | null>(null);
  const end = () => {
    off.current?.();
    off.current = null;
  };
  useEffect(() => end, []);
  return {
    /** The mouse has it. */
    begin() {
      end();
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        end();
        latest.current();
      };
      window.addEventListener('keydown', onKey, true);
      off.current = () => window.removeEventListener('keydown', onKey, true);
    },
    /** It was let go. */
    end,
  };
}
