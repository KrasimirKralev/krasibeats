// The KrasiBeats window's preload (app/preload.cjs) exposes window.kbShell;
// a plain browser has none.

export interface KbShell {
  /** Opens (or focuses) the agent's own window at /#view=agent; it fetches its token itself. */
  popOutAgent?: () => void;
  /** The API token, given only after the shell re-checks that the core owns the port; '' if not. */
  getToken?: () => Promise<string>;
  /** Shows a file of the songs in the file manager. */
  showItem?: (path: string) => void;
  /** Asks for a MAGDA project (.mgd) with the desktop's file dialog; '' if cancelled. */
  pickProject?: () => Promise<string>;
  /**
   * Asks for sound files with the desktop's file dialog, or for `one` whose drums are read: their
   * full paths, none if cancelled.
   */
  pickAudio?: (one?: boolean) => Promise<string[]>;
  /** The full path of a file dropped on the window; '' for one that is not on the disk. */
  pathForFile?: (file: File) => string;
}

export function shell(): KbShell | undefined {
  return (globalThis as { kbShell?: KbShell }).kbShell;
}
