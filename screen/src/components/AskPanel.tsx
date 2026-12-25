import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { server, ui, useStore } from '../api/store.ts';

/**
 * The window's own question, at the place the step was asked for and kept inside the window: a
 * title, one or two plain sentences, and two buttons (three with `other`). The safe answer has the focus, so an Enter
 * by habit drops nothing; Esc answers no (`escape()`); Tab stays on its buttons until it is
 * answered, and the other keys are the question's (`keysToFocus`). The focus then goes back to
 * the name of the track it was about.
 */
export function AskPanel() {
  const ask = useStore(ui, (s) => s.ask);
  const tracks = useStore(server, (s) => s.song?.tracks);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const gone = !!ask && !!tracks && !tracks.some((t) => t.id === ask.trackId);

  // Its track went (an undo, the agent): the question has nothing left to ask about.
  useEffect(() => {
    if (gone) ask?.answer(false);
  }, [gone, ask]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!ask || !el) {
      setPos(null);
      return;
    }
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(ask.x, window.innerWidth - width - 16)),
      top: Math.max(8, Math.min(ask.y, window.innerHeight - height - 16)),
    });
    el.querySelector<HTMLButtonElement>('button.no')?.focus();
    const trackId = ask.trackId;
    return () => {
      // Back to the track's name; a name that is gone leaves the focus where it lands.
      document.querySelector<HTMLElement>(`[data-track-name="${trackId}"]`)?.focus();
    };
  }, [ask]);

  if (!ask || gone) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length];
    e.preventDefault();
    next?.focus();
  };

  return (
    <div
      ref={ref}
      className="pop askp card box"
      role="alertdialog"
      aria-labelledby="askp-title"
      aria-describedby="askp-text"
      style={pos ?? { left: ask.x, top: ask.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="chead" id="askp-title">
        {ask.title}
      </div>
      <p className="asktext" id="askp-text">
        {ask.text}
      </p>
      <div className="facts">
        {ask.other && (
          <button type="button" className="mini yes" onClick={() => ask.answer('other')}>
            {ask.other}
          </button>
        )}
        <button
          type="button"
          className={ask.other ? 'mini' : 'mini yes'}
          onClick={() => ask.answer(true)}
        >
          {ask.yes}
        </button>
        <button type="button" className="mini no" onClick={() => ask.answer(false)}>
          {ask.no}
        </button>
      </div>
    </div>
  );
}
