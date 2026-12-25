import { useLayoutEffect, useRef } from 'react';
import type { Clip } from '../../../core/src/model/types.ts';
import { renameClip } from '../actions-arrange.ts';
import { server } from '../api/store.ts';

/** The core's limit of a clip's name. */
const NAME_MAX = 100;
const BOX_W = 180;

/**
 * RENAME in the clip's menu opens the name here, over the clip's bar: Enter or a click elsewhere
 * keeps it, Esc leaves the old one. The box is as wide as a name needs, also on a short clip, and
 * stays inside the lanes.
 */
export function ClipName({
  clip,
  left,
  width,
  laneWidth,
  onDone,
}: {
  clip: Clip;
  /** The clip's left edge and width in the lane, px. */
  left: number;
  width: number;
  laneWidth: number;
  onDone: () => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  const songDir = useRef(server.get().songDir);
  const visible = Math.min(left + width, laneWidth) - Math.max(left, 0);
  const w = Math.max(BOX_W, Math.min(visible, 2 * BOX_W));
  const keep = (text: string) => {
    const name = text.trim();
    // A copy of the song has a clip with the same id: the name was typed for the other one.
    const sameSong = server.get().songDir === songDir.current;
    if (name && name !== clip.name && sameSong) void renameClip(clip.id, name);
  };
  const done = (text: string | null) => {
    if (over.current) return;
    over.current = true;
    if (text !== null) keep(text);
    onDone();
  };
  // The view ran on (FOLLOW, the wheel) and took the clip off the screen with its name still
  // open: that is a click elsewhere, not an Esc.
  const latest = useRef(keep);
  latest.current = keep;
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      if (!over.current && el) latest.current(el.value);
    };
  }, []);
  return (
    <input
      ref={box}
      className="cname-edit"
      aria-label="Clip name"
      defaultValue={clip.name}
      maxLength={NAME_MAX}
      autoFocus
      style={{ left: Math.max(0, Math.min(left, laneWidth - w)), width: w }}
      onFocus={(e) => e.currentTarget.select()}
      // A press, a double-click or a right-click in the name is the text's, not the song's.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onBlur={(e) => done(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(e.currentTarget.value);
        else if (e.key === 'Escape') done(null);
        else return;
        // Esc is the name's alone: the clip under it stays selected.
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
}
