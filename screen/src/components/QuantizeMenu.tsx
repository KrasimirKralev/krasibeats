import { useLayoutEffect, useRef, useState } from 'react';
import type { Grid } from '../../../core/src/model/time.ts';
import type { DrumClip } from '../../../core/src/model/types.ts';
import { quantize } from '../actions-arrange.ts';
import { ui, useStore } from '../api/store.ts';
import { GRID_WORDS } from '../interaction/quantize.ts';
import { SIGNS } from '../interaction/signs.ts';
import { MenuShell } from './MenuShell.tsx';

/** QUANTIZE in the bar of the drum grid: choosing a grid in its menu puts the hits on its lines. */
export function QuantizeMenu({ clip }: { clip: DrumClip }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shown = useRef<HTMLButtonElement>(null);
  const res = useStore(ui, (s) => s.drumRes);
  const empty = clip.notes.length === 0;

  // The grid on the screen is the likely one, so Enter opens the menu on it, not on 1/4.
  useLayoutEffect(() => {
    if (at) shown.current?.focus();
  }, [at]);

  const open = () => {
    const box = button.current!.getBoundingClientRect();
    setAt({ x: box.left, y: box.bottom + 4 });
  };
  // Back to the button: the focus fell to the page, where Delete means the chosen clips.
  const close = () => {
    setAt(null);
    button.current?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`mini${at ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        title={SIGNS.quantize}
        onClick={at ? close : open}
      >
        Quantize <span aria-hidden="true">▾</span>
      </button>
      <MenuShell at={at} label="Quantize" opener={button} onClose={close}>
        {(Object.keys(GRID_WORDS) as Grid[]).map((grid) => (
          <button
            key={grid}
            ref={grid === res ? shown : undefined}
            type="button"
            role="menuitem"
            className="item"
            disabled={empty}
            onClick={() => {
              close();
              void quantize(clip, grid);
            }}
          >
            {GRID_WORDS[grid]}
          </button>
        ))}
        {empty ? (
          <div className="why">This clip has no hits yet</div>
        ) : (
          <div className="what">Each hit goes to the nearest line</div>
        )}
      </MenuShell>
    </>
  );
}
