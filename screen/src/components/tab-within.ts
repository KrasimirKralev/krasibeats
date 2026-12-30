import type { KeyboardEvent } from 'react';

/** Tab goes round the controls of a panel that is to be answered before anything else. */
export function tabWithin(e: KeyboardEvent, panel: Element | null): void {
  if (e.key !== 'Tab' || !panel) return;
  const stops = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), input')];
  const i = stops.indexOf(document.activeElement as HTMLElement);
  e.preventDefault();
  stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
}
