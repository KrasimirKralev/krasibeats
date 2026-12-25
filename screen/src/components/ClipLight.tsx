import { setUi, ui, useStore } from '../api/store.ts';
import { clearClip } from '../interaction/clip-light.ts';
import { formatDb } from '../interaction/format.ts';

/**
 * IN n's CLIP light: red once the input reaches CLIP_DB, until clicked. Dark it is not
 * there at all: at 1280 the IN box is narrow and its room would cut the track's name. A click
 * tells the core nothing.
 */
export function ClipLight({ input }: { input: 0 | 1 }) {
  const peak = useStore(ui, (s) => s.inputClip[input]);
  if (peak === null) return null;
  const label = `IN ${input + 1} clipped: peak ${formatDb(peak)} dB. Click to clear`;
  return (
    <button
      type="button"
      className="cliplight lit"
      aria-label={label}
      title={label}
      onClick={() => setUi((s) => ({ inputClip: clearClip(s.inputClip, input) }))}
    >
      CLIP
    </button>
  );
}
