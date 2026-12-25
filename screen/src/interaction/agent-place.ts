// Where the agent pop-up stands: whole inside the window, on any window size and after any drag.

export const POP_W = 470;
export const POP_H = 600;
/** The shortest near the window's foot: head, a few lines, chips, what is selected, the input. */
export const POP_MIN_H = 354;
/** Room left at the window's right and bottom edges, for the pop-up's 10 px shadow. */
const EDGE = 12;

export interface AgentPlace {
  x: number;
  y: number;
  height: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Where it opens before it is moved: near the top right, as in the mockup. */
function opening(width: number, height: number): { x: number; y: number } {
  return {
    x: Math.max(12, width - POP_W - 70),
    y: Math.min(168, Math.max(12, height - POP_H - 60)),
  };
}

/**
 * The pop-up's place for a window of `width` x `height`: where it was left (or where it opens),
 * moved in just far enough to be whole inside, and as tall as the room under it allows.
 */
export function agentPlace(
  pos: { x: number; y: number } | null,
  width: number,
  height: number,
): AgentPlace {
  const p = pos ?? opening(width, height);
  const x = clamp(p.x, 0, width - POP_W - EDGE);
  const y = clamp(p.y, 0, height - POP_MIN_H - EDGE);
  return { x, y, height: clamp(height - y - 24, POP_MIN_H, POP_H) };
}
