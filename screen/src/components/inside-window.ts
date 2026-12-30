/** Where a panel asked for at a place stands: there, unless it would reach past the window. */
export function insideWindow(el: Element, at: { x: number; y: number }) {
  const { width, height } = el.getBoundingClientRect();
  return {
    left: Math.max(8, Math.min(at.x, window.innerWidth - width - 16)),
    top: Math.max(8, Math.min(at.y, window.innerHeight - height - 16)),
  };
}
