// The system's clipboard, by the browser's own `copy` event: `navigator.clipboard` asks for a
// permission, and the KrasiBeats window grants none (app/main.cjs).

/** Puts a text there. False when the browser did not let it: that takes a key or a press. */
export function copyText(text: string): boolean {
  let put = false;
  const write = (e: ClipboardEvent) => {
    e.clipboardData?.setData('text/plain', text);
    // Else what is selected in the window goes there instead.
    e.preventDefault();
    e.stopImmediatePropagation();
    put = e.clipboardData !== null;
  };
  document.addEventListener('copy', write, true);
  const done = document.execCommand('copy');
  document.removeEventListener('copy', write, true);
  return done && put;
}
