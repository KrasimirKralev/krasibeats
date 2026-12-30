import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';

interface Props {
  /** Where it was asked for (window coordinates); null: closed. */
  at: { x: number; y: number } | null;
  /** It stands on that place instead of hanging from it: for a button at the window's foot. */
  up?: boolean;
  /** The menu's name for screen readers. */
  label: string;
  /** The button it hangs from: a press there is that button's own, to close it. */
  opener?: RefObject<HTMLElement | null>;
  /** The item to begin at, in a menu where one is chosen. Else it is the first. */
  start?: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  children: ReactNode;
}

/** What the arrows walk: the rows, and a number's box but not its − and + (they are ← and →). */
const STOPS =
  'button:not(:disabled):not([tabindex="-1"]), [role="spinbutton"]:not([aria-disabled="true"])';

/** Held for the key that comes with them. Alone they are no shortcut, and close nothing. */
const HELD = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']);

/**
 * The shell of a right-click menu: its corner at the pointer (kept inside the window), the first
 * item focused, the arrows walking its buttons, and every way out — Esc, a press elsewhere, the
 * wheel, a key that is a shortcut — closing it without swallowing what that press was for.
 */
export function MenuShell({ at, up = false, label, opener, start, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  /** Where the focus was when it opened: Esc gives it back, and the keys go on from there. */
  const before = useRef<Element | null>(null);

  const begin = () => {
    const from = start?.current;
    const first = ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    (from && !from.disabled ? from : first)?.focus();
  };

  // Its corner is at the pointer unless that would put it past the window's edge. This runs
  // before the first paint, so the menu is never seen (or focused) at the unclamped place.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!at || !el) {
      setPos(null);
      return;
    }
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(at.x, window.innerWidth - width - 12)),
      top: Math.max(8, up ? at.y - height : Math.min(at.y, window.innerHeight - height - 12)),
    });
    if (!el.contains(document.activeElement)) before.current = document.activeElement;
    begin();
  }, [at, up]);

  // The item under the focus may go while the menu is open. The page has the focus then, where
  // the next arrow would close the menu instead of walking on.
  useLayoutEffect(() => {
    if (at && document.activeElement === document.body) begin();
  });

  useEffect(() => {
    if (!at) return;
    const shut = () => close.current();
    // The wheel moves the song under the menu, except over a list in it that is longer than shown.
    const wheel = (e: WheelEvent) => {
      const list = (e.target as Element).closest('.list');
      const rolls = list && list.scrollHeight > list.clientHeight;
      if (!rolls || !ref.current?.contains(list)) shut();
    };
    // Any press outside closes it and still does its own work (a click places the cursor). The
    // press that opened the menu came before this listener, so it cannot close it again.
    const down = (e: PointerEvent) => {
      const on = e.target as Node;
      if (!ref.current?.contains(on) && !opener?.current?.contains(on)) shut();
    };
    // Keys while the focus is not in the menu: Esc closes the menu and nothing else (not the
    // selection under it); any other key is a shortcut, so the menu steps aside and it goes on.
    const key = (e: globalThis.KeyboardEvent) => {
      if (HELD.has(e.key) || ref.current?.contains(e.target as Node)) return;
      shut();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('wheel', wheel, { passive: true });
    window.addEventListener('resize', shut);
    window.addEventListener('blur', shut);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('wheel', wheel);
      window.removeEventListener('resize', shut);
      window.removeEventListener('blur', shut);
    };
  }, [at, opener]);

  if (!at) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>(STOPS) ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLElement);
    const go = (to: number) => buttons[(to + buttons.length) % buttons.length]?.focus();
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      onClose();
      // One that hangs from a button gives it to that button itself.
      if (!opener) (before.current as HTMLElement | null)?.focus({ preventScroll: true });
    } else if (e.key === 'Enter' || HELD.has(e.key)) return;
    else {
      // Not a menu key: it is a shortcut (Ctrl+V, Space…), which the menu must not swallow.
      onClose();
      return;
    }
    // The arrows and Esc belong to the menu here, not to the track list or the selection.
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={ref}
      className="pop menu box ctx"
      role="menu"
      aria-label={label}
      style={pos ?? { left: at.x, top: at.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}
