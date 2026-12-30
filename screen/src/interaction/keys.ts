// KEYS… (? or F1): every shortcut of the window in one overview. The keys are read off `actionFor`
// itself, so one that is added, moved or taken away there shows here by itself. The words are one
// line for each action, and the type asks for that line when there is a new action.
import { actionFor, type Action } from './keyboard.ts';

export interface KeyRow {
  keys: string[];
  words: string;
}

export interface KeySection {
  title: string;
  rows: KeyRow[];
}

type Group = 'PLAY AND RECORD' | 'VIEW' | 'EDIT' | 'PANELS';

/** The rows in their order. Two actions with the same words share a row, as ← and → do. */
const WORDS: Record<Action, readonly [Group, string]> = {
  playStop: ['PLAY AND RECORD', 'Play, or stop'],
  record: ['PLAY AND RECORD', 'Record, or stop the take'],
  retake: ['PLAY AND RECORD', 'Throw the take away, record it again'],
  loop: ['PLAY AND RECORD', 'Loop the selection, or loop off'],
  home: ['PLAY AND RECORD', 'Back to bar 1'],
  marker: ['PLAY AND RECORD', 'Put a marker at the play line'],
  tapTempo: ['PLAY AND RECORD', 'Tap the tempo, four times or more'],
  cursorLeft: ['PLAY AND RECORD', 'Move the cursor by a grid step'],
  cursorRight: ['PLAY AND RECORD', 'Move the cursor by a grid step'],
  zoomIn: ['VIEW', 'Zoom in, zoom out'],
  zoomOut: ['VIEW', 'Zoom in, zoom out'],
  zoomSelection: ['VIEW', 'Fit the selection into the window'],
  zoomSong: ['VIEW', 'Fit the whole song into the window'],
  pageLeft: ['VIEW', 'A page back, a page on'],
  pageRight: ['VIEW', 'A page back, a page on'],
  trackUp: ['VIEW', 'Choose the track above, below'],
  trackDown: ['VIEW', 'Choose the track above, below'],
  gridFiner: ['VIEW', 'Finer grid, coarser grid'],
  gridCoarser: ['VIEW', 'Finer grid, coarser grid'],
  snapToggle: ['VIEW', 'Snap to the grid, on or off'],
  mixer: ['VIEW', 'Show or hide the mixer'],
  undo: ['EDIT', 'Undo'],
  redo: ['EDIT', 'Redo'],
  cut: ['EDIT', 'Cut'],
  copy: ['EDIT', 'Copy'],
  paste: ['EDIT', 'Paste at the cursor · a link: its drums'],
  duplicate: ['EDIT', 'Duplicate'],
  delete: ['EDIT', 'Delete the selection'],
  split: ['EDIT', 'Split at the cursor'],
  join: ['EDIT', 'Join the selected clips'],
  nudgeLeft: ['EDIT', 'Move the clips by a grid step'],
  nudgeRight: ['EDIT', 'Move the clips by a grid step'],
  nudgeLeftFine: ['EDIT', 'Move the clips by 10 ms'],
  nudgeRightFine: ['EDIT', 'Move the clips by 10 ms'],
  selectAll: ['EDIT', 'Select every clip'],
  agent: ['PANELS', 'The agent'],
  export: ['PANELS', 'Export…'],
  importAudio: ['PANELS', 'Import audio…'],
  keys: ['PANELS', 'These keys'],
  escape: ['PANELS', 'Close, or select nothing'],
};

/**
 * What is no key of the table: the keys one control has while it has the focus (Fader.tsx,
 * Knob.tsx, TrackHeader.tsx, Markers.tsx, DrumGrid.tsx, BassRoll.tsx), and the mouse with a key held
 * (Timeline.tsx). Written by hand, so `keys.spec.ts` tries every one of them.
 */
const BESIDE: readonly KeySection[] = [
  {
    title: 'ON A TRACK, A FADER, A KNOB',
    rows: [
      { keys: ['F2'], words: 'Rename the track, group or marker' },
      { keys: ['ALT+↑', 'ALT+↓'], words: 'Move the track or group up, down' },
      { keys: ['ENTER', 'DEL'], words: 'Go to the marker, remove it' },
      { keys: ['↑', '↓'], words: 'Turn it up, down · SHIFT: finer' },
    ],
  },
  {
    title: 'IN THE DRUM GRID',
    rows: [
      { keys: ['←', '→', '↑', '↓'], words: 'Choose a place' },
      { keys: ['PAGE UP', 'PAGE DOWN'], words: 'A bar back, a bar on' },
      { keys: ['HOME', 'END'], words: 'To the start, to the end' },
      { keys: ['ENTER', 'DEL'], words: 'Add a hit, take it out' },
    ],
  },
  {
    title: 'IN THE NOTES OF A BASS',
    rows: [
      { keys: ['←', '→'], words: 'Choose a note' },
      { keys: ['↑', '↓'], words: 'Its pitch · SHIFT: an octave' },
      { keys: ['ALT+←', 'ALT+→'], words: 'Move it by a sixteenth' },
      { keys: ['DEL'], words: 'Take it out' },
      { keys: ['ENTER'], words: 'Write the changes' },
    ],
  },
  {
    title: 'WITH THE MOUSE',
    rows: [
      { keys: ['CTRL+WHEEL'], words: 'Zoom where you point' },
      { keys: ['SHIFT+WHEEL'], words: 'Along the song' },
      { keys: ['SHIFT+CLICK', 'CTRL+CLICK'], words: 'Select one more clip' },
      { keys: ['CTRL+DRAG'], words: 'Copy the clips you drag' },
    ],
  },
];

/** Every key not named by its last letter, as it is printed: a new shortcut needs no line here. */
const PRINTED: Record<string, string> = {
  Space: 'SPACE',
  Home: 'HOME',
  End: 'END',
  Insert: 'INSERT',
  Delete: 'DEL',
  Backspace: 'BACKSPACE',
  Enter: 'ENTER',
  Tab: 'TAB',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'PAGE UP',
  PageDown: 'PAGE DOWN',
  Equal: '+',
  Minus: '−',
  NumpadAdd: '+',
  NumpadSubtract: '−',
  Slash: '/',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Escape: 'ESC',
  ContextMenu: 'MENU',
  Pause: 'PAUSE',
  PrintScreen: 'PRINT',
  ScrollLock: 'SCROLL LOCK',
  NumpadEnter: 'ENTER',
  NumpadMultiply: '×',
  NumpadDivide: '÷',
  NumpadDecimal: 'NUM .',
};
/** With Shift these have a sign of their own: "?" and not "SHIFT+/". */
const SHIFTED: Record<string, string> = { Slash: '?' };

const CODES = [
  ...Object.keys(PRINTED),
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => [`Digit${i}`, `Numpad${i}`]).flat(),
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
];

export interface Shortcut {
  action: Action;
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** "CTRL+SHIFT+Z". */
  name: string;
}

/** Every press that does something, found by trying them all. */
export function shortcuts(): Shortcut[] {
  const found: Shortcut[] = [];
  for (const code of CODES)
    for (const alt of [false, true])
      for (const ctrl of [false, true]) {
        const act = (shift: boolean) =>
          actionFor({ code, ctrl, alt, shift, meta: false, inField: false });
        for (const shift of [false, true]) {
          const action = act(shift);
          // Shift held along with a key that does the same without it is no key of its own.
          if (!action || (shift && act(false) === action)) continue;
          const sign = shift ? SHIFTED[code] : undefined;
          const held = [ctrl && 'CTRL', alt && 'ALT', shift && !sign && 'SHIFT'].filter(Boolean);
          const key =
            sign ?? PRINTED[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'NUM ');
          found.push({ action, code, ctrl, alt, shift, name: [...held, key].join('+') });
        }
      }
  return found;
}

/** The key table's own sections: what `shortcuts` finds, under the words of its action. */
export function tableSections(): KeySection[] {
  const all = shortcuts();
  const sections = new Map<string, KeyRow[]>();
  for (const [action, [title, words]] of Object.entries(WORDS)) {
    const rows = sections.get(title) ?? [];
    sections.set(title, rows);
    let row = rows.find((r) => r.words === words);
    if (!row) rows.push((row = { keys: [], words }));
    for (const { action: does, name } of all)
      if (does === action && !row.keys.includes(name)) row.keys.push(name);
  }
  return [...sections].map(([title, rows]) => ({ title, rows }));
}

export function keyOverview(): KeySection[] {
  return [...tableSections(), ...BESIDE];
}
