// The contrast audit the window's specs share: every visible word against what is behind it
// (WCAG AA: 4.5:1, or 3:1 for large text, 24 px and up, or 18.66 px and up in bold).
import type { Page } from '@playwright/test';

interface Low {
  text: string;
  where: string;
  ratio: number;
  need: number;
  color: string;
  behind: string;
}

/** Runs in the page: every visible text node against the first solid colour behind it. */
function audit(): Low[] {
  type Rgba = { r: number; g: number; b: number; a: number };
  const parse = (c: string): Rgba | null => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1]!
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    return { r: p[0] ?? 0, g: p[1] ?? 0, b: p[2] ?? 0, a: p.length > 3 ? (p[3] ?? 1) : 1 };
  };
  const over = (top: Rgba, under: Rgba): Rgba => ({
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
    a: 1,
  });
  const lum = (c: Rgba): number => {
    const f = (v: number) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const hex = (c: Rgba): string =>
    `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

  const solid = (layers: Rgba[]): Rgba => {
    let base: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) base = over(layer, base);
    return base;
  };
  const fills = (stack: Element[]): Rgba[] => {
    const layers: Rgba[] = [];
    for (const n of stack) {
      const bg = parse(getComputedStyle(n).backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
    }
    return layers;
  };
  /**
   * The colour behind a text: what is painted under its middle, the box it stands in included.
   * Read off the stack at that point, so a block that lies behind it without being its parent
   * counts (a bar number over the loop). Null when something else is drawn over the text.
   */
  const behind = (el: Element, x: number, y: number): Rgba | null => {
    const stack = document.elementsFromPoint(x, y);
    const at = stack.indexOf(el);
    if (at < 0) {
      // Not hit there (off screen, or it takes no pointer): its own and its ancestors' fills.
      const up: Element[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) up.push(n);
      return solid(fills(up));
    }
    const above = stack.slice(0, at).filter((n) => !el.contains(n));
    if (fills(above).some((c) => c.a >= 1)) return null;
    return solid(fills(stack.slice(at)));
  };
  /** How faded an element is drawn: the product of its own and its ancestors' opacity. */
  const fade = (el: Element): number => {
    let a = 1;
    for (let n: Element | null = el; n; n = n.parentElement) {
      a *= Number(getComputedStyle(n).opacity);
    }
    return a;
  };

  const low: Low[] = [];
  const seen = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? '').trim();
    const el = node.parentElement;
    if (!text || !el) continue;
    if (el.closest('script, style, option, .sr-only')) continue;
    // An inactive control is exempt (WCAG 1.4.3), and so is what is not drawn at all.
    if (el.closest(':disabled, [aria-disabled="true"]')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible') continue;
    const alpha = fade(el);
    if (alpha < 0.05) continue;
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = behind(el, box.left + box.width / 2, box.top + box.height / 2);
    if (!bg) continue;
    const drawn = over({ ...fg, a: fg.a * alpha }, bg);
    const [hi, lo] = [lum(drawn), lum(bg)].sort((a, b) => b - a) as [number, number];
    const ratio = (hi + 0.05) / (lo + 0.05);
    const size = parseFloat(cs.fontSize);
    const bold = Number(cs.fontWeight) >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    if (ratio >= need) continue;
    const where = `${el.parentElement?.className ?? ''} > ${el.tagName.toLowerCase()}.${el.className}`;
    const key = `${where}|${hex(drawn)}|${hex(bg)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    low.push({
      text: text.slice(0, 24),
      where: where.slice(0, 80),
      ratio: Math.round(ratio * 100) / 100,
      need,
      color: hex(drawn),
      behind: hex(bg),
    });
  }
  return low;
}

/** The words of the page that are too faint in `state`, one line each; empty when all are fine. */
export async function lowIn(page: Page, state: string): Promise<string[]> {
  const low = await page.evaluate(audit);
  return low.map(
    (l) =>
      `${state}: "${l.text}" ${l.color} on ${l.behind} = ${l.ratio} (needs ${l.need}) at ${l.where}`,
  );
}
