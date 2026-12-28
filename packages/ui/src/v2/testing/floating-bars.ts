import type { Page } from "playwright";

/** Where a floating bar's parts are, for a bar of an app's own controls (`k2-floatbar`); @k2b/ui's bars by default. */
export type FloatingBarParts = {
  /** The bars to read. */
  bars?: string;
  /** The controls in a bar: the one furthest right sets its corner. */
  controls?: string;
  /** Words in a bar, the words of its keys included, that must reach 4.5:1 on its surface. */
  words?: string;
  /** Symbols in a bar (not text) that must reach 3:1 on its surface. */
  marks?: string;
  /** The main action, whose words are blue, on its own ground where it has one. */
  filled?: string;
};

/** One floating bar as painted: its look, its corner and the contrast of what stands on it. */
export type FloatingBarReading = {
  bar: string;
  /** Surface, ink and shadow: the same for every floating bar on a page. */
  look: [string, string, string];
  /** The bar's radius, and the radius of the control in its right corner, as drawn: never more than half the height. */
  radius: number;
  cornerRadius: number;
  /** The room between that control and the bar's right, top and bottom edge (inside its border). */
  right: number;
  top: number;
  bottom: number;
  /**
   * The room between the control furthest left and the bar's left edge (inside its border), or null where the bar
   * leads with words of its own (a count, a statement), whose edge is a text edge, not a control's.
   */
  left: number | null;
  /** The lowest contrast of its words and of its symbols, and of the main action's words (null without one). */
  words: number;
  marks: number;
  filled: number | null;
};

const defaults: Required<FloatingBarParts> = {
  bars: ".k2-selbar, .k2-scroll > .k2-unsaved, .k2-actionbar, .k2-floatbar",
  controls: ".k2-btn",
  words: ".k2-btn:not([data-variant='primary']) .k2-btn-label, .k2-selbar-count, .k2-unsaved-text, kbd",
  marks: ".k2-btn:not([data-variant='primary']) > .k2-icon",
  filled: ".k2-btn[data-variant='primary']",
};

/**
 * Reads every floating bar on the page from its computed styles and painted colours, never from numbers of its own, so
 * a style contract cannot break quietly when a height or a room changes. One look: compare `look` across the bars.
 * Even room: `top`, `bottom` and `right` are equal, and so is `left` where the bar leads with a control (not null).
 * Concentric: `radius` is `cornerRadius` plus that room. Readable: `words` at least 4.5
 * (the words of keys too, as they are text), `marks` (symbols) at least 3, `filled` at least 4.5.
 */
export const readFloatingBars = (page: Page, parts: FloatingBarParts = {}): Promise<FloatingBarReading[]> =>
  page.evaluate(
    (selectors) => {
      // a colour as the browser paints it: one pixel on a canvas
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string, under = "#ffffff") => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = under;
        context.fillRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const luminance = ([r, g, b]: number[]) => {
        const [x, y, z] = [r!, g!, b!].map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
      };
      const contrast = (one: number[], two: number[]) => {
        const [a, b] = [luminance(one), luminance(two)].sort((x, y) => y - x);
        return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
      };
      // in sight: drawn and not hidden, so a copy a bar keeps out of sight to measure its room (a toolbar's overflow) is
      // never read as one of its controls
      const seen = (part: Element) => part.getClientRects().length > 0 && getComputedStyle(part).visibility === "visible";
      return [...document.querySelectorAll<HTMLElement>(selectors.bars)].filter(seen).map((bar) => {
        const style = getComputedStyle(bar);
        const ground = rgb(style.backgroundColor);
        const box = bar.getBoundingClientRect();
        // the control in the bar's right corner: the one in sight that reaches furthest right
        const controls = [...bar.querySelectorAll<HTMLElement>(selectors.controls)].filter(seen);
        const corner = controls.reduce((far, control) =>
          control.getBoundingClientRect().right > far.getBoundingClientRect().right ? control : far,
        );
        const place = corner.getBoundingClientRect();
        // the control furthest left, and whether words of the bar itself (outside every control) stand before it
        const lead = controls.reduce((near, control) =>
          control.getBoundingClientRect().left < near.getBoundingClientRect().left ? control : near,
        );
        const start = lead.getBoundingClientRect().left;
        const walker = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);
        let ownWords = Number.POSITIVE_INFINITY;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim() || node.parentElement?.closest(selectors.controls)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) if (rect.width > 0) ownWords = Math.min(ownWords, rect.left);
        }
        const on = (selector: string) =>
          [...bar.querySelectorAll<HTMLElement>(selector)]
            .filter((part) => seen(part) && !part.closest(selectors.filled))
            .map((part) => contrast(rgb(getComputedStyle(part).color, style.backgroundColor), ground));
        const primary = bar.querySelector<HTMLElement>(selectors.filled);
        // over the bar: a ground of its own may be clear
        const under = primary && rgb(getComputedStyle(primary).backgroundColor, style.backgroundColor);
        const filled = under ? contrast(rgb(getComputedStyle(primary!).color, `rgb(${under.join(" ")})`), under) : null;
        return {
          bar: bar.className,
          look: [style.backgroundColor, style.color, style.boxShadow] as [string, string, string],
          radius: Math.min(Number.parseFloat(style.borderTopRightRadius), box.height / 2),
          cornerRadius: Math.min(Number.parseFloat(getComputedStyle(corner).borderTopRightRadius), place.height / 2),
          right: box.right - place.right - bar.clientLeft,
          top: place.top - box.top - bar.clientTop,
          bottom: box.bottom - place.bottom - bar.clientTop,
          left: ownWords < start ? null : start - box.left - bar.clientLeft,
          words: Math.min(...on(selectors.words)),
          marks: Math.min(...on(selectors.marks)),
          filled,
        };
      });
    },
    { ...defaults, ...parts },
  );
