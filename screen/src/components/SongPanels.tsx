import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Song } from '../../../core/src/model/types.ts';
import { closeSongPanel } from '../actions-song.ts';
import { ui, useStore } from '../api/store.ts';
import { AudioPanel } from './AudioPanel.tsx';
import { ExportPanel } from './ExportPanel.tsx';
import { KeysPanel } from './KeysPanel.tsx';
import { RecordPanel } from './RecordPanel.tsx';
import { VersionsPanel } from './VersionsPanel.tsx';

/** The panel the song menu opened, if any: one at a time. */
export function SongPanels({ song }: { song: Song }) {
  const panel = useStore(ui, (s) => s.songPanel);
  if (panel === 'export') return <ExportPanel song={song} />;
  if (panel === 'versions') return <VersionsPanel />;
  if (panel === 'keys') return <KeysPanel />;
  if (panel === 'audio') return <AudioPanel />;
  if (panel === 'record') return <RecordPanel song={song} />;
  return null;
}

/** Under what opens it (also when a key opened it), or over it when that is low in the window. */
function besideOpener(opener: string, height: number): { x: number; y: number } {
  const from = document.querySelector(opener)?.getBoundingClientRect();
  if (!from) return { x: 24, y: 150 };
  const low = from.top > window.innerHeight / 2;
  return { x: from.left, y: low ? from.top - height - 6 : from.bottom + 6 };
}

interface Props {
  /** The words of its head, and its name for screen readers. */
  title: string;
  name: string;
  className: string;
  /** What has the focus when it opens (a selector inside the panel). */
  focus: string;
  /** What it belongs to: where it stands and where the focus goes when it closes. */
  opener?: string;
  children: ReactNode;
}

/**
 * The shell of the song menu's panels, in the look of CHECK SYNC: a head with ✕, kept inside the
 * window as it grows. Not modal: the window goes on, and Space, Ctrl+Z and the rest are the song's.
 * Closed, the focus goes back to the song's name (or its own opener) when it was in the panel.
 */
export function SongPanel(props: Props) {
  const { title, name, className, focus, opener = '.songname', children } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const { width, height } = el.getBoundingClientRect();
      const at = besideOpener(opener, height);
      const left = Math.max(8, Math.min(at.x, window.innerWidth - width - 16));
      const top = Math.max(8, Math.min(at.y, window.innerHeight - height - 16));
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [opener]);

  useLayoutEffect(() => {
    const el = ref.current;
    el?.querySelector<HTMLElement>(focus)?.focus();
    return () => {
      const active = document.activeElement;
      if (active && active !== document.body && !el?.contains(active)) return;
      document.querySelector<HTMLElement>(opener)?.focus();
    };
    // Once, when it opens: `focus` and `opener` never change while a panel is up.
  }, []);

  return (
    <div
      ref={ref}
      className={`pop songp card box ${className}`}
      role="dialog"
      aria-label={name}
      style={pos ?? { left: 24, top: 150 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="chead">
        <span>{title}</span>
        <button
          type="button"
          className="onoff close"
          aria-label="Close (Esc)"
          onClick={closeSongPanel}
        >
          ✕
        </button>
      </div>
      {children}
    </div>
  );
}
