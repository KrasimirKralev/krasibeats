import { tapState, tapTempo } from '../actions-arrange.ts';
import { useStore } from '../api/store.ts';
import { SIGNS } from '../interaction/signs.ts';

/**
 * TAP, in the corner of the tempo box. It counts at the press, not at the release, which comes
 * when it comes, and blinks at each tap: also for one made with T.
 */
export function TapButton() {
  const hits = useStore(tapState, (s) => s.hits);
  return (
    <button
      type="button"
      className="sq t-tap"
      // Two names for one blink: the other name starts it again.
      data-hit={hits === 0 ? undefined : hits % 2 ? 'odd' : 'even'}
      aria-label="Tap the tempo (T)"
      title={SIGNS.tap}
      onPointerDown={(e) => {
        if (e.button === 0) tapTempo(e.timeStamp);
      }}
      onClick={(e) => {
        // Enter on the button: a click without a pointer.
        if (e.detail === 0) tapTempo(e.timeStamp);
      }}
    >
      TAP
    </button>
  );
}
