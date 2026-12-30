// Files from other programs, held over the window and let go there.
import type { Page } from '@playwright/test';

/** The program's own window: it knows the path of a file, and its file picker answers `picks`. */
export async function withShell(page: Page, picks: string[] = []): Promise<void> {
  await page.addInitScript((paths) => {
    (window as unknown as { kbShell: object }).kbShell = {
      // A picture dragged out of a web page has no place on the disk.
      pathForFile: (file: File) => (file.name.startsWith('page-') ? '' : `/files/${file.name}`),
      pickAudio: async () => paths,
    };
  }, picks);
}

/** Files held over a point of the window, or let go there. True when the window took them. */
export async function files(
  page: Page,
  type: 'dragover' | 'drop' | 'dragleave',
  names: string[],
  [x, y]: [number, number],
): Promise<boolean> {
  return page.evaluate(
    ({ type, names, x, y }) => {
      const dt = new DataTransfer();
      for (const n of names) dt.items.add(new File(['sound'], n));
      const e = new DragEvent(type, {
        dataTransfer: dt,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      });
      (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(e);
      return e.defaultPrevented;
    },
    { type, names, x, y },
  );
}
