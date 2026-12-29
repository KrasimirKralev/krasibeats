// Key map. Matches the physical key (KeyboardEvent.code) so the shortcuts keep working
// when the Bulgarian phonetic layout is active.

export type Action =
  | 'playStop'
  | 'record'
  | 'retake'
  | 'split'
  | 'duplicate'
  | 'join'
  | 'delete'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'selectAll'
  | 'undo'
  | 'redo'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomSelection'
  | 'zoomSong'
  | 'gridFiner'
  | 'gridCoarser'
  | 'snapToggle'
  | 'home'
  | 'loop'
  | 'escape'
  | 'agent'
  | 'mixer'
  | 'cursorLeft'
  | 'cursorRight'
  | 'nudgeLeft'
  | 'nudgeRight'
  | 'nudgeLeftFine'
  | 'nudgeRightFine'
  | 'trackUp'
  | 'trackDown'
  | 'pageLeft'
  | 'pageRight'
  | 'marker'
  | 'tapTempo'
  | 'importAudio'
  | 'export'
  | 'keys';

export interface KeyInput {
  code: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  /** Focus is in a text field or a select: only Esc, Ctrl+K and `TAKE_KEYS` stay global. */
  inField: boolean;
}

/** They type nothing, so a take starts, stops and starts again from wherever the hand is. */
const TAKE_KEYS: Record<string, Action> = { F9: 'record', F10: 'retake' };

/** A key for the take: no field, menu or panel has a use for it, and none may keep it. */
export function isTakeKey(code: string): boolean {
  return TAKE_KEYS[code] !== undefined;
}

const PLAIN: Record<string, Action> = {
  Space: 'playStop',
  ...TAKE_KEYS,
  Delete: 'delete',
  Backspace: 'delete',
  Equal: 'zoomIn',
  NumpadAdd: 'zoomIn',
  Minus: 'zoomOut',
  NumpadSubtract: 'zoomOut',
  KeyZ: 'zoomSelection',
  KeyW: 'zoomSong',
  Home: 'home',
  KeyL: 'loop',
  KeyM: 'mixer',
  KeyK: 'marker',
  KeyT: 'tapTempo',
  Escape: 'escape',
  ArrowLeft: 'cursorLeft',
  ArrowRight: 'cursorRight',
  ArrowUp: 'trackUp',
  ArrowDown: 'trackDown',
  PageUp: 'pageLeft',
  PageDown: 'pageRight',
  F1: 'keys',
};

const MOD: Record<string, Action> = {
  KeyE: 'split',
  KeyD: 'duplicate',
  KeyJ: 'join',
  KeyC: 'copy',
  KeyX: 'cut',
  KeyV: 'paste',
  KeyA: 'selectAll',
  KeyZ: 'undo',
  KeyY: 'redo',
  Digit1: 'gridFiner',
  Digit2: 'gridCoarser',
  Digit4: 'snapToggle',
  KeyL: 'loop',
  KeyK: 'agent',
  KeyI: 'importAudio',
};

const ALT: Record<string, Action> = { ArrowLeft: 'nudgeLeft', ArrowRight: 'nudgeRight' };

const ALT_SHIFT: Record<string, Action> = {
  ArrowLeft: 'nudgeLeftFine',
  ArrowRight: 'nudgeRightFine',
};

export function actionFor(k: KeyInput): Action | null {
  const mod = k.ctrl || k.meta;
  // Every other key with Alt is the desktop's, or belongs to a track's name (Alt+↑ moves it).
  if (k.alt) return mod || k.inField ? null : ((k.shift ? ALT_SHIFT : ALT)[k.code] ?? null);
  if (k.inField) {
    if (k.code === 'Escape') return 'escape';
    if (mod) return k.code === 'KeyK' ? 'agent' : null;
    return k.shift ? null : (TAKE_KEYS[k.code] ?? null);
  }
  if (mod) {
    if (k.code === 'KeyZ' && k.shift) return 'redo';
    // Ctrl+Shift+I is the window's own (the developer tools).
    if (k.code === 'KeyI' && k.shift) return null;
    if (k.code === 'KeyE' && k.shift) return 'export';
    return MOD[k.code] ?? null;
  }
  // "?": the keys overview.
  if (k.shift && k.code === 'Slash') return 'keys';
  // Shift+Equal is "+" on a US keyboard; other shifted keys stay free.
  if (k.shift && k.code !== 'Equal') return null;
  return PLAIN[k.code] ?? null;
}

/** Actions that must not fire again while the key auto-repeats. */
export function repeats(action: Action): boolean {
  return (
    action === 'zoomIn' ||
    action === 'zoomOut' ||
    action === 'cursorLeft' ||
    action === 'cursorRight' ||
    action === 'nudgeLeft' ||
    action === 'nudgeRight' ||
    action === 'nudgeLeftFine' ||
    action === 'nudgeRightFine' ||
    action === 'trackUp' ||
    action === 'trackDown' ||
    action === 'pageLeft' ||
    action === 'pageRight'
  );
}

/** Inside the agent pop-up the keys are words to the agent, as in a text field. */
export function inAgent(el: Element | null): boolean {
  return el?.closest('.agent') != null;
}

/** The window's question (CONSOLIDATE's takes, a REPLACE): its keys are its own until answered. */
export function inAsk(el: Element | null): boolean {
  return el?.closest('.askp') != null;
}

/** The thumb of the scroll bar under the song: the arrows and pages are its own there. */
export function inScrollThumb(el: Element | null): boolean {
  return el?.closest('.hs-thumb') != null;
}

/** The sync panel (CHECK SYNC…). */
export function inSync(el: Element | null): boolean {
  return el?.closest('.syncp') != null;
}

/** The song menu's panels (EXPORT…). */
export function inSongPanel(el: Element | null): boolean {
  return el?.closest('.songp') != null;
}

/** A list of names: the songs behind the song's name, the effects to add. */
function inNames(el: Element | null): boolean {
  return el?.closest('.songmenu') != null || el?.closest('[aria-label="Add an effect"]') != null;
}

const PANEL_KEYS = new Set([
  'Delete',
  'Backspace',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

/** What stays the song's in a list of names: play/stop, and the keys overview (F1, ?). */
const NAMES_PASS = new Set(['Space', 'F1', 'Slash']);

/** What the scroll thumb takes for itself; Home stays "go to bar 1" and Space stays play/stop. */
const THUMB_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'End']);

/**
 * Whether a key goes to the focused element instead of the shortcuts: in a text field, and in the
 * agent pop-up or the window's question, except Space on one of their buttons. Space is play/stop
 * everywhere: on a focused PLAY IT it pressed the button again and restarted the song instead of
 * stopping it. In the question, Delete must not delete the selected clips behind it.
 * `chord`: Ctrl, Cmd or Alt is held.
 */
export function keysToFocus(el: Element | null, code: string, chord = false): boolean {
  if (isField(el)) return true;
  // The first letter of a name is what a hand types to find it: K put a marker, L was the loop.
  if (inNames(el)) return !chord && !NAMES_PASS.has(code);
  if (inScrollThumb(el)) return THUMB_KEYS.has(code);
  // The sync panel is not modal (Space, Ctrl+Z work there), but Delete on a focused FIX deleted
  // the selected clips behind it, and the arrows moved the cursor.
  if (inSync(el)) return PANEL_KEYS.has(code);
  // The same in the song menu's panels, where the arrows choose between MP3, WAV and STEMS.
  if (inSongPanel(el)) return PANEL_KEYS.has(code);
  if (!inAgent(el) && !inAsk(el)) return false;
  return !(code === 'Space' && el?.tagName === 'BUTTON');
}

/** Element kinds where typing goes to the element, not to the shortcuts. */
export function isField(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'range';
  }
  return (el as HTMLElement).isContentEditable === true;
}
