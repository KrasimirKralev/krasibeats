import { TRACK_COLORS, type TrackColor } from '../../../core/src/model/types.ts';

/** The colours in a right-click menu, with the one it has marked. */
export function Swatches({
  color: own,
  onPick,
}: {
  color: TrackColor;
  onPick: (color: TrackColor) => void;
}) {
  return (
    <div className="swatches" role="group" aria-label="Colour">
      {TRACK_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="menuitemradio"
          className="sw"
          aria-checked={color === own}
          aria-label={`Colour ${color}`}
          title={color.toUpperCase()}
          style={{ background: `var(--c-${color})` }}
          onClick={() => onPick(color)}
        >
          {color === own ? '✓' : ''}
        </button>
      ))}
    </div>
  );
}
