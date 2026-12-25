// Arrow presses on a control that shows a number (a fader, a knob, a track's level, the tempo) are
// one command, sent when the keys rest: one undo step. What the player does before that comes
// after them, as with clips moved by keys. Esc and Ctrl+Z take the presses back, and that is all
// they do; every other key, and a press of the mouse elsewhere, sends them first.
import { useEffect, useRef } from 'react';
import type { Action } from '../interaction/keyboard.ts';

const REST_MS = 350;

interface Burst {
  /** The control the presses were made on. */
  at: Element;
  send: () => void;
  drop: () => void;
  timer: ReturnType<typeof setTimeout>;
}
/** One at a time: the keys are on one control. */
let burst: Burst | null = null;

function end(): Burst | null {
  const ended = burst;
  if (ended) clearTimeout(ended.timer);
  window.removeEventListener('pointerdown', elsewhere, true);
  burst = null;
  return ended;
}

function sendNow(): void {
  end()?.send();
}

/** A press on the control itself is the control's: it goes on from the value shown. */
function elsewhere(e: PointerEvent): void {
  if (!(e.target instanceof Node && burst?.at.contains(e.target))) sendNow();
}

/** Another key while presses are not sent yet. True: the key is taken care of. */
export function afterBurst(action: Action): boolean {
  const ended = end();
  if (!ended) return false;
  const back = action === 'escape' || action === 'undo';
  if (back) ended.drop();
  else ended.send();
  return back;
}

/** The presses on one control. They end with it: a track that is gone has no level to set. */
export function useKeyBurst() {
  const mine = useRef<Burst | null>(null);
  /** Unsent: the control goes on with the value it shows. */
  const take = () => {
    if (burst && burst === mine.current) end();
  };
  useEffect(() => take, []);
  return {
    take,
    /** One more press, in place of the ones before it. True: it is the first of its burst. */
    press(at: Element, send: () => void, drop: () => void): boolean {
      const first = !burst || burst !== mine.current;
      if (first) sendNow();
      else end();
      mine.current = burst = { at, send, drop, timer: setTimeout(sendNow, REST_MS) };
      window.addEventListener('pointerdown', elsewhere, true);
      return first;
    },
  };
}
