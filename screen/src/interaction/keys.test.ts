import { describe, expect, it } from 'vitest';
import { actionFor } from './keyboard.ts';
import { keyOverview, shortcuts, tableSections } from './keys.ts';

const count = (n: number) => Array.from({ length: n }, (_, i) => i);
/**
 * Every key of a keyboard by its standard name (KeyboardEvent.code). A list of its own: the
 * overview tries its list of keys, and one missing there would hide a shortcut.
 */
const CODES = [
  ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `Key${l}`),
  ...count(10).flatMap((n) => [`Digit${n}`, `Numpad${n}`]),
  ...count(24).map((n) => `F${n + 1}`),
  ...['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon'],
  ...['Quote', 'Comma', 'Period', 'Slash', 'IntlBackslash', 'IntlRo', 'IntlYen'],
  ...['Escape', 'Tab', 'CapsLock', 'Enter', 'Space', 'Backspace', 'ContextMenu'],
  ...['Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'],
  ...['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PrintScreen', 'ScrollLock', 'Pause'],
  ...['NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd', 'NumpadEnter'],
  ...['NumpadDecimal', 'NumpadEqual', 'NumpadComma', 'MediaPlayPause', 'MediaStop'],
];
const PRESSES = CODES.flatMap((code) =>
  count(8).map((n) => ({ code, ctrl: (n & 4) > 0, alt: (n & 2) > 0, shift: (n & 1) > 0 })),
);
const does = (press: (typeof PRESSES)[number]) =>
  actionFor({ ...press, meta: false, inField: false });
const rows = () => tableSections().flatMap((section) => section.rows);
const keysFor = (words: RegExp) => rows().find((r) => words.test(r.words))?.keys;

describe('the keys overview and the keys', () => {
  it('shows every key that does something', () => {
    const shown = shortcuts();
    const hidden = PRESSES.filter((press) => {
      const action = does(press);
      return (
        action &&
        !shown.some(
          (s) =>
            s.action === action &&
            s.code === press.code &&
            s.ctrl === press.ctrl &&
            s.alt === press.alt &&
            // The same with Shift held along is no key of its own (Ctrl+Shift+C copies too).
            (s.shift === press.shift || !s.shift),
        )
      );
    });
    expect(hidden).toEqual([]);
  });

  it('shows none that does nothing, or something else', () => {
    expect(shortcuts().length).toBeGreaterThan(30);
    for (const { action, code, ctrl, alt, shift } of shortcuts())
      expect(does({ code, ctrl, alt, shift }), `${code} ${action}`).toBe(action);
  });

  it('has each of them in one row, once', () => {
    const names = new Set(shortcuts().map((s) => s.name));
    const inRows = rows().flatMap((r) => r.keys);
    expect([...inRows].sort()).toEqual([...names].sort());
    expect(rows().filter((r) => r.keys.length === 0 || !r.words)).toEqual([]);
  });

  it('ends with the keys of one control and of the mouse, which are in no table', () => {
    const table = tableSections().map((s) => s.title);
    expect(keyOverview().map((s) => s.title)).toEqual([
      ...table,
      'ON A TRACK, A FADER, A KNOB',
      'IN THE DRUM GRID',
      'IN THE NOTES OF A BASS',
      'WITH THE MOUSE',
    ]);
  });

  it('names the keys as they are printed on a keyboard', () => {
    expect(keysFor(/^Play/)).toEqual(['SPACE']);
    expect(keysFor(/^Redo/)).toEqual(['CTRL+Y', 'CTRL+SHIFT+Z']);
    expect(keysFor(/^Delete/)).toEqual(['DEL', 'BACKSPACE']);
    expect(keysFor(/^Zoom in/)).toEqual(['+', '−']);
    expect(keysFor(/grid step/)).toEqual(['←', '→']);
    expect(keysFor(/^These keys/)).toEqual(['?', 'F1']);
    expect(keysFor(/^Export/)).toEqual(['CTRL+SHIFT+E']);
  });
});
