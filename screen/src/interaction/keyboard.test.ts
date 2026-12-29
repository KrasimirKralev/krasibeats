import { describe, expect, it } from 'vitest';
import { actionFor, keysToFocus, repeats, type KeyInput } from './keyboard.ts';

const k = (code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  code,
  ctrl: false,
  shift: false,
  alt: false,
  meta: false,
  inField: false,
  ...mods,
});

describe('key map', () => {
  it('maps the plain keys', () => {
    expect(actionFor(k('Space'))).toBe('playStop');
    expect(actionFor(k('F9'))).toBe('record');
    expect(actionFor(k('F10'))).toBe('retake');
    expect(actionFor(k('Delete'))).toBe('delete');
    expect(actionFor(k('Backspace'))).toBe('delete');
    expect(actionFor(k('Equal'))).toBe('zoomIn');
    expect(actionFor(k('Equal', { shift: true }))).toBe('zoomIn');
    expect(actionFor(k('NumpadAdd'))).toBe('zoomIn');
    expect(actionFor(k('Minus'))).toBe('zoomOut');
    expect(actionFor(k('KeyZ'))).toBe('zoomSelection');
    expect(actionFor(k('KeyW'))).toBe('zoomSong');
    expect(actionFor(k('Home'))).toBe('home');
    expect(actionFor(k('Escape'))).toBe('escape');
    expect(actionFor(k('KeyM'))).toBe('mixer');
  });

  it('maps ? and F1 to the keys overview; / alone stays free', () => {
    expect(actionFor(k('Slash', { shift: true }))).toBe('keys');
    expect(actionFor(k('F1'))).toBe('keys');
    expect(actionFor(k('Slash'))).toBeNull();
    expect(actionFor(k('Slash', { ctrl: true, shift: true }))).toBeNull();
    // In a text field it is a question mark.
    expect(actionFor(k('Slash', { shift: true, inField: true }))).toBeNull();
  });

  it('maps the Ctrl keys (and Cmd)', () => {
    const ctrl = { ctrl: true };
    expect(actionFor(k('KeyE', ctrl))).toBe('split');
    expect(actionFor(k('KeyD', ctrl))).toBe('duplicate');
    expect(actionFor(k('KeyJ', ctrl))).toBe('join');
    expect(actionFor(k('KeyC', ctrl))).toBe('copy');
    expect(actionFor(k('KeyX', ctrl))).toBe('cut');
    expect(actionFor(k('KeyV', ctrl))).toBe('paste');
    expect(actionFor(k('KeyA', ctrl))).toBe('selectAll');
    expect(actionFor(k('KeyZ', ctrl))).toBe('undo');
    expect(actionFor(k('KeyZ', { ctrl: true, shift: true }))).toBe('redo');
    expect(actionFor(k('Digit1', ctrl))).toBe('gridFiner');
    expect(actionFor(k('Digit2', ctrl))).toBe('gridCoarser');
    expect(actionFor(k('Digit4', ctrl))).toBe('snapToggle');
    expect(actionFor(k('KeyL', ctrl))).toBe('loop');
    expect(actionFor(k('KeyK', ctrl))).toBe('agent');
    expect(actionFor(k('KeyK', { meta: true }))).toBe('agent');
  });

  it('works by physical key, whatever the layout prints', () => {
    // On the Bulgarian phonetic layout KeyZ types "з"; only `code` is looked at.
    expect(actionFor(k('KeyZ', { ctrl: true }))).toBe('undo');
  });

  it('leaves text fields alone except Esc, Ctrl+K and the keys of a take', () => {
    const f = { inField: true };
    expect(actionFor(k('Space', f))).toBeNull();
    expect(actionFor(k('KeyZ', { ...f, ctrl: true }))).toBeNull();
    expect(actionFor(k('Delete', f))).toBeNull();
    // Ctrl+A in a field selects the field's own text; M is a letter there.
    expect(actionFor(k('KeyA', { ...f, ctrl: true }))).toBeNull();
    expect(actionFor(k('KeyM', f))).toBeNull();
    expect(actionFor(k('Escape', f))).toBe('escape');
    expect(actionFor(k('KeyK', { ...f, ctrl: true }))).toBe('agent');
    // F9 and F10 type nothing: a take can be stopped, or thrown away for another try, from
    // anywhere. With a modifier they are nobody's.
    expect(actionFor(k('F9', f))).toBe('record');
    expect(actionFor(k('F10', f))).toBe('retake');
    for (const code of ['F9', 'F10'])
      for (const held of [{ ctrl: true }, { shift: true }, { alt: true }])
        expect(actionFor(k(code, { ...f, ...held }))).toBeNull();
    expect(repeats('retake')).toBe(false);
  });

  it('ignores Alt chords and unknown keys', () => {
    expect(actionFor(k('Space', { alt: true }))).toBeNull();
    expect(actionFor(k('KeyQ'))).toBeNull();
    expect(actionFor(k('KeyQ', { ctrl: true }))).toBeNull();
    expect(actionFor(k('Space', { shift: true }))).toBeNull();
  });

  it('a button in the agent pop-up never takes Space; the rest of the pop-up keeps the keys', () => {
    // Just enough of an element for these checks (no DOM in the unit tests).
    const el = (tagName: string, agent: boolean) =>
      ({
        tagName,
        closest: (s: string) => (agent && s === '.agent' ? {} : null),
      }) as unknown as Element;
    expect(keysToFocus(el('BUTTON', true), 'Space')).toBe(false);
    expect(keysToFocus(el('BUTTON', true), 'KeyW')).toBe(true);
    expect(keysToFocus(el('DIV', true), 'Space')).toBe(true);
    expect(keysToFocus(el('INPUT', true), 'Space')).toBe(true);
    expect(keysToFocus(el('BUTTON', false), 'Space')).toBe(false);
    expect(keysToFocus(el('INPUT', false), 'Space')).toBe(true);
    expect(keysToFocus(null, 'Space')).toBe(false);
  });

  it("the window's question keeps its keys like the agent pop-up; Space still plays", () => {
    const el = (tagName: string) =>
      ({ tagName, closest: (s: string) => (s === '.askp' ? {} : null) }) as unknown as Element;
    expect(keysToFocus(el('BUTTON'), 'Delete')).toBe(true);
    expect(keysToFocus(el('BUTTON'), 'ArrowUp')).toBe(true);
    expect(keysToFocus(el('BUTTON'), 'Space')).toBe(false);
    expect(keysToFocus(el('DIV'), 'Space')).toBe(true);
  });

  it('on a sync panel button Delete, Backspace and the arrows stay with the panel', () => {
    const el = (tagName: string) =>
      ({ tagName, closest: (s: string) => (s === '.syncp' ? {} : null) }) as unknown as Element;
    for (const code of ['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
      expect(keysToFocus(el('BUTTON'), code)).toBe(true);
    // The rest are the song's shortcuts there: Space plays, Ctrl+Z undoes a FIX.
    expect(keysToFocus(el('BUTTON'), 'Space')).toBe(false);
    expect(keysToFocus(el('BUTTON'), 'KeyZ')).toBe(false);
    expect(keysToFocus(el('BUTTON'), 'Escape')).toBe(false);
  });

  it('K puts a marker; Ctrl+K stays the agent, and in a field it is a letter', () => {
    expect(actionFor(k('KeyK'))).toBe('marker');
    expect(actionFor(k('KeyK', { inField: true }))).toBeNull();
    // Held down it is one marker, not one per repeat.
    expect(repeats('marker')).toBe(false);
  });

  it('Ctrl+I imports sound files; with Shift it stays the window’s own', () => {
    expect(actionFor(k('KeyI', { ctrl: true }))).toBe('importAudio');
    expect(actionFor(k('KeyI', { ctrl: true, shift: true }))).toBeNull();
    expect(actionFor(k('KeyI'))).toBeNull();
    expect(actionFor(k('KeyI', { ctrl: true, inField: true }))).toBeNull();
  });

  it('Ctrl+Shift+E is EXPORT and never splits a clip; Ctrl+E still splits', () => {
    expect(actionFor(k('KeyE', { ctrl: true, shift: true }))).toBe('export');
    expect(actionFor(k('KeyE', { meta: true, shift: true }))).toBe('export');
    expect(actionFor(k('KeyE', { ctrl: true }))).toBe('split');
    expect(actionFor(k('KeyE', { ctrl: true, shift: true, inField: true }))).toBeNull();
    expect(repeats('export')).toBe(false);
  });

  it("in the song menu's panels the arrows and Delete stay with the panel, Space still plays", () => {
    const el = (tagName: string, type = '') =>
      ({
        tagName,
        type,
        closest: (s: string) => (s === '.songp' ? {} : null),
      }) as unknown as Element;
    // The arrows choose between MP3, WAV and STEMS; they must not move the cursor as well.
    for (const code of ['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
      expect(keysToFocus(el('INPUT', 'radio'), code)).toBe(true);
    expect(keysToFocus(el('INPUT', 'radio'), 'Space')).toBe(false);
    expect(keysToFocus(el('BUTTON'), 'KeyZ')).toBe(false);
    expect(keysToFocus(el('BUTTON'), 'Escape')).toBe(false);
  });

  it('in a list of names letters stay with the list; Space, the overview and chords go on', () => {
    for (const list of ['.songmenu', '[aria-label="Add an effect"]']) {
      const el = (tagName: string) =>
        ({ tagName, closest: (s: string) => (s === list ? {} : null) }) as unknown as Element;
      for (const code of ['KeyK', 'KeyL', 'KeyM', 'KeyT', 'Minus', 'Delete', 'PageDown'])
        expect(keysToFocus(el('BUTTON'), code)).toBe(true);
      for (const code of ['Space', 'F1', 'Slash'])
        expect(keysToFocus(el('BUTTON'), code)).toBe(false);
      // Ctrl+I and Ctrl+Shift+E are printed in the menu.
      expect(keysToFocus(el('BUTTON'), 'KeyI', true)).toBe(false);
      expect(keysToFocus(el('INPUT'), 'KeyI', true)).toBe(true);
    }
  });

  it('Alt with ← and → nudges by the grid, with Shift finely; every other Alt key stays free', () => {
    expect(actionFor(k('ArrowLeft', { alt: true }))).toBe('nudgeLeft');
    expect(actionFor(k('ArrowRight', { alt: true }))).toBe('nudgeRight');
    expect(actionFor(k('ArrowLeft', { alt: true, shift: true }))).toBe('nudgeLeftFine');
    expect(actionFor(k('ArrowRight', { alt: true, shift: true }))).toBe('nudgeRightFine');
    // Ctrl+Alt+← is the desktop's own; Alt+↑ belongs to a track's name.
    expect(actionFor(k('ArrowLeft', { alt: true, ctrl: true }))).toBeNull();
    expect(actionFor(k('ArrowUp', { alt: true }))).toBeNull();
    expect(actionFor(k('KeyK', { alt: true }))).toBeNull();
    // In a text field it moves by words.
    expect(actionFor(k('ArrowLeft', { alt: true, inField: true }))).toBeNull();
  });

  it('T taps the tempo; a held T is one tap, and with a modifier or in a text field it is none', () => {
    expect(actionFor(k('KeyT'))).toBe('tapTempo');
    expect(repeats('tapTempo')).toBe(false);
    for (const held of [{ ctrl: true }, { alt: true }, { shift: true }, { inField: true }])
      expect(actionFor(k('KeyT', held))).toBeNull();
  });

  it('repeats only zoom, cursor moves, nudges and pages', () => {
    expect(repeats('zoomIn')).toBe(true);
    expect(repeats('cursorRight')).toBe(true);
    expect(repeats('nudgeLeft')).toBe(true);
    expect(repeats('nudgeRightFine')).toBe(true);
    expect(repeats('pageRight')).toBe(true);
    expect(repeats('pageLeft')).toBe(true);
    expect(repeats('playStop')).toBe(false);
    expect(repeats('undo')).toBe(false);
  });

  it('PageUp and PageDown scroll the song a page sideways, anywhere but in a field', () => {
    expect(actionFor(k('PageUp'))).toBe('pageLeft');
    expect(actionFor(k('PageDown'))).toBe('pageRight');
    expect(actionFor(k('PageDown', { inField: true }))).toBeNull();
    expect(actionFor(k('PageDown', { ctrl: true }))).toBeNull();
    expect(actionFor(k('PageDown', { alt: true }))).toBeNull();
  });

  it("on the scroll bar's thumb the arrows, pages and End scroll it; Space and Home stay global", () => {
    const thumb = (tagName: string) =>
      ({ tagName, closest: (s: string) => (s === '.hs-thumb' ? {} : null) }) as unknown as Element;
    for (const code of ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'End'])
      expect(keysToFocus(thumb('DIV'), code)).toBe(true);
    expect(keysToFocus(thumb('DIV'), 'Space')).toBe(false);
    expect(keysToFocus(thumb('DIV'), 'Home')).toBe(false);
    expect(keysToFocus(thumb('DIV'), 'KeyZ')).toBe(false);
    expect(keysToFocus(thumb('DIV'), 'Delete')).toBe(false);
  });
});
