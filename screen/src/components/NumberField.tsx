import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { server } from '../api/store.ts';
import { parseTyped } from '../interaction/clip-edit.ts';
import { useHeld, type Sent } from './use-held.ts';

/** The presses are one command once the hand rests this long, as on a fader. */
const REST_MS = 350;

/**
 * A value of the song that a row of presses changes: each press shows at once, and one command
 * goes when the hand rests, or when the control goes away before that (its menu was closed by the
 * next click). A press belongs to the song it was made on: on another one it goes nowhere.
 */
function useBurst(value: number, send: (v: number) => Sent) {
  const held = useHeld(value);
  const waiting = useRef<{ value: number; dir: string } | null>(null);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (rest.current) clearTimeout(rest.current);
    rest.current = null;
  };
  const flush = () => {
    stop();
    const w = waiting.current;
    waiting.current = null;
    if (w && w.dir === server.get().songDir) held.release(w.value, send);
  };
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => () => latest.current(), []);

  return {
    shown: held.shown,
    /** One more press: shown now, sent when the hand rests. */
    push(v: number) {
      stop();
      waiting.current = { value: v, dir: server.get().songDir };
      held.hold(v);
      rest.current = setTimeout(() => latest.current(), REST_MS);
    },
    /** Presses not sent yet are taken back. */
    drop() {
      stop();
      if (waiting.current) held.drop();
      waiting.current = null;
    },
    flush,
  };
}

interface Props {
  label: string;
  /** Null: there is no one value to show (several clips), and nothing to change. */
  value: number | null;
  min: number;
  max: number;
  /** One press of − or + (or an arrow), and with Shift held. */
  step: number;
  fine: number;
  unit: string;
  format: (value: number) => string;
  onCommit: (value: number) => Sent;
}

/**
 * A small number in a menu: − and + around the value, ← and → on the keyboard, and a click, Enter,
 * Backspace or a digit to type one. ↑ and ↓ stay the menu's own.
 */
export function NumberField(p: Props) {
  const { label, min, max, unit, format } = p;
  const off = p.value === null;
  const burst = useBurst(p.value ?? 0, p.onCommit);
  /** The typing box and what it opens with; null: closed. */
  const [typing, setTyping] = useState<string | null>(null);
  /** What was typed and not taken yet; null when nothing was. */
  const typed = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const back = useRef(false);

  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));
  /** The typed number, taken once; null when nothing was typed, or no number. */
  const readTyped = () => {
    const v = typed.current === null ? null : parseTyped(typed.current);
    typed.current = null;
    return v === null ? null : clamp(v);
  };
  // From the value shown, or from the number being typed when − or + comes before Enter.
  const bump = (dir: 1 | -1, fine: boolean) => {
    if (!off) burst.push(clamp((readTyped() ?? burst.shown) + dir * (fine ? p.fine : p.step)));
  };
  const take = () => {
    const v = readTyped();
    if (v !== null) burst.push(v);
  };
  const open = (text: string) => {
    if (off) return;
    typed.current = text || null;
    setTyping(text);
  };
  const close = () => {
    back.current = true;
    setTyping(null);
  };
  // The keys go on in the row after the typing box closed on Enter or Esc.
  useLayoutEffect(() => {
    if (typing === null && back.current) box.current?.focus();
    back.current = false;
  }, [typing]);
  // The menu went while a number was typed (a click elsewhere): as on every name and number of
  // the window, that click keeps what was typed. This cleanup runs before the burst's own flush.
  const leave = useRef(take);
  leave.current = take;
  useLayoutEffect(() => () => leave.current(), []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (typing !== null || off) return;
    if (e.key === 'Escape') {
      // Esc closes the menu, and a press it had not sent yet goes with it.
      burst.drop();
      return;
    }
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    if (e.key === 'ArrowRight' && !mod) bump(1, e.shiftKey);
    else if (e.key === 'ArrowLeft' && !mod) bump(-1, e.shiftKey);
    // Backspace and Delete are how a hand clears a number; on their way out they took the clip.
    else if (['Enter', 'Backspace', 'Delete'].includes(e.key)) open('');
    else if (!mod && /^[\d.,+\-−]$/.test(e.key)) open(e.key);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const press = (dir: 1 | -1) => (e: MouseEvent) => {
    bump(dir, e.shiftKey);
    if (typing === null) box.current?.focus();
    else close();
  };
  // The focus stays on the number, so the arrows go on from a click on − or +.
  const keepFocus = (e: MouseEvent) => e.preventDefault();

  return (
    <div
      className={`nf${off ? ' off' : ''}`}
      role="group"
      aria-label={label}
      aria-disabled={off || undefined}
      onKeyDown={onKeyDown}
    >
      <span className="nf-label" aria-hidden="true">
        {label}
      </span>
      <button
        type="button"
        className="sq"
        tabIndex={-1}
        aria-label={`${label} down`}
        disabled={off}
        onMouseDown={keepFocus}
        onClick={press(-1)}
      >
        −
      </button>
      {typing === null ? (
        <div
          ref={box}
          className="nf-box"
          role="spinbutton"
          tabIndex={off ? -1 : 0}
          aria-label={label}
          aria-disabled={off || undefined}
          aria-valuemin={min}
          aria-valuemax={max}
          {...(off
            ? {}
            : {
                'aria-valuenow': burst.shown,
                'aria-valuetext': `${format(burst.shown)} ${unit}`,
              })}
          onClick={() => open('')}
        >
          {off ? '–' : format(burst.shown)}
        </div>
      ) : (
        <input
          className="nf-box"
          aria-label={label}
          inputMode="decimal"
          autoFocus
          defaultValue={typing || format(burst.shown)}
          onFocus={(e) => {
            // Opened by a click the old number is there to be typed over; opened by a digit that
            // digit is the first one.
            const end = e.currentTarget.value.length;
            e.currentTarget.setSelectionRange(typing ? end : 0, end);
          }}
          onChange={(e) => {
            typed.current = e.currentTarget.value;
          }}
          onBlur={() => {
            take();
            burst.flush();
            setTyping(null);
          }}
          onKeyDown={(e) => {
            // Everything typed here is the number's, never the menu's or a shortcut.
            e.stopPropagation();
            if (e.key !== 'Enter' && e.key !== 'Escape' && e.key !== 'Tab') return;
            e.preventDefault();
            if (e.key === 'Escape') typed.current = null;
            take();
            burst.flush();
            close();
          }}
        />
      )}
      <button
        type="button"
        className="sq"
        tabIndex={-1}
        aria-label={`${label} up`}
        disabled={off}
        onMouseDown={keepFocus}
        onClick={press(1)}
      >
        +
      </button>
      <span className="nf-unit" aria-hidden="true">
        {unit}
      </span>
    </div>
  );
}
