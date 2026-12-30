import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { setUi, ui, useStore } from '../api/store.ts';

const HELP = 'drag the header to reorder, double-click to rename, Alt+arrows to move';

interface Props {
  /** Of the track, or of the group. */
  id: string;
  name: string;
  /** What the field for a new name is called. */
  label: string;
  onRename: (name: string) => void;
  /** Alt+↑ or Alt+↓: for the keyboard what a drag of the header is for the mouse. */
  onStep: (dir: -1 | 1) => void;
}

/** The name on a header. A double-click or F2 opens it for typing. */
export function RowName({ id, name, label, onRename, onStep }: Props) {
  const [editing, setEditing] = useState(false);
  // RENAME in the header's right-click menu opens it here, like a double-click.
  const asked = useStore(ui, (s) => s.renameTrack === id);
  useEffect(() => {
    if (!asked) return;
    setEditing(true);
    setUi({ renameTrack: null });
  }, [asked]);
  // Enter and Esc leave the field for the name itself, so that the keys go on from there; Tab and a
  // click have somewhere else to go.
  const ref = useRef<HTMLSpanElement>(null);
  const back = useRef(false);
  useLayoutEffect(() => {
    if (!editing && back.current) ref.current?.focus({ preventScroll: true });
    back.current = false;
  }, [editing]);

  if (editing)
    return (
      <input
        className="hname-edit"
        aria-label={label}
        defaultValue={name}
        autoFocus
        onBlur={(e) => {
          setEditing(false);
          const typed = e.currentTarget.value.trim();
          if (typed && typed !== name) onRename(typed);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          if (e.key === 'Escape') e.currentTarget.value = name;
          back.current = true;
          e.currentTarget.blur();
        }}
      />
    );
  return (
    <span
      ref={ref}
      className="hname disp"
      role="button"
      tabIndex={0}
      aria-label={`${name}: ${HELP}`}
      data-track-name={id}
      onDoubleClick={() => setEditing(true)}
      onKeyDown={(e) => {
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          e.stopPropagation();
          onStep(e.key === 'ArrowUp' ? -1 : 1);
        } else if (e.key === 'F2') {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      {name}
    </span>
  );
}
