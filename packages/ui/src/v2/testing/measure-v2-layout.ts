/**
 * A test helper, shipped as `@k2b/ui/v2/testing`: measures the layout rules of @k2b/ui v2 on a Playwright page, as numbers
 * against the mockup instead of a count of error classes (the lesson of the flat audit, 22.11.).
 *
 * - **edge:** a horizontal hairline or a tinted band reaches both edges of its column (within 1.5 px). A column edge
 *   is a vertical hairline, an element matched by `columns`, the edge of a native scrollbar, or the edge of `root`.
 *   A row's own line can start at its text (after its symbol or face, as in a nav's list) and reach the end.
 * - **double:** no two parallel lines lie at most 1 px apart over more than 1 px of length, also across components. A
 *   line on the same pixels as another is covered by it and seen as one.
 * - **near:** no two horizontal dividers lie less than 16 px apart over the same width (at least 60 px, and 90 % of the
 *   shorter one): they read as one doubled line, such as a Bar's line at the end of a Section above the Section's own.
 *   Frames and rounded boxes are no dividers.
 * - **type:** every run of text is set in a type role: 12, 13, 14 or 18 px on a 16, 20 or 24 px line, in 400, 500 or
 *   600. Reading text (`prose`) may also use 16 px and a 22 px line.
 * - **grip:** the pill of every grip is centred on its 1 px line within ±0.25 CSS px, measured in the DOM and again
 *   in the screenshot at the page's device pixel ratio, inside the grip only. A grip shows only on demand (under the
 *   pointer, on focus, while dragged), so the measurement shows every grip while it measures and hides them again.
 *
 * A line is any way to draw one: a border side, a `box-shadow` without blur (offset or spread), a box of at most
 * 1.5 px, and the same on `::before` and `::after`, also under a `display: contents` parent whose own box has no
 * size. To measure a pseudo-element, the helper puts a stand-in element with the pseudo's computed style in its place
 * for the moment of the measurement and restores the page afterwards.
 *
 * Only what a person sees counts: a line or band is cut to the viewport and to every ancestor that clips it (a
 * scrolled column), so content scrolled out of view is measured after scrolling, not before. A rounded box (a
 * control, a mark, an overlay) floats on its own: its outline is no divider and makes no double line.
 *
 * The DOM contract of v2 marks what the rules need: `data-k2-column` (a column), `data-k2-grip` (a grip whose box is
 * its pill), `data-k2-prose` (reading text; its own lines, such as the rows of a table in it, belong to the text and
 * are no dividers), `data-k2-figure` (a drawn mark such as the track of steps; its lines are no dividers), `data-k2-canvas` (free drawing: never measured inside, only the line it draws itself) and
 * `data-k2-avatar` (initials, no type role). The options take other selectors, for the mockup's classes for example.
 *
 * - **inside:** a band, a section or a group is one thing (rule 9): a horizontal hairline inside it separates its parts and is a
 *   finding at any distance from other lines. A frame, a control's outline and a figure's track are no such line.
 * - **cut:** a control's label never leaves its box and is never clipped, unless it ends in "…" in its own box (the
 *   way back to a list with a long name); a one-line text (the lines of a row, the
 *   cells of a table with column widths) never wraps, it ends with "…"; a box that clips its text shows every line
 *   whole and cuts a line at its end only with "…"; text never runs out of a box that does not clip it, where it would
 *   run under what stands beside it and look cut mid-word.
 * - **out:** a control stays inside every bar and pane around it (`frames`); one that sticks out (the actions of a
 *   head squeezed by a long subject) is a finding. A scroller or a layer of its own (a menu, a popover, a dialog)
 *   between them ends the search.
 * - **back:** a detail on the phone that is a page with its way back (`Pane detail back`) has one way back: no close ×
 *   stands in its head beside it. Mark that × `Button closes`, and it gives way there.
 * - **heads:** panes (`.k2-pane`) that stand side by side from the same top draw their first line, under the head or
 *   under the status row of a pane without a head, at the same height (K1). A head that grew for a title of two lines
 *   is left out. A head row never carries only actions: a head bar with nothing in sight at its start and no toolbar
 *   in its row, whose end shows a control, is a finding (the action belongs at the end of the title row, "Synced
 *   09:42 … +"); so is such a bar with nothing in sight at all. A quiet FilterBar ("+ Filter", nothing set) in a row of its
 *   own above the status or title row after it is one too: while nothing is set it ends that row.
 * - **pixel:** no box is moved by a transform by a fraction of a device pixel, such as a bar or a toast centred with
 *   `translate: -50%` at a width with a fraction: its frame and its words would smear over two pixels. Layout places
 *   boxes on fractions too (equal columns, `margin: auto`), but the engines paint those on whole pixels and then add
 *   the move as it is, so only the move counts, read from the computed `transform` and `translate` (a percentage of
 *   the box its `transform-box` names). A box that shows no box, outline or picture (itself and all it holds that
 *   shows: words alone stand on fractions anyway), a turn, a scale and a box that is moving are left out. Nothing is
 *   written.
 *
 * ```ts
 * import { measureV2Layout } from "@k2b/ui/v2/testing";
 *
 * for (const deviceScaleFactor of [1, 2])
 *   test(`DPR ${deviceScaleFactor}: the layout keeps the v2 rules`, async () => {
 *     const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor });
 *     await page.setContent(html);
 *     expect((await measureV2Layout(page)).problems).toEqual([]);
 *   });
 * ```
 */
import type { Page } from "playwright";
import { foldable } from "../fold-measure";
import { fontWeights, gripTolerance, hairline, typeRoles } from "../tokens";
import { settled } from "./settled";
import { measureV2Wrappers } from "./wrappers";

export type V2LayoutOptions = {
  /** The element to measure; the whole body by default. */
  root?: string;
  /** Columns whose edges lines must reach. */
  columns?: string;
  /** Grips; each one's box is its pill. */
  grips?: string;
  /** Reading text, which may also use 16 px and a 22 px line. */
  prose?: string;
  /** Subtrees whose inside is never measured: free drawing in `Canvas`. The line such a surface draws itself counts. */
  skip?: string;
  /** One thing in one frame or band (rule 9): spacing alone separates its parts, so any line inside is a finding. */
  unbroken?: string;
  /** Controls whose label must never be cut: a text that leaves the control's box or is clipped by it. */
  controls?: string;
  /** Bars and panes a control must stay inside; a scroller or a layer of its own (a menu, a popover) between them ends the search. */
  frames?: string;
  /** Text that stays on one line and ends with "…" when it is too long; wrapping to a second line is a finding. */
  oneLine?: string;
  /** Drawn marks whose lines are no dividers, such as the track of steps; their text is still measured. */
  figure?: string;
  /** Text that has no type role, such as initials in an avatar or the type on a mark ("PDF"): a glyph, not words. */
  untyped?: string;
};

export type V2GripMeasure = {
  grip: string;
  /** Pill centre minus line centre in CSS px, from the DOM. */
  dom: number;
  /** The same from the screenshot, or null when the pill or its line could not be told from the background. */
  pixels: number | null;
  /** The width of the line in CSS px, from the screenshot. */
  lineWidth: number | null;
};

export type V2Layout = {
  /** App wrappers without a box that interrupt the real v2 spacing selectors. */
  wrappers: string[];
  edge: string[];
  double: string[];
  /** Parallel horizontal dividers less than 16 px apart over the same width: a doubled line. */
  near: string[];
  /** Lines inside one thing (a band, a section, a group), whatever their distance to other lines. */
  inside: string[];
  /** Cut control labels and one-line texts that wrap. */
  cut: string[];
  /** Controls that stick out of a bar or pane around them, such as a head's actions squeezed by a long subject. */
  out: string[];
  /**
   * Panes side by side whose first lines (under the head, or the status row) do not meet across the seam, head rows
   * that carry only actions or nothing in sight, and a quiet FilterBar in a row of its own above its status row.
   */
  heads: string[];
  /** A detail on the phone with its way back and a close × in its head too: two ways back (mark the × `closes`). */
  back: string[];
  /** Boxes a transform moves by a fraction of a device pixel, so their lines and words smear over two pixels. */
  pixel: string[];
  type: string[];
  grip: string[];
  grips: V2GripMeasure[];
  /** Pseudo-elements the helper could not measure without changing the page; each one is a problem, never a pass. */
  pseudo: string[];
  /** How many hairlines and tinted bands were measured, so a test can tell an empty page from a clean one. */
  measured: { lines: number; bands: number; texts: number };
  /** Every problem as one readable line; empty when the page keeps the rules. */
  problems: string[];
};

type Limits = {
  /** The buttons a bar folds into "…" (bar-fold.ts). */
  folds: string;
  sizes: number[];
  lineHeights: number[];
  weights: number[];
  hairline: number;
  tolerance: number;
};

type InPage = Required<V2LayoutOptions> & Limits;

type Rect = { left: number; top: number; width: number; height: number };

type DomResult = {
  edge: string[];
  double: string[];
  near: string[];
  inside: string[];
  cut: string[];
  out: string[];
  heads: string[];
  back: string[];
  pixel: string[];
  type: string[];
  grip: string[];
  grips: { grip: string; dom: number; rect: Rect; line: { x0: number; x1: number } | null }[];
  pseudo: string[];
  measured: V2Layout["measured"];
};

/** Runs in the page: closes over nothing. */
function measureInPage(options: InPage): DomResult {
  const empty: DomResult = {
    edge: [],
    double: [],
    near: [],
    inside: [],
    cut: [],
    out: [],
    heads: [],
    back: [],
    pixel: [],
    type: [],
    grip: [],
    grips: [],
    pseudo: [],
    measured: { lines: 0, bands: 0, texts: 0 },
  };
  const root = document.querySelector(options.root);
  if (!root) return { ...empty, edge: [`no element matches ${options.root}`] };
  const round = (value: number) => Math.round(value * 100) / 100;
  const clear = (color: string) => !color || color === "transparent" || /rgba\(.*,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color);
  const name = (element: Element) => {
    const marker = element.getAttribute("data-probe");
    if (marker) return `[data-probe="${marker}"]`;
    const pseudo = element.getAttribute("data-k2-stand-in");
    if (pseudo) return pseudo;
    const classes = typeof element.className === "string" ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    return `${element.tagName.toLowerCase()}${classes.map((c) => `.${c}`).join("")}`;
  };

  // 1. Stand-ins for pseudo-elements that draw: read every computed style first, then write, so reading never sees a stand-in.
  const draws = (style: CSSStyleDeclaration) =>
    !clear(style.backgroundColor) ||
    style.backgroundImage !== "none" ||
    style.boxShadow !== "none" ||
    ["top", "right", "bottom", "left"].some(
      (side) =>
        Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 &&
        !["none", "hidden"].includes(style.getPropertyValue(`border-${side}-style`)) &&
        !clear(style.getPropertyValue(`border-${side}-color`)),
    );
  const planned: { owner: Element; which: "before" | "after"; values: [string, string][]; text: string }[] = [];
  // A quoted string such as `"… "` becomes the stand-in's text; anything else (a counter, attr()) changes its size, and
  // the comparison below then reports the pseudo-element as not measurable.
  const textOf = (content: string) => {
    try {
      return /^".*"$/.test(content) ? String(JSON.parse(content)) : "";
    } catch {
      return "";
    }
  };
  for (const owner of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (owner.parentElement?.closest(options.skip)) continue;
    for (const which of ["before", "after"] as const) {
      const style = getComputedStyle(owner, `::${which}`);
      if (style.content === "none" || style.content === "normal" || style.display === "none" || !draws(style)) continue;
      const values: [string, string][] = [];
      for (let index = 0; index < style.length; index++) {
        const property = style.item(index);
        if (property !== "content") values.push([property, style.getPropertyValue(property)]);
      }
      planned.push({ owner, which, values, text: textOf(style.content) });
    }
  }
  const hide = document.createElement("style");
  hide.textContent = "[data-k2-hide-before]::before{content:none!important}[data-k2-hide-after]::after{content:none!important}";
  const standIns = new Map<(typeof planned)[number], Element>();
  const pseudo: string[] = [];
  // A stand-in is a real element: it can change what a sibling selector matches (`.row:last-child`, `:empty`, `+`,
  // `:has()`) and so the look of its neighbours. Every box and line of the page is compared before and after; a
  // stand-in that changes anything is taken out again and its pseudo-element reported as not measurable.
  const look = () => {
    const seen = new Map<Element, string>();
    for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
      if (element.localName === "k2-stand-in") continue;
      // what turns forever (the sign of a busy button) changes its box between two looks by itself, not by a stand-in
      if (element.getAnimations().some((animation) => animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY)) continue;
      const r = element.getBoundingClientRect();
      const s = getComputedStyle(element);
      seen.set(
        element,
        [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100)).join(",") +
          ["top", "right", "bottom", "left"]
            .map((side) => s.getPropertyValue(`border-${side}-width`) + s.getPropertyValue(`border-${side}-color`))
            .join() +
          s.boxShadow +
          s.backgroundColor +
          s.display,
      );
    }
    return seen;
  };
  const differences = (before: Map<Element, string>) => {
    const after = look();
    return [...before].filter(([element, value]) => after.get(element) !== value).map(([element]) => element);
  };
  const insert = (plan: (typeof planned)[number]) => {
    const { owner, which, values, text } = plan;
    const standIn = document.createElement("k2-stand-in");
    // All properties in one write: with its custom properties a computed style has over a thousand, and WebKit takes
    // longer for each one the inline style already holds, about 200 ms for one stand-in set property by property (#6799).
    (standIn as HTMLElement).style.cssText = values.map(([property, value]) => `${property}:${value}`).join(";");
    standIn.textContent = text;
    standIn.setAttribute("data-k2-stand-in", `${name(owner)}::${which}`);
    owner.setAttribute(`data-k2-hide-${which}`, "");
    if (which === "before") owner.prepend(standIn);
    else owner.append(standIn);
    standIns.set(plan, standIn);
  };
  const remove = (plan: (typeof planned)[number]) => {
    standIns.get(plan)?.remove();
    standIns.delete(plan);
    plan.owner.removeAttribute(`data-k2-hide-${plan.which}`);
  };

  try {
    if (planned.length) {
      const before = look();
      document.head.append(hide);
      for (const plan of planned) insert(plan);
      if (differences(before).length) {
        // Find the stand-ins that change the page, one at a time, and keep only the others.
        for (const plan of planned) remove(plan);
        const clean = planned.filter((plan) => {
          insert(plan);
          const changed = differences(before);
          remove(plan);
          if (changed.length)
            pseudo.push(
              `pseudo-element ${name(plan.owner)}::${plan.which} cannot be measured: in its place a real element changes ${changed
                .slice(0, 3)
                .map(name)
                .join(", ")} (a sibling selector such as :last-child depends on it)`,
            );
          return !changed.length;
        });
        for (const plan of clean) insert(plan);
        if (differences(before).length) {
          for (const plan of clean) remove(plan);
          pseudo.push("pseudo-elements cannot be measured together: their stand-ins change the page only in combination");
        }
      }
    }

    const visible = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    };
    const elements = [root, ...Array.from(root.querySelectorAll("*"))].filter(
      // A skipped surface (a Canvas) is free inside, but the line it draws itself is a divider like any other, also
      // when a pseudo-element draws it (its stand-in stands inside the surface and counts as the surface).
      (element) => {
        const host = element.localName === "k2-stand-in" ? element.parentElement : element;
        // A public Seam can sit in a custom layout. We still measure its grip below, so include its line too.
        return (!host?.parentElement?.closest(options.skip) || host.matches('[data-k2-part="Seam"] > .k2-seam')) && visible(element);
      },
    );
    // Whole device pixels: the engines put a box that layout places on a fraction of a pixel on the grid when they paint
    // it, and then move it by its transform as it is: a move of a fraction (a centring `translate: -50%` of a width that
    // is odd, or itself a fraction) smears its lines and words over two pixels, also where layout's fraction and the
    // move's add up to a whole pixel, and a whole move does not, also from a fraction of layout (Chromium at DPR 1 and
    // 2, checked against the screen's pixels; WebKit puts a move of a half pixel at DPR 1 on whole pixels). So the
    // move counts, read from the box's computed transform and translate (nothing is written), times the DPR. Only a plain
    // move counts (a turn or a scale is a drawing of its own), only a box that holds still, and only one that shows a
    // box, an outline or a picture, itself or what it holds that shows: words stand on fractions of a pixel anyway (a
    // list's marker moved by its own width). What stands in a box already found is moved with it.
    const pixel: string[] = [];
    const moved: Element[] = [];
    const scale = window.devicePixelRatio;
    const offGrid = (value: number) => Math.abs(value * scale - Math.round(value * scale)) > 0.02;
    // Only what shows counts. A part draws nothing when it is not shown (`display: none`, a hidden input, `visibility:
    // hidden` on it, `opacity: 0` on it or above it), when it has no size, or when the boxes that clip it cut it away
    // entirely. An outline is a frame too and reaches past the box by its width and offset, also one a pseudo-element
    // draws alone (a pseudo-element that draws a box has a stand-in, which is a part like any other).
    const outlined = (style: CSSStyleDeclaration) =>
      style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0 && !clear(style.outlineColor);
    // a box whose overflow clips what an absolute or fixed part holds: its containing block or one above that
    const holds = (style: CSSStyleDeclaration) =>
      style.transform !== "none" ||
      style.translate !== "none" ||
      style.filter !== "none" ||
      /paint|layout|strict|content/.test(style.contain);
    const uncut = (part: Element, style: CSSStyleDeclaration) => {
      const box = part.getBoundingClientRect();
      const grow = outlined(style) ? Math.max(0, Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset || "0")) : 0;
      let [left, top, right, bottom] = [box.left - grow, box.top - grow, box.right + grow, box.bottom + grow];
      let position = style.position;
      for (let at = part.parentElement; at && right > left && bottom > top; at = at.parentElement) {
        const clip = getComputedStyle(at);
        const contains = position === "fixed" ? holds(clip) : position === "absolute" ? clip.position !== "static" || holds(clip) : true;
        if (!contains) continue;
        position = clip.position;
        const edge = at.getBoundingClientRect();
        if (clip.overflowX !== "visible") [left, right] = [Math.max(left, edge.left), Math.min(right, edge.right)];
        if (clip.overflowY !== "visible") [top, bottom] = [Math.max(top, edge.top), Math.min(bottom, edge.bottom)];
      }
      return right > left && bottom > top;
    };
    const paints = (element: Element) =>
      [element, ...Array.from(element.querySelectorAll("*"))].some((part) => {
        if (!part.checkVisibility({ opacityProperty: true })) return false;
        const style = getComputedStyle(part);
        const own =
          style.visibility === "visible" &&
          (draws(style) || outlined(style) || /^(img|svg|canvas|video|input|textarea|select)$/.test(part.localName)) &&
          uncut(part, style);
        return (
          own ||
          (["before", "after"] as const).some((which) => {
            const pseudo = getComputedStyle(part, `::${which}`);
            return (
              pseudo.content !== "none" &&
              pseudo.content !== "normal" &&
              pseudo.display !== "none" &&
              pseudo.visibility === "visible" &&
              outlined(pseudo)
            );
          })
        );
      });
    // `translate` keeps its percentages when computed: a length and percentages of the box's own size, also in `calc()`
    const length = (value: string, size: number) =>
      [...value.matchAll(/([+-])?\s*(\d*\.?\d+(?:e[+-]?\d+)?)(px|%)/g)].reduce(
        (sum, [, sign, amount, unit]) => sum + (sign === "-" ? -1 : 1) * Number(amount) * (unit === "%" ? size / 100 : 1),
        0,
      );
    const parts = (value: string) => {
      const found: string[] = [];
      let depth = 0;
      let part = "";
      for (const char of value) {
        depth += char === "(" ? 1 : char === ")" ? -1 : 0;
        if (char === " " && depth === 0) {
          if (part) found.push(part);
          part = "";
        } else part += char;
      }
      return part ? [...found, part] : found;
    };
    // every moved box, also one hidden itself: a part with `visibility: visible` inside it shows, moved with it
    const movable = [root, ...Array.from(root.querySelectorAll("*"))].filter((element) => {
      const host = element.localName === "k2-stand-in" ? element.parentElement : element;
      return !host?.parentElement?.closest(options.skip);
    });
    for (const element of movable) {
      if (!(element instanceof HTMLElement) || moved.some((box) => box.contains(element))) continue;
      const style = getComputedStyle(element);
      if (style.transform === "none" && style.translate === "none") continue;
      if (style.rotate !== "none" || style.scale !== "none" || element.getAnimations().length) continue;
      let dx = 0;
      let dy = 0;
      if (style.transform !== "none") {
        const matrix = new DOMMatrixReadOnly(style.transform);
        if (!matrix.is2D || matrix.a !== 1 || matrix.b !== 0 || matrix.c !== 0 || matrix.d !== 1) continue;
        dx += matrix.e;
        dy += matrix.f;
      }
      if (style.translate !== "none") {
        // without a turn or a scale the box's size is its layout size; percentages count from the box `transform-box`
        // names: its content box for `content-box` and `fill-box`, its border box otherwise
        const r = element.getBoundingClientRect();
        const inner = style.transformBox === "content-box" || style.transformBox === "fill-box";
        const inside = (...sides: string[]) =>
          inner ? sides.reduce((sum, side) => sum + Number.parseFloat(style.getPropertyValue(side)), 0) : 0;
        const [x = "0px", y = "0px"] = parts(style.translate);
        dx += length(x, r.width - inside("padding-left", "padding-right", "border-left-width", "border-right-width"));
        dy += length(y, r.height - inside("padding-top", "padding-bottom", "border-top-width", "border-bottom-width"));
      }
      if (!offGrid(dx) && !offGrid(dy)) continue;
      if (!paints(element)) continue;
      moved.push(element);
      pixel.push(
        `${name(element)} is moved by a transform of ${round(dx)}, ${round(dy)} px, a fraction of a device pixel at DPR ${scale}: centre it in layout`,
      );
    }
    // A box that cuts its content with a clip path `inset(…)` (as `Inline` does, so the focus rings of its controls stand
    // whole) cuts at its border box moved in by those lengths, out where they are negative; null for no such cut.
    const insetClip = (style: CSSStyleDeclaration, r: DOMRect) => {
      const inset = /^inset\(([^)]*)\)/.exec(style.clipPath)?.[1];
      if (!inset) return null;
      const [top = 0, right = top, bottom = top, left = right] = [...inset.matchAll(/(-?[\d.]+)px/g)].map((match) => Number(match[1]));
      return { left: r.left + left, right: r.right - right, top: r.top + top, bottom: r.bottom - bottom };
    };
    // What a person sees of an element: the viewport, cut by every ancestor that clips (a scrolled column, the card).
    const dialogs = "[role=dialog], [role=alertdialog]";
    const clips = new Map<Element, { left: number; right: number; top: number; bottom: number }>();
    const clipOf = (element: Element): { left: number; right: number; top: number; bottom: number } => {
      const known = clips.get(element);
      if (known) return known;
      const parent = element.parentElement;
      let clip = { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
      // An open menu is in the browser's top layer, so nothing around it cuts it, such as the end of a head's bar.
      if (parent && !(element.matches(":popover-open") && !element.matches(dialogs))) {
        clip = { ...clipOf(parent) };
        const style = getComputedStyle(parent);
        // Each axis on its own: `overflow: clip visible` cuts sideways only, and a 2 px tab mark below the box stays whole.
        if (style.display !== "contents") {
          const r = parent.getBoundingClientRect();
          if (style.overflowX !== "visible") clip = { ...clip, left: Math.max(clip.left, r.left), right: Math.min(clip.right, r.right) };
          if (style.overflowY !== "visible") clip = { ...clip, top: Math.max(clip.top, r.top), bottom: Math.min(clip.bottom, r.bottom) };
          const cut = insetClip(style, r);
          if (cut)
            clip = {
              left: Math.max(clip.left, cut.left),
              right: Math.min(clip.right, cut.right),
              top: Math.max(clip.top, cut.top),
              bottom: Math.min(clip.bottom, cut.bottom),
            };
        }
      }
      clips.set(element, clip);
      return clip;
    };

    // 2. Every line: border sides, blur-free shadows, and boxes of at most 1.5 px, as far as it can be seen.
    // `frame`: one side of a box framed on several sides, or of a rounded one; it is no divider, so the edge rule skips it.
    // `round`: drawn by a rounded box, a control, mark or overlay; it floats on its own, so the double-line rule skips it.
    type Line = {
      element: Element;
      how: string;
      across0: number;
      across1: number;
      along0: number;
      along1: number;
      frame: boolean;
      round: boolean;
      /** Drawn by a box that also has a vertical side: a frame around something, never a line between parts. */
      boxed: boolean;
    };
    const horizontal: Line[] = [];
    const vertical: Line[] = [];
    // An open menu and the shade behind a dialog stand over the page: their lines and grounds end at their own edges, not
    // at those of the column below. A dialog keeps its measure: its frame gives its lines their edges.
    const overPage = (element: Element) => {
      const over = element.closest("[popover]");
      return !!over && !over.contains(root) && !over.matches(dialogs);
    };
    // A row scrolled behind a table's column heads or the head of its group is out of sight, and so are its lines.
    const behindHead = (element: Element, y0: number, y1: number) => {
      const row = element.closest(".k2-table-scroll tbody > tr:not([data-group]), .k2-table-phone .k2-row");
      const table = row?.closest(".k2-table-scroll, .k2-table-phone");
      return Array.from(table?.querySelectorAll("thead, tr[data-group] > td, .k2-bar[data-group]") ?? []).some((head) => {
        const box = head.getBoundingClientRect();
        return y0 >= box.top - 0.5 && y1 <= box.bottom + 0.5;
      });
    };
    const add = (
      element: Element,
      how: string,
      x0: number,
      x1: number,
      y0: number,
      y1: number,
      frame: boolean,
      round: boolean,
      boxed = frame,
    ) => {
      // Lines inside a figure (the track of steps, a progress bar) are marks, not dividers; lines inside reading text
      // (the rows of a table in Prose) belong to the text, which keeps its own measure, not to the layout.
      if (element.closest(options.figure) || element.closest(options.prose)) return;
      if (overPage(element) || behindHead(element, y0, y1)) return;
      const clip = clipOf(element);
      const [cx0, cx1, cy0, cy1] = [Math.max(x0, clip.left), Math.min(x1, clip.right), Math.max(y0, clip.top), Math.min(y1, clip.bottom)];
      if (cx1 - cx0 <= 0.25 || cy1 - cy0 <= 0.25) return;
      const line = { element, how, frame: frame || round, round, boxed: boxed || round };
      if (x1 - x0 >= y1 - y0) horizontal.push({ ...line, across0: cy0, across1: cy1, along0: cx0, along1: cx1 });
      else vertical.push({ ...line, across0: cx0, across1: cx1, along0: cy0, along1: cy1 });
    };
    const shadowPattern = /(rgba?\([^)]*\)|#[0-9a-f]{3,8})\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px\s+(-?[\d.]+)px(\s+inset)?/gi;
    for (const element of elements) {
      const style = getComputedStyle(element);
      const r = element.getBoundingClientRect();
      const sides = ["top", "right", "bottom", "left"].filter(
        (side) =>
          Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 &&
          !["none", "hidden"].includes(style.getPropertyValue(`border-${side}-style`)) &&
          !clear(style.getPropertyValue(`border-${side}-color`)),
      );
      const round = Number.parseFloat(style.borderTopLeftRadius) > 0;
      const framed = sides.length > 1;
      // `border-block` draws two lines, both between parts; a box with a side left or right frames something.
      const boxed = sides.includes("left") || sides.includes("right");
      for (const side of sides) {
        const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
        if (side === "top") add(element, "border-top", r.left, r.right, r.top, r.top + width, framed, round, boxed);
        if (side === "bottom") add(element, "border-bottom", r.left, r.right, r.bottom - width, r.bottom, framed, round, boxed);
        if (side === "left") add(element, "border-left", r.left, r.left + width, r.top, r.bottom, framed, round);
        if (side === "right") add(element, "border-right", r.right - width, r.right, r.top, r.bottom, framed, round);
      }
      if (style.boxShadow !== "none")
        for (const match of style.boxShadow.matchAll(shadowPattern)) {
          const [, color, ox, oy, blur, spread, inset] = match;
          if (clear(color!) || Number(blur) > 0) continue;
          const x = Number(ox);
          const y = Number(oy);
          const s = Number(spread);
          if (s > 0 && x === 0 && y === 0) {
            // A spread without offset draws a frame: inside the box when inset, around it otherwise.
            const [l, rt, tp, b] = inset ? [r.left, r.right, r.top, r.bottom] : [r.left - s, r.right + s, r.top - s, r.bottom + s];
            add(element, "shadow-frame", l, rt, tp, tp + s, true, round);
            add(element, "shadow-frame", l, rt, b - s, b, true, round);
            add(element, "shadow-frame", l, l + s, tp, b, true, round);
            add(element, "shadow-frame", rt - s, rt, tp, b, true, round);
            continue;
          }
          if (s !== 0) continue;
          if (y > 0) add(element, "shadow", r.left, r.right, inset ? r.top : r.bottom, (inset ? r.top : r.bottom) + y, false, round);
          if (y < 0) add(element, "shadow", r.left, r.right, (inset ? r.bottom : r.top) + y, inset ? r.bottom : r.top, false, round);
          if (x > 0) add(element, "shadow", inset ? r.left : r.right, (inset ? r.left : r.right) + x, r.top, r.bottom, false, round);
          if (x < 0) add(element, "shadow", (inset ? r.right : r.left) + x, inset ? r.right : r.left, r.top, r.bottom, false, round);
        }
      const thin = Math.min(r.width, r.height);
      if (thin <= options.hairline + 0.5 && Math.max(r.width, r.height) > 4 * thin && !clear(style.backgroundColor))
        add(element, "box", r.left, r.right, r.top, r.bottom, false, round);
    }
    const hairlines = (lines: Line[]) => lines.filter((line) => line.across1 - line.across0 <= options.hairline + 0.5);

    // 3. Column edges at a height: vertical hairlines, the columns and the root.
    const rootRect = root.getBoundingClientRect();
    const columns = Array.from(root.querySelectorAll(options.columns))
      .filter(visible)
      .map((column) => column.getBoundingClientRect());
    // A non-overlay scrollbar occupies part of the column. Use the actual track
    // on either side, never a fixed allowance that would hide a short divider.
    for (const scroll of root.querySelectorAll<HTMLElement>(".k2-scroll, .k2-fswap-version[data-scroll]")) {
      if (scroll.offsetWidth === scroll.clientWidth || !visible(scroll)) continue;
      const style = getComputedStyle(scroll);
      const left = parseFloat(style.borderLeftWidth);
      const track = scroll.offsetWidth - scroll.clientWidth - left - parseFloat(style.borderRightWidth);
      if (track <= 1) continue;
      const box = scroll.getBoundingClientRect();
      const scale = box.width / scroll.offsetWidth;
      // WebKit's clientLeft excludes a left-hand track even in RTL.
      const inset = left + (style.direction === "rtl" ? track : 0);
      columns.push(new DOMRect(box.left + inset * scale, box.top, scroll.clientWidth * scale, box.height));
    }
    const edgesAt = (y: number) => {
      const lefts = [rootRect.left];
      const rights = [rootRect.right];
      for (const line of hairlines(vertical))
        if (line.along1 - line.along0 > 40 && line.along0 - 1 <= y && line.along1 + 1 >= y) {
          lefts.push(line.across1);
          rights.push(line.across0);
        }
      for (const column of columns)
        if (column.top - 1 <= y && column.bottom + 1 >= y) {
          lefts.push(column.left);
          rights.push(column.right);
        }
      return { lefts, rights };
    };
    const gaps = (x0: number, x1: number, y: number) => {
      const { lefts, rights } = edgesAt(y);
      const left = Math.max(...lefts.filter((x) => x <= x0 + 1.5));
      const right = Math.min(...rights.filter((x) => x >= x1 - 1.5));
      return { left: x0 - left, right: right - x1, edgeLeft: left, edgeRight: right };
    };
    const edge: string[] = [];
    // Collinear pieces of one line (the cells of a row) merge first.
    const dividers = hairlines(horizontal)
      .filter((line) => !line.frame)
      .sort((a, b) => a.across0 - b.across0 || a.along0 - b.along0);
    const merged: Line[] = [];
    for (const line of dividers) {
      const same = merged.find(
        (m) => Math.abs(m.across0 - line.across0) <= 0.6 && line.along0 <= m.along1 + 1.5 && line.along1 >= m.along0 - 1.5,
      );
      if (same) {
        same.along0 = Math.min(same.along0, line.along0);
        same.along1 = Math.max(same.along1, line.along1);
      } else merged.push({ ...line });
    }
    // The one line of a calculation (`Facts total`) is as wide as its amounts and stands inside the calculation: it is the
    // sum's rule, the only line inside one thing that the layout allows.
    // Only its own line above the sum: any other line there is still reported.
    const sumRule = (line: Line) =>
      line.how === "border-top" && line.element.matches(".k2-facts[data-total] > .k2-fact-pair[data-total] > :is(dt, dd)");
    // A row may part from the next from its text on (the rows of a nav's list): its line starts at the row's text.
    const fromText = (line: Line) => {
      const text = line.element.closest('[data-k2-part="Row"]')?.querySelector(":scope > .k2-row-l1");
      return !!text && Math.abs(text.getBoundingClientRect().left - line.along0) <= 1.5;
    };
    for (const line of merged) {
      if (line.along1 - line.along0 < 60 || sumRule(line)) continue;
      const gap = gaps(line.along0, line.along1, line.across0);
      if ((gap.left > 1.5 && !fromText(line)) || gap.right > 1.5)
        edge.push(
          `line ${name(line.element)} ${line.how} at y ${round(line.across0)} stops ${round(gap.left)} px short of the left and ${round(gap.right)} px short of the right edge of its column (${round(gap.edgeLeft)}–${round(gap.edgeRight)})`,
        );
    }
    // Tinted bands: a fill of its own, not a control, not rounded, at least 160 x 36.
    const fillBelow = (element: Element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const color = getComputedStyle(parent).backgroundColor;
        if (!clear(color)) return color;
      }
      return "rgb(255, 255, 255)";
    };
    const control = (element: Element) =>
      !!element.closest(
        // a card of a Choice is a <label> around its radio button, with the ground of its picture in it
        "button, a, input, textarea, select, label.k2-tile-button, [role=button], [role=tab], [role=option], [role=menuitem], [role=separator], [contenteditable=true], [data-k2-grip]",
      );
    let bands = 0;
    for (const element of elements) {
      const style = getComputedStyle(element);
      const color = style.backgroundColor;
      if (clear(color) || color === fillBelow(element) || control(element) || Number.parseFloat(style.borderTopLeftRadius) > 0) continue;
      if (overPage(element)) continue;
      let box = element.getBoundingClientRect();
      // A table row is tinted cell by cell (a sticky cell must be opaque), so a tinted row is measured as the band of
      // all its cells, once; a single tinted cell (an error, the cell under edit) is a state of that cell, no band.
      if (element.tagName === "TD" || element.tagName === "TH") {
        const cells = Array.from(element.parentElement?.children ?? []);
        if (cells[0] !== element || !cells.every((cell) => getComputedStyle(cell).backgroundColor === color)) continue;
        const last = cells[cells.length - 1]!.getBoundingClientRect();
        box = new DOMRect(box.left, box.top, last.right - box.left, box.height);
      }
      const clip = clipOf(element);
      const r = {
        left: Math.max(box.left, clip.left),
        right: Math.min(box.right, clip.right),
        top: Math.max(box.top, clip.top),
        bottom: Math.min(box.bottom, clip.bottom),
      };
      if (r.right - r.left < 160 || r.bottom - r.top < 36) continue;
      bands += 1;
      const gap = gaps(r.left, r.right, (r.top + r.bottom) / 2);
      if (gap.left > 1.5 || gap.right > 1.5)
        edge.push(
          `band ${name(element)} at y ${round(r.top)} stops ${round(gap.left)} px short of the left and ${round(gap.right)} px short of the right edge of its column`,
        );
    }

    // 4. Double lines: parallel, at most 1 px apart, sharing more than 1 px of length, of different elements.
    // A floating layer (SelectionBar, UnsavedBar, ProgressTray) stands over the rows on purpose: its lines meet the rows'
    // lines only by chance of the scroll, so lines are compared within one layer.
    // So does the foot of a form while it stands fixed at the bottom of the phone (`Pane footFixed`).
    const layerOf = (element: Element) => {
      const layer = element.closest(".k2-selbar, .k2-scroll > .k2-unsaved, .k2-tray, .k2-touch-nav, .k2-touch-action");
      const foot = layer ? null : element.closest("[data-foot-fixed]");
      return foot && getComputedStyle(foot).position === "fixed" ? foot : layer;
    };
    const otherLayer = (a: Element, b: Element) => layerOf(a) !== layerOf(b);
    const collapsedPair = (a: Element, b: Element) => {
      const table = a.closest("table");
      return !!table && table === b.closest("table") && getComputedStyle(table).borderCollapse === "collapse";
    };
    // Two lines on the same pixels are seen as one: the one painted last covers the other (a group head pulled one
    // pixel up over the line of the row before it). Lines side by side, even touching, read as a doubled line.
    // Only the same bounds (up to rounding error) are the same pixels: 0.2 px apart, two lines raster side by side at DPR 2.
    const samePixels = (a: Line, b: Line) => Math.abs(a.across0 - b.across0) < 0.01 && Math.abs(a.across1 - b.across1) < 0.01;
    const double: string[] = [];
    for (const list of [hairlines(horizontal), hairlines(vertical)]) {
      list.sort((a, b) => a.across0 - b.across0);
      for (const [index, a] of list.entries())
        for (const b of list.slice(index + 1)) {
          if (b.across0 - a.across1 > 1) break;
          if (
            a.element === b.element ||
            a.round ||
            b.round ||
            collapsedPair(a.element, b.element) ||
            samePixels(a, b) ||
            otherLayer(a.element, b.element)
          )
            continue;
          const shared = Math.min(a.along1, b.along1) - Math.max(a.along0, b.along0);
          if (shared > 1)
            double.push(
              `double line: ${name(a.element)} ${a.how} and ${name(b.element)} ${b.how} at ${round(a.across0)} px over ${round(shared)} px`,
            );
        }
    }

    // 4a. Near lines: two parallel horizontal dividers less than 16 px apart over the same width read as one doubled
    // line (a Bar's line at the end of a Section, 8 px above the Section's own). One of the two owns the edge. A frame
    // (a Group, a field) and a rounded box stand on their own and are not dividers.
    const near: string[] = [];
    const nearDividers = hairlines(horizontal)
      .filter((line) => !line.boxed && !line.round)
      .sort((a, b) => a.across0 - b.across0);
    for (const [index, a] of nearDividers.entries())
      for (const b of nearDividers.slice(index + 1)) {
        // from line to line; lines at most 1 px apart are the double rule's
        const apart = b.across0 - a.across0;
        if (apart >= 16) break;
        if (
          b.across0 - a.across1 <= 1 ||
          a.element === b.element ||
          collapsedPair(a.element, b.element) ||
          otherLayer(a.element, b.element)
        )
          continue;
        const shared = Math.min(a.along1, b.along1) - Math.max(a.along0, b.along0);
        const shorter = Math.min(a.along1 - a.along0, b.along1 - b.along0);
        if (shared < 60 || shared < 0.9 * shorter) continue;
        near.push(
          `near lines: ${name(a.element)} ${a.how} at y ${round(a.across0)} and ${name(b.element)} ${b.how} at y ${round(b.across0)} are ${round(apart)} px apart over ${round(shared)} px; one of them owns the edge`,
        );
      }

    // 4b. Lines inside one thing: a hairline drawn inside a band or a group, not on its own edge (rule 9).
    const inside: string[] = [];
    for (const line of hairlines(horizontal)) {
      if (line.boxed || line.round || sumRule(line)) continue;
      const owner = line.element.parentElement?.closest(options.unbroken);
      if (!owner || !root.contains(owner)) continue;
      // A table in it (and its phone form), cells, a danger zone (a framed list of deeds) and a row box's boxes keep the
      // lines between their rows and fields: they are theirs, not lines between the parts of the owner.
      const table = line.element.closest(
        "table, [data-k2-part='Table'], .k2-table-phone, .k2-cells, [data-k2-part='DangerZone'], [data-k2-part='RowBox'] .k2-rowbox-box",
      );
      if (table && owner.contains(table)) continue;
      // Inside the owner's own border: a line on its edge lies on the owner's line, which the double rule reports.
      const box = owner.getBoundingClientRect();
      const ownerStyle = getComputedStyle(owner);
      const top = box.top + Number.parseFloat(ownerStyle.borderTopWidth);
      const bottom = box.bottom - Number.parseFloat(ownerStyle.borderBottomWidth);
      if (line.across0 < top + 0.5 || line.across1 > bottom - 0.5) continue;
      inside.push(
        `line inside ${name(owner)}: ${name(line.element)} ${line.how} at y ${round(line.across0)} separates parts of one thing; spacing alone separates them`,
      );
    }

    // 4c. Cut text: a control's label that leaves its box or is clipped, a one-line text that wraps.
    const cut: string[] = [];
    const labelOf = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    // The boxes of the visible text in an element, one per line box of each text node.
    // Text kept only as a name (a visually hidden label of 1 px, such as the words of a button that gave way to its
    // symbol in a narrow place) shows nothing to cut.
    const hiddenName = (element: Element | null) => {
      for (let node = element; node; node = node.parentElement) {
        // A box of `display: contents` has no size of its own and hides nothing.
        if (getComputedStyle(node).display === "contents") continue;
        const r = node.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) return true;
        if (node === root) break;
      }
      return false;
    };
    /** The boxes of the text in `element`, without text that `skip` names. */
    const textBoxes = (element: Element, skip?: (node: Node) => boolean) => {
      const boxes: DOMRect[] = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || hiddenName(node.parentElement) || skip?.(node)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const box of Array.from(range.getClientRects())) if (box.width > 0 && box.height > 0) boxes.push(box);
      }
      return boxes;
    };
    // What cuts sideways for good: the element and every ancestor with overflow hidden or clip. A scroller (auto,
    // scroll) is left out: what it hides, a person scrolls to, such as tabs in a scrolling bar.
    const hardClipX = (element: Element) => {
      let left = Number.NEGATIVE_INFINITY;
      let right = Number.POSITIVE_INFINITY;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const nodeStyle = getComputedStyle(node);
        // A box of `display: contents` has no box of its own, so its overflow cuts nothing.
        if (nodeStyle.display === "contents") {
          if (node === root) break;
          continue;
        }
        const overflow = nodeStyle.overflowX;
        // Inside a scroller everything can be scrolled into view; what lies beyond it is no cut of this control.
        if (node !== element && ["auto", "scroll"].includes(overflow)) break;
        if (["hidden", "clip"].includes(overflow)) {
          const r = node.getBoundingClientRect();
          left = Math.max(left, r.left);
          right = Math.min(right, r.right);
        }
        const cut = node === element ? null : insetClip(nodeStyle, node.getBoundingClientRect());
        if (cut) {
          left = Math.max(left, cut.left);
          right = Math.min(right, cut.right);
        }
        if (node === root) break;
      }
      return { left, right };
    };
    // A label that ends in "…" in its own box (one line that clips with `text-overflow: ellipsis`) is cut on purpose,
    // as the way back to a list with a long name: it is no finding, while any other clipped label is.
    const endsInEllipsis = (element: Element) => {
      const style = getComputedStyle(element);
      return style.textOverflow === "ellipsis" && style.overflowX !== "visible" && style.whiteSpace.startsWith("nowrap");
    };
    for (const control of Array.from(root.querySelectorAll(options.controls))) {
      if (!visible(control) || control.parentElement?.closest(options.skip)) continue;
      const box = control.getBoundingClientRect();
      let clipped = false;
      const shortened = [control, ...Array.from(control.querySelectorAll("*"))].filter(endsInEllipsis);
      const words = textBoxes(control, (node) => shortened.some((part) => part.contains(node)));
      // A label that has wrapped wholly out of the one line of a control that clips (a button that gave way to its
      // symbol, such as the quiet "+ Filter" in a head) is out of sight and still the control's name: no finding. A
      // label of which one line shows and another does not is cut.
      const clips = getComputedStyle(control).overflowY !== "visible";
      const out = (r: DOMRect) => clips && (r.top >= box.bottom - 0.5 || r.bottom <= box.top + 0.5);
      if (words.length > 0 && words.every(out)) continue;
      for (const part of [control, ...Array.from(control.querySelectorAll("*"))]) {
        if (part !== control && hiddenName(part)) continue;
        const style = getComputedStyle(part);
        if (style.overflowX !== "visible" && part.scrollWidth > part.clientWidth + 1 && !endsInEllipsis(part)) clipped = true;
      }
      const clip = hardClipX(control);
      for (const r of words)
        if (r.left < Math.max(box.left, clip.left) - 0.5 || r.right > Math.min(box.right, clip.right) + 0.5 || out(r)) clipped = true;
      // A button the end of a bar cuts before the page is alive folds into its "…" once the bar measures (`Bar`): on the
      // server's page the end cuts what it has no room for, from its start, so the parts at its end stay whole.
      const folds =
        control.closest('.k2-bar:is([data-k2-part="Bar"], [data-status-row]):not([data-k2-fitted]) > .k2-bar-end') !== null &&
        control.matches(options.folds);
      if (clipped && !folds)
        cut.push(`control ${name(control)} cuts its label "${labelOf(control)}"; it needs the room of its whole label`);
    }
    // A box of text that clips (overflow hidden or clip, not a scroller) shows every line of it whole and cuts a line at
    // its end only with "…". Only boxes of text count: text of their own or inline children. A control's label is
    // judged above, more strictly.
    for (const element of elements) {
      if (!(element instanceof HTMLElement) || !element.textContent?.trim() || element.closest(options.controls)) continue;
      // Text kept only as a name (a visually hidden label of 1 px) shows nothing to cut.
      const box = element.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const style = getComputedStyle(element);
      // A clamp to a number of lines ends its last line with "…" by itself.
      if (style.webkitLineClamp !== "none" && style.webkitLineClamp !== "") continue;
      const clipsX = style.overflowX === "hidden" || style.overflowX === "clip";
      const clipsY = style.overflowY === "hidden" || style.overflowY === "clip";
      if (!clipsX && !clipsY) continue;
      if (!Array.from(element.children).every((child) => getComputedStyle(child).display.startsWith("inline"))) continue;
      if (clipsY && element.scrollHeight > element.clientHeight + 1)
        cut.push(
          `${name(element)} "${labelOf(element)}" hides ${element.scrollHeight - element.clientHeight} px of its text above or below; every line shows whole`,
        );
      // A control that sticks out sideways is reported once, at the control; the box above it says nothing new.
      const holdsControl = Array.from(element.children).some((child) => child.matches(options.controls));
      if (clipsX && !holdsControl && element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== "ellipsis")
        cut.push(`${name(element)} "${labelOf(element)}" cuts its line without "…"`);
    }
    // 4d. Controls that stick out: a control reaches past the side of a bar or pane around it (the actions of a head
    // squeezed by a long subject run over the card's edge). A scroller between them lets a person scroll to it, and a
    // layer of its own (a menu, a popover, a dialog) stands above the page, so the search stops at either.
    const sticksOut: string[] = [];
    for (const control of Array.from(root.querySelectorAll(options.controls))) {
      if (!visible(control) || control.parentElement?.closest(options.skip)) continue;
      const box = control.getBoundingClientRect();
      for (let node = control.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (["auto", "scroll"].includes(style.overflowX) || style.position === "fixed" || node.matches("[popover], dialog")) break;
        if (node.matches(options.frames) && style.display !== "contents") {
          const frame = node.getBoundingClientRect();
          const over = Math.max(frame.left - box.left, box.right - frame.right);
          if (over > 0.5) {
            sticksOut.push(
              `control ${name(control)} "${labelOf(control)}" sticks ${round(over)} px out of ${name(node)}; the bar gives it its room`,
            );
            break;
          }
        }
        if (node === root) break;
      }
    }
    // 4e. Controls that have no room: shown (not hidden on purpose) but squeezed to no width, or cut away whole by a box
    // around them that clips; the overflow checks above see nothing of them, since nothing of them is left to stick out
    // (W3 #4671: a filter bar of 24 px whose count had 0 px). A button a bar's end folds once the page is alive is no
    // finding before that (as above).
    for (const control of Array.from(root.querySelectorAll(options.controls))) {
      if (control.parentElement?.closest(options.skip) || !control.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
        continue;
      const style = getComputedStyle(control);
      if (style.position === "absolute" || style.position === "fixed") continue;
      const folds =
        control.closest('.k2-bar:is([data-k2-part="Bar"], [data-status-row]):not([data-k2-fitted]) > .k2-bar-end') !== null &&
        control.matches(options.folds);
      if (folds) continue;
      const box = control.getBoundingClientRect();
      const clip = hardClipX(control);
      const seen = Math.min(box.right, clip.right) - Math.max(box.left, clip.left);
      if (box.width < 1 || seen < 1)
        sticksOut.push(`control ${name(control)} "${labelOf(control)}" has no room: it shows ${round(Math.max(0, seen))} px of itself`);
    }
    // 4f. Two things in sight that lie over each other: a control over another control, or over a part of a filter
    // bar's end, such as its count (W3 #4671: "Ansicht" over "41 offen", 18 px). One inside the other is no overlap; a
    // panel that opens over the page, a head's search open over its neighbours and what floats over the page (`fixed`,
    // the phone's main action, the floating bars of what is chosen or changed) lie over others on purpose. An empty spacer (no words, no control in it) shows nothing a
    // person could miss, so what lies over it hides nothing (W3 on Spaces: the gap under "Ansicht" over "Urgent").
    // Each is measured as a person sees it, cut by every box around it that clips: a tab wrapped under the line of the
    // tabs, or a kind that wrapped under a record's name, stands where nothing shows (#4671 gate: Accounts at 390). A
    // control in content that rests (`inert`) is none: no one can press it, so what stands over it on purpose hides
    // nothing a person could reach (an arranged Board's tools over the foot of a tile, #4671 gate).
    // A record's head stays over the top of its own column. Its parts still compete with one another, and a control that
    // peeks out below the head still competes there.
    const covering = new Map<Element, { head: Element; bottom: number }>();
    for (const scroll of document.querySelectorAll(".k2-pane > .k2-scroll[data-head]")) {
      const head = [
        ...scroll.querySelectorAll(':scope > [data-slot="head"] > .k2-ohead, :scope > [data-slot="head"] > .k2-ohead > .k2-ohead-tabs'),
      ].find((part) => getComputedStyle(part).position === "sticky" && part.getClientRects().length > 0);
      if (head) covering.set(scroll, { head, bottom: head.getBoundingClientRect().bottom });
    }
    const seenBox = (element: Element) => {
      const r = element.getBoundingClientRect();
      const clip = clipOf(element);
      const scroll = covering.size && element.closest(".k2-pane > .k2-scroll[data-head]");
      const head = scroll && covering.get(scroll);
      // the facts beside the name stand over the head
      const inHead = head && (head.head.contains(element) || element.closest(".k2-ohead[data-k2-beside] + .k2-ohead-more .k2-ohead-facts"));
      return {
        left: Math.max(r.left, clip.left),
        right: Math.min(r.right, clip.right),
        top: Math.max(r.top, clip.top, head && !inHead ? head.bottom : 0),
        bottom: Math.min(r.bottom, clip.bottom),
      };
    };
    const overlays =
      "[popover], dialog, [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], .k2-bar-end[data-k2-open-search]";
    const inSight = Array.from(root.querySelectorAll(`${options.controls}, .k2-fbar-tail > *`)).filter(
      (element) =>
        (element.matches(options.controls) ||
          (element.textContent ?? "").trim() !== "" ||
          element.querySelector(options.controls) !== null) &&
        !element.parentElement?.closest(options.skip) &&
        !element.closest(overlays) &&
        !element.closest("[inert]") &&
        !element.matches(".k2-fab") &&
        getComputedStyle(element).position !== "fixed" &&
        element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        element.getBoundingClientRect().width >= 1,
    );
    const seen = new Map(inSight.map((element) => [element, seenBox(element)] as const));
    // A floating bar (SelectionBar, UnsavedBar) stands over the rows on purpose; what is inside one bar still may not
    // lie over each other.
    for (const [index, one] of inSight.entries())
      for (const other of inSight.slice(index + 1)) {
        if (one.contains(other) || other.contains(one)) continue;
        if (otherLayer(one, other)) continue;
        const a = seen.get(one)!;
        const b = seen.get(other)!;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 1 && down > 1)
          sticksOut.push(
            `${name(one)} "${labelOf(one)}" and ${name(other)} "${labelOf(other)}" lie over each other by ${round(across)} px`,
          );
      }
    // The floating layers stand over the rows, never over each other: a ProgressTray stands above an active
    // SelectionBar or UnsavedBar and above the floating main action, never on one of them; the floating main action
    // stands above the UnsavedBar, so its "Speichern" stays in reach.
    const shown = (element: Element) =>
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getBoundingClientRect().width >= 1;
    const overlap = (one: Element, other: Element) => {
      const a = one.getBoundingClientRect();
      const b = other.getBoundingClientRect();
      const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (across > 1 && down > 1) sticksOut.push(`${name(one)} and ${name(other)} lie over each other by ${round(down)} px`);
    };
    const bars = Array.from(root.querySelectorAll(".k2-selbar[data-on], .k2-scroll > .k2-unsaved")).filter(shown);
    const fabs = Array.from(root.querySelectorAll(".k2-fab, .k2-touch-action, .k2-touch-nav")).filter(shown);
    for (const [index, fab] of fabs.entries()) for (const other of fabs.slice(index + 1)) overlap(fab, other);
    for (const fab of fabs) for (const bar of bars) overlap(fab, bar);
    for (const tray of Array.from(root.querySelectorAll(".k2-tray")).filter(shown))
      for (const layer of [...bars, ...fabs]) overlap(tray, layer);
    // Text that runs out of the box it stands in, where that box does not clip (by its overflow or a clip path), runs
    // under what stands beside it: a person sees it cut mid-word with no "…" (a lead under the chips at the end of its
    // row). It belongs cut with "…" in its own box. A box that is placed on its own (absolute, fixed) may stand outside
    // on purpose.
    for (const element of elements) {
      if (!(element instanceof HTMLElement) || element.closest(options.controls) || hiddenName(element)) continue;
      if (!Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) continue;
      const own = getComputedStyle(element);
      if (["absolute", "fixed"].includes(own.position)) continue;
      let parent = element.parentElement;
      while (parent && getComputedStyle(parent).display === "contents") parent = parent.parentElement;
      if (!parent || !root.contains(parent)) continue;
      const parentStyle = getComputedStyle(parent);
      if (parentStyle.overflowX !== "visible" || insetClip(parentStyle, parent.getBoundingClientRect())) continue;
      const place = parent.getBoundingClientRect();
      // Only what is in sight: a box that clips its own text (with "…") keeps it inside, whatever the text's range says,
      // and a box that scrolls its own text (code, a scrolling bar of words) shows it within its own edges; the box
      // itself must still stand in its place.
      const clip = hardClipX(element);
      if (["auto", "scroll"].includes(own.overflowX)) {
        const edges = element.getBoundingClientRect();
        clip.left = Math.max(clip.left, edges.left);
        clip.right = Math.min(clip.right, edges.right);
      }
      // A box moved on purpose may stand out by as much as it was moved, never more: its own shift sideways, a negative
      // margin, a negative (hanging) indent, or a relative place moved by `left`, `right` or `inset`.
      const shift = own.transform === "none" ? 0 : Math.abs(new DOMMatrixReadOnly(own.transform).m41);
      // a relatively placed box moved by `left`, `right` or `inset` counts as moved by that much
      const offset =
        own.position === "relative" ? Math.abs(Number.parseFloat(own.left) || 0) + Math.abs(Number.parseFloat(own.right) || 0) : 0;
      const allowance =
        shift +
        offset +
        Math.max(0, -Number.parseFloat(own.marginLeft)) +
        Math.max(0, -Number.parseFloat(own.marginRight)) +
        Math.max(0, -Number.parseFloat(own.textIndent));
      const boxes = textBoxes(element, (node) => node.parentElement !== element);
      const out = Math.max(
        0,
        ...boxes.map((box) => Math.max(Math.min(box.right, clip.right) - place.right, place.left - Math.max(box.left, clip.left))),
      );
      if (out > allowance + 1)
        cut.push(
          `${name(element)} "${labelOf(element)}" runs ${Math.round(out)} px out of ${name(parent)} and under what stands beside it; it is cut with "…" in its own box`,
        );
    }
    for (const element of Array.from(root.querySelectorAll(options.oneLine))) {
      if (!visible(element) || element.parentElement?.closest(options.skip)) continue;
      // Count line boxes, not the element's height: a control in the line makes it taller without a second line.
      const boxes = textBoxes(element).sort((a, b) => a.top - b.top);
      let lines = 0;
      let bottom = Number.NEGATIVE_INFINITY;
      for (const box of boxes) {
        if (box.top >= bottom - 1) lines += 1;
        bottom = Math.max(bottom, box.bottom);
      }
      if (lines > 1) cut.push(`${name(element)} "${labelOf(element)}" wraps to ${lines} lines; it stays on one line and ends with "…"`);
    }

    // 4e. Heads beside each other: panes that stand side by side from the same top draw their first line (under the
    // head, or under the status row of a pane without a head) at the same height, so it reads as one line across the
    // seam (K1). A head that grew for a title of two lines leaves the row on purpose (K1 holds for one line only).
    const heads: string[] = [];
    const firstLine = (pane: Element) => {
      // the head is a bar or a pane's tabs; a pane without a head starts with its status row
      // (the status's first row on the screen: set filters beside a StatusRow stand under it, though first in the page)
      const bar =
        pane.querySelector(':scope > [data-slot="head"] > *, :scope > .k2-scroll[data-head] > [data-slot="head"] > .k2-ohead') ??
        Array.from(pane.querySelectorAll(':scope > [data-slot="status"] > *'))
          .filter(visible)
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      if (!bar || !visible(bar)) return null;
      const box = bar.getBoundingClientRect();
      // a head that holds its toolbar draws its line under its own row, with the toolbar below it or in it
      if (bar.parentElement?.hasAttribute("data-block") && getComputedStyle(bar).display === "grid")
        return box.top + Number.parseFloat(getComputedStyle(bar).gridTemplateRows) + 1;
      const least = Number.parseFloat(getComputedStyle(bar).minHeight);
      return least > 0 && box.height > least + 0.5 ? null : box.bottom;
    };
    const panes = Array.from(root.querySelectorAll(".k2-pane")).filter(
      (pane) => visible(pane) && !pane.parentElement?.closest(options.skip),
    );
    const paneName = (pane: Element) => `pane "${pane.getAttribute("aria-label") ?? name(pane)}"`;
    for (const [index, pane] of panes.entries())
      for (const other of panes.slice(index + 1)) {
        const a = pane.getBoundingClientRect();
        const b = other.getBoundingClientRect();
        if (Math.abs(a.top - b.top) > 0.5 || (a.right > b.left + 0.5 && b.right > a.left + 0.5)) continue;
        const lineA = firstLine(pane);
        const lineB = firstLine(other);
        if (lineA === null || lineB === null || Math.abs(lineA - lineB) <= 0.5) continue;
        heads.push(
          `the first lines of ${paneName(pane)} (y ${round(lineA)}) and ${paneName(other)} (y ${round(lineB)}) side by side are ${round(Math.abs(lineA - lineB))} px apart; they meet across the seam`,
        );
      }
    // A head row that carries only actions (Valentin 05.12.): a bar in a head with no start, no toolbar in its row and
    // a control in sight at its end takes a row of its own for a "+" and leaves its top left empty. The action belongs
    // at the end of the title row: the head of the pane whose status row then joins it ("Synced 09:42 … +").
    // What counts is what the start holds, not that its slot exists: a start whose parts are all switched off leaves the
    // same empty top left (sol review of #5791). A start the layout hides on one width (a workspace's path under a
    // host's phone bar, which names the place there) still holds its place.
    const startHolds = (element: Element) =>
      (element.textContent ?? "").trim() !== "" || element.querySelector("svg, img, input, button, a[href], [data-k2-part]") !== null;
    for (const bar of root.querySelectorAll(':is(.k2-ws-main, .k2-pane) > [data-slot="head"] > .k2-bar')) {
      if (!visible(bar) || bar.parentElement?.closest(options.skip)) continue;
      const start = bar.querySelector(":scope > .k2-bar-start");
      if (start && startHolds(start)) continue;
      if (Array.from(bar.querySelectorAll(':scope > [data-slot="status"] > *')).some(visible)) continue;
      // a field counts as one deed by its box (a head search stands as its symbol, its input out of sight)
      const deeds = Array.from(bar.querySelectorAll(":scope > .k2-bar-end :is(button, a[href], .k2-input)")).filter(
        (deed) => visible(deed) && !deed.parentElement?.closest(".k2-input"),
      );
      const deedName = (deed: Element) =>
        deed.getAttribute("aria-label") ?? deed.querySelector("input")?.getAttribute("aria-label") ?? labelOf(deed);
      if (deeds.length)
        heads.push(
          `a head row carries only actions (${deeds.map((deed) => `"${deedName(deed)}"`).join(", ")}) and leaves its top left empty; put them at the end of the title row: the pane's head beside its status row, or a start that names the place`,
        );
      else
        heads.push(
          "an empty head row stands with nothing in sight (its one action floats away here, or its parts are all off); leave the head out where it holds nothing",
        );
    }
    // "+ Filter" alone in a row above the list's title or status row (Valentin 28.11., 05.12.): while nothing is set, a
    // FilterBar ends that row; the statements take a row of their own only once a filter is set.
    for (const bar of root.querySelectorAll('[data-slot="status"] > .k2-fbar[data-quiet]')) {
      if (!visible(bar) || bar.parentElement?.closest(options.skip)) continue;
      let next = bar.nextElementSibling;
      while (next && !visible(next)) next = next.nextElementSibling;
      if (!next?.matches(".k2-bar")) continue;
      if (next.getBoundingClientRect().top < bar.getBoundingClientRect().bottom - 0.5) continue;
      heads.push(
        `a quiet FilterBar ("+ Filter", nothing set) stands in a row of its own above "${labelOf(next.querySelector(".k2-status-lead, .k2-bar-start") ?? next)}"; while nothing is set it ends that row`,
      );
    }

    // 4b. One way back: on the phone a detail with its way back (shown in place or in the shell's bar) is a page, and
    // a close × in its head beside that way back is a second one; `Button closes` lets it give way there.
    const back: string[] = [];
    const phone = matchMedia("not all and (min-width: 1024px)").matches;
    if (phone)
      for (const pane of panes) {
        if (!pane.matches('[data-detail]:not([data-phone="sheet"])') || !pane.querySelector(":scope > .k2-pane-back")) continue;
        // the head, and the status row that carries the name and the × under a head of tabs; a × of a layer opened in
        // them (a dialog, a popover, a menu) closes that layer and is no way back
        const bars = ':is([data-slot="head"], [data-slot="status"])';
        const closes = Array.from(pane.querySelectorAll(`:scope > ${bars} .k2-btn, :scope > .k2-scroll > ${bars} .k2-btn`)).filter(
          (button) =>
            visible(button) &&
            button.querySelector(':scope > .k2-icon[data-name="x"]:first-child') &&
            !pane.contains(button.parentElement?.closest('dialog, [popover], [role="dialog"], [role="menu"], [role="listbox"]') ?? null),
        );
        for (const button of closes)
          back.push(
            `${paneName(pane)} shows its way back and a close × "${button.getAttribute("aria-label") ?? labelOf(button)}" in its head: two ways back on the phone; mark the × \`Button closes\``,
          );
      }

    // 5. Type roles: every run of text that a person sees.
    const type = new Map<string, number>();
    let texts = 0;
    // A text in an element without a box of its own (`display: contents`, such as a held value) is laid out in the
    // nearest box around it: that box tells whether it is there, its own element whether it is hidden.
    const textShown = (parent: Element) => {
      let box: Element | null = parent;
      while (box && getComputedStyle(box).display === "contents") box = box.parentElement;
      return box !== null && visible(box) && getComputedStyle(parent).visibility === "visible";
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.trim() || parent.closest(options.skip) || parent.closest(options.untyped) || !textShown(parent))
        continue;
      if (parent.closest("script, style, template")) continue;
      texts += 1;
      const style = getComputedStyle(parent);
      const size = Number.parseFloat(style.fontSize);
      const lineHeight = Number.parseFloat(style.lineHeight);
      const weight = Number(style.fontWeight);
      // Settings give the resource, its subtitle, the page and its groups distinct type.
      // Match only the four owning elements, including their line heights.
      // The number of a `Pending` tile is a step heavier than its label, as the approved tile draws it.
      if (
        (weight === 650 && size === (parent.closest(".k2-ws[data-k2-touch]") ? 16 : 13) && parent.matches(".k2-pending-label > b")) ||
        (weight === 600 && size === 19 && lineHeight === 25 && parent.matches(".k2-settings-panel > .k2-settings-title")) ||
        (weight === 500 &&
          size === 12 &&
          lineHeight === 17 &&
          parent.matches(".k2-settings-panel .k2-sh > :is(h4, .k2-sh-count), .k2-settings-panel[data-inline] .k2-sh > h3")) ||
        (((weight === 600 && size === 16 && lineHeight === 23 && parent.matches(".k2-dialog-title")) ||
          (weight === 400 && size === 13 && lineHeight === 19 && parent.matches(".k2-dialog-meta"))) &&
          parent.closest('.k2-dialog:has(> .k2-dialog-body > .k2-settings-body) > [data-slot="head"]'))
      )
        continue;
      const prose = !!parent.closest(options.prose);
      // The phone's field values use 16 px to avoid focus zoom. This exception belongs only to those values (also the
      // values a row box's cells show beside its fields), never to labels, field actions or ordinary body text, nor to a
      // wide touch screen.
      const phoneValue =
        phone &&
        !!parent.closest(
          ".k2-input > textarea, .k2-input[data-select] .k2-input-value, .k2-input[data-tags] > .k2-chip, .k2-code-box, .k2-time-sep, .k2-rowbox-c[data-text]",
        );
      // A CodeField's lines (numbers, the app's drawing, the text field under it) stand on their own grid of 21 px in
      // the row's 13 px, the phone's 16 px as a field value's. Its label, hint and popup keep the roles.
      const code = !!parent.closest(".k2-codefield-grid");
      const touch = size === 16 && !!parent.closest(".k2-ws[data-k2-touch]");
      const sizeOk = options.sizes.includes(size) || ((touch || prose || phoneValue || (phone && code)) && size === 16);
      const lineOk = options.lineHeights.includes(lineHeight) || ((touch || prose) && lineHeight === 22) || (code && lineHeight === 21);
      if (sizeOk && lineOk && options.weights.includes(weight)) continue;
      const key = `${style.fontSize}/${style.lineHeight} ${weight} in ${name(parent)}`;
      type.set(key, (type.get(key) ?? 0) + 1);
    }

    // 6. Grips: the pill centre against the centre of the vertical hairline that runs through it, above the pill.
    const grip: string[] = [];
    const grips: DomResult["grips"] = [];
    const standInsOf = (element: Element) => Array.from(element.querySelectorAll("k2-stand-in"));
    for (const element of Array.from(root.querySelectorAll(options.grips)).filter(visible)) {
      const r = element.getBoundingClientRect();
      const centre = r.left + r.width / 2;
      const own = new Set([element, ...standInsOf(element)]);
      const y = r.top - 4;
      const candidates = hairlines(vertical)
        .filter(
          (line) =>
            !own.has(line.element) &&
            line.along0 <= y &&
            line.along1 >= y &&
            Math.abs((line.across0 + line.across1) / 2 - centre) <= r.width,
        )
        .sort((a, b) => Math.abs((a.across0 + a.across1) / 2 - centre) - Math.abs((b.across0 + b.across1) / 2 - centre));
      const line = candidates[0];
      const label = name(element);
      if (!line) {
        grip.push(`grip ${label} has no vertical line through it`);
        grips.push({ grip: label, dom: Number.NaN, rect: { left: r.left, top: r.top, width: r.width, height: r.height }, line: null });
        continue;
      }
      const offset = centre - (line.across0 + line.across1) / 2;
      if (Math.abs(offset) > options.tolerance) grip.push(`grip ${label}: pill centre ${round(offset)} px off its line (DOM)`);
      if (Math.abs(line.across1 - line.across0 - options.hairline) > 0.01)
        grip.push(`grip ${label}: its line is ${round(line.across1 - line.across0)} px, not ${options.hairline} px`);
      grips.push({
        grip: label,
        dom: round(offset),
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        line: { x0: line.across0, x1: line.across1 },
      });
    }

    return {
      edge,
      double,
      near,
      inside,
      cut,
      out: sticksOut,
      heads,
      back,
      pixel,
      type: [...type].map(([key, count]) => `text outside the type roles: ${key}${count > 1 ? ` (${count}×)` : ""}`),
      grip,
      grips,
      pseudo,
      measured: { lines: horizontal.length + vertical.length, bands, texts },
    };
  } finally {
    for (const plan of planned) remove(plan);
    hide.remove();
  }
}

/** Runs in the page: finds the pill and the line in a screenshot of one grip. */
async function gripPixelsInPage(input: { png: string; scale: number; left: number; top: number; width: number; height: number }) {
  const image = new Image();
  image.src = `data:image/png;base64,${input.png}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0);
  const row = (y: number) => {
    const data = context.getImageData(0, Math.min(canvas.height - 1, Math.max(0, Math.round(y))), canvas.width, 1).data;
    return Array.from({ length: canvas.width }, (_, x) => [data[x * 4]!, data[x * 4 + 1]!, data[x * 4 + 2]!]);
  };
  const differs = (a: number[], b: number[]) => Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!) + Math.abs(a[2]! - b[2]!) > 12;
  type Run = { first: number; last: number };
  // The pixels between `from` and `to` that differ from the background on both sides (the columns left and right of a
  // line may have different fills), in device pixels: as one run from the first to the last, and as runs of one colour.
  const scan = (pixels: number[][], from: number, to: number, within = { from, to }) => {
    const before = pixels[from]!;
    const after = pixels[to]!;
    let span: Run | null = null;
    const runs: Run[] = [];
    for (let x = within.from; x <= within.to; x++) {
      const pixel = pixels[x]!;
      if (!differs(pixel, before) || !differs(pixel, after)) continue;
      span = span ? { first: span.first, last: x } : { first: x, last: x };
      const open = runs.at(-1);
      if (open && open.last === x - 1 && !differs(pixels[x - 1]!, pixel)) open.last = x;
      else runs.push({ first: x, last: x });
    }
    return { span, runs };
  };
  const s = input.scale;
  const centre = (r: Run) => (r.first + r.last + 1) / 2;
  // The line is looked for 3 px around the grip; what stands beside it there (the cut content of a table wider than its
  // column) is not the line: the line is the run of one colour nearest the grip's middle.
  const from = Math.round((input.left - 3) * s);
  const to = Math.round((input.left + input.width + 3) * s) - 1;
  const middle = (input.left + input.width / 2) * s;
  const lineAt = (y: number) =>
    scan(row(y * s + s / 2), from, to).runs.sort((a, b) => Math.abs(centre(a) - middle) - Math.abs(centre(b) - middle))[0] ?? null;
  // The line 3 px above the pill, and the pill 3 px below its top edge, above its first dots. A horizontal line or a
  // band edge can cross the column right there, so the line is also looked for further up and below the pill.
  const line = [input.top - 3, input.top - 5, input.top + input.height + 3, input.top + input.height + 5]
    .map(lineAt)
    .find((found) => found !== null);
  // The pill only inside the grip, its edge pixels included: content cut at the line beside it is not the pill.
  const pill = scan(row((input.top + 3) * s + s / 2), from, to, {
    from: Math.floor(input.left * s),
    to: Math.ceil((input.left + input.width) * s) - 1,
  }).span;
  if (!line || !pill) return null;
  return { offset: (centre(pill) - centre(line)) / s, lineWidth: (line.last - line.first + 1) / s };
}

/** Measures the v2 layout rules on the page as it stands. Restores the page before it returns. */
export async function measureV2Layout(page: Page, options: V2LayoutOptions = {}): Promise<V2Layout> {
  // Fonts, observers and animations first: a measurement of a page that still moves measures a moment, not the page.
  await settled(page);
  const roles = Object.values(typeRoles);
  const limits: InPage = {
    root: options.root ?? "body",
    columns: options.columns ?? "[data-k2-column]",
    grips: options.grips ?? "[data-k2-grip]",
    prose: options.prose ?? "[data-k2-prose]",
    skip: options.skip ?? "[data-k2-canvas]",
    figure: options.figure ?? "[data-k2-figure]",
    untyped: options.untyped ?? "[data-k2-avatar], [data-k2-glyph]",
    unbroken: options.unbroken ?? "[data-k2-part='Band'], [data-k2-part='Section'], [data-k2-part='Group']",
    controls: options.controls ?? ".k2-btn, .k2-chip, .k2-tab",
    frames: options.frames ?? ".k2-bar, .k2-pane",
    // A row of three lines cuts each line; in a row of one or two lines the title may wrap (it is what the row is about).
    oneLine:
      options.oneLine ??
      ".k2-row[data-lines='3'] > :is(.k2-row-l1, .k2-row-l2, .k2-row-l3), .k2-row-meta, .k2-table[data-sized] .k2-cell-line:not([data-wrap])",
    folds: foldable,
    sizes: roles.map((role) => role.size),
    lineHeights: [...new Set(roles.map((role) => role.lineHeight))],
    weights: [...fontWeights],
    hairline: hairline.width,
    tolerance: gripTolerance,
  };
  // Grips show only on demand; every grip shows for the measurement, as under the pointer.
  await page.evaluate((selector) => {
    const style = document.createElement("style");
    style.id = "k2-measure-grips";
    style.textContent = `${selector} { opacity: 1 !important; }`;
    document.head.append(style);
  }, limits.grips);
  try {
    const wrappers = await measureV2Wrappers(page, limits.root, limits.skip);
    const dom = await page.evaluate(measureInPage, limits);
    const scale = await page.evaluate(() => window.devicePixelRatio);
    const margin = 6;
    const grips: V2GripMeasure[] = [];
    const grip = [...dom.grip];
    for (const measure of dom.grips) {
      if (!measure.line) continue;
      const { left, top, width, height } = measure.rect;
      // A clip on whole CSS pixels, so the engine never resamples the picture.
      const x = Math.floor(left - margin);
      const y = Math.floor(top - margin);
      const png = await page.screenshot({
        clip: { x, y, width: Math.ceil(width + 2 * margin) + 1, height: Math.ceil(height + 2 * margin) + 1 },
        scale: "device",
        animations: "disabled",
        caret: "hide",
      });
      const pixels = await page.evaluate(gripPixelsInPage, {
        png: png.toString("base64"),
        scale,
        left: left - x,
        top: top - y,
        width,
        height,
      });
      grips.push({ grip: measure.grip, dom: measure.dom, pixels: pixels?.offset ?? null, lineWidth: pixels?.lineWidth ?? null });
      if (!pixels) grip.push(`grip ${measure.grip}: pill or line not found in the screenshot at DPR ${scale}`);
      else {
        if (Math.abs(pixels.offset) > gripTolerance)
          grip.push(`grip ${measure.grip}: pill centre ${pixels.offset} px off its line in the screenshot at DPR ${scale}`);
        if (Math.abs(pixels.lineWidth - hairline.width) > 0.01)
          grip.push(`grip ${measure.grip}: its line is ${pixels.lineWidth} px wide in the screenshot at DPR ${scale}`);
      }
    }
    // The DOM measurement and the screenshots are separate round trips; a grip that moved in between was not measured.
    if (dom.grips.length) {
      const now = await page.evaluate(
        ({ root, grips: selector }) =>
          Array.from(document.querySelector(root)?.querySelectorAll(selector) ?? [])
            .filter((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
            .map((element) => element.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => [r.left, r.top, r.width, r.height]),
        { root: limits.root, grips: limits.grips },
      );
      const then = dom.grips.map(({ rect }) => [rect.left, rect.top, rect.width, rect.height]);
      if (JSON.stringify(now) !== JSON.stringify(then))
        grip.push("the grips moved between the DOM measurement and the screenshots; measure a page that holds still");
    }
    const problems = [
      ...wrappers,
      ...dom.pseudo,
      ...dom.edge,
      ...dom.double,
      ...dom.near,
      ...dom.inside,
      ...dom.cut,
      ...dom.out,
      ...dom.heads,
      ...dom.back,
      ...dom.pixel,
      ...dom.type,
      ...grip,
    ];
    return {
      wrappers,
      edge: dom.edge,
      double: dom.double,
      near: dom.near,
      inside: dom.inside,
      cut: dom.cut,
      out: dom.out,
      heads: dom.heads,
      back: dom.back,
      pixel: dom.pixel,
      type: dom.type,
      grip,
      grips,
      pseudo: dom.pseudo,
      measured: dom.measured,
      problems,
    };
  } finally {
    // a page that closed or failed must not hide the error that ended the measurement
    await page.evaluate(() => document.getElementById("k2-measure-grips")?.remove()).catch(() => {});
  }
}
