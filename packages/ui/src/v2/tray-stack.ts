/**
 * The place of a `ProgressTray` on the phone: on the floating stack of its workspace (v2.css, `--k2-stack-bar`) and
 * above an open on-screen keyboard, with room for the toasts above it. The tray Solid renders places itself when it
 * mounts; a tray in the server's markup of a Workspace outside an island is placed by `attachWorkspaces`. A toast
 * region measures itself when it mounts.
 */

/**
 * The trays a workspace holds and their heights. The workspace owns the room they take (`--k2-stack-tray`, the
 * highest of them and the 8 px above it), so a tray that leaves or hides takes back only its own. Kept on the
 * workspace's element: every island bundles its own copy of `@k2b/ui`, so a list in this module would not see a tray
 * another island renders.
 */
const trays = Symbol.for("k2b.ui.v2.trayStack");
const toasts = Symbol.for("k2b.ui.v2.toastStack");
const placed = Symbol.for("k2b.ui.v2.trayPlaced");

/** The heights of the layers of one kind an element owns, kept on the element under `key`. */
export const stackOf = (owner: HTMLElement, key: symbol): Map<Element, number> => {
  const found: unknown = Reflect.get(owner, key);
  if (found instanceof Map) return found;
  const made = new Map<Element, number>();
  Reflect.set(owner, key, made);
  return made;
};

/** Writes the highest of them, and `gap` above it, as `property` on their owner; none while all are 0. */
export const writeStack = (owner: HTMLElement, stack: Map<Element, number>, property: string, gap: number) => {
  const height = Math.max(0, ...stack.values());
  if (height > 0) owner.style.setProperty(property, `${Math.ceil(height) + gap}px`);
  else owner.style.removeProperty(property);
};

/** Measures `layer` into its owner's stack of `key` until the returned function takes it back. */
export const measureLayer = (
  layer: HTMLElement,
  owner: HTMLElement,
  key: symbol,
  property: string,
  gap: number,
  /**
   * For a bar: its padding counts too (it grows its own when it fails), and what it takes is written in the next frame,
   * because that may resize a layer higher up the page, such as the tray, which is measured itself.
   */
  bar = false,
): (() => void) => {
  const stack = stackOf(owner, key);
  let frame = 0;
  const take = () => {
    stack.set(layer, layer.getBoundingClientRect().height);
    writeStack(owner, stack, property, gap);
  };
  const observer = new ResizeObserver(() => {
    if (!bar) return take();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(take);
  });
  observer.observe(layer, bar ? { box: "border-box" } : undefined);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    stack.delete(layer);
    writeStack(owner, stack, property, gap);
  };
};

/**
 * Measures a toast region (`useToast`): its toasts' height, the highest of the page's regions, stands on the page's
 * root as `--k2-stack-toasts`. The phone's tray leaves that room above it, and the toasts never stand higher than the
 * window lets them (v2.css). Returns what takes the region back.
 */
export const measureToasts = (region: HTMLElement): (() => void) => {
  const root = region.ownerDocument.documentElement;
  if (typeof ResizeObserver === "undefined") return () => {};
  return measureLayer(region, root, toasts, "--k2-stack-toasts", 0);
};

/** The row under a column (`Pane below`), which reaches to the lower edge of a phone's window. */
const below = '.k2-pane > [data-slot="below"]';
/** What stands at the bottom of a column: a pane's foot, a SelectionBar with entries chosen, an UnsavedBar, that row. */
const columnBars = `.k2-pane > .k2-scroll > [data-slot="foot"], .k2-selbar[data-on], .k2-scroll > .k2-unsaved, ${below}`;

/**
 * On a wide screen, while a toast region shows toasts: how far they must rise so that no bar at the bottom of a column
 * stands under them, as `--k2-stack-column` on the workspace (v2.css). They start 16 px above the window's bottom; a
 * bar that shares their width and reaches into their place lifts them to 8 px above its top, and from there the next
 * one that reaches the lifted toasts, until none does; where the lifted toasts would not stand whole in the window,
 * they stay at rest. Read from the boxes as they are drawn (transforms included), so a narrow column's bar, a column
 * beside the toasts, a short form's foot, a shell around the workspace and a page that scrolls count without numbers
 * of their own. It measures once per frame after a change of size, of the page's tree, of a bar's own class or style,
 * a scroll, a transition or the window, and watches the bars only while toasts show. On the phone, include the
 * open menu sheet and the row under a column in the phone's stack. Sheets can belong to a different island or sit outside the workspace.
 * Returns what stops it.
 */
export const liftAboveBars = (region: HTMLElement): (() => void) => {
  const workspace = region.closest<HTMLElement>(".k2-ws");
  const view = region.ownerDocument.defaultView;
  if (!view || typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return () => {};
  const wide = view.matchMedia("(min-width: 1024px)");
  let frame = 0;
  // the bars that are watched, their size and their look (a class or a style of their own that shows, hides or moves
  // them without a change of size): those of the last measure while toasts showed
  let watched = new Set<HTMLElement>();
  const watch = (bars: HTMLElement[]) => {
    const next = new Set(bars);
    if (next.size === watched.size && bars.every((bar) => watched.has(bar))) return;
    for (const bar of watched) if (!next.has(bar)) sizes.unobserve(bar);
    for (const bar of next) if (!watched.has(bar)) sizes.observe(bar);
    looks.disconnect();
    for (const bar of next) looks.observe(bar, { attributes: true, attributeFilter: ["class", "style"] });
    watched = next;
  };
  const measure = () => {
    frame = 0;
    const toasts = region.getBoundingClientRect();
    const scope = wide.matches ? workspace : region.ownerDocument.body;
    listen(toasts.height > 0 ? scope : null);
    const selector = wide.matches ? columnBars : `.k2-menu[data-presentation="sheet"]:not([data-nested]), ${below}`;
    const bars = listening ? [...listening.querySelectorAll<HTMLElement>(selector)] : [];
    watch(bars);
    // the bars that can stand under the toasts: drawn, seen, in sight, and sharing their width
    const under = bars
      .filter((bar) => bar.checkVisibility?.({ visibilityProperty: true }) !== false)
      .map((bar) => bar.getBoundingClientRect())
      .filter((box) => box.height > 0 && box.top < view.innerHeight && box.right > toasts.left && box.left < toasts.right);
    if (!wide.matches || !workspace) {
      workspace?.style.removeProperty("--k2-stack-column");
      const height = Math.max(0, ...under.map((box) => view.innerHeight - box.top));
      if (height) region.style.setProperty("--k2-stack-menu", `${Math.ceil(height) + 8}px`);
      else region.style.removeProperty("--k2-stack-menu");
      return;
    }
    region.style.removeProperty("--k2-stack-menu");
    // the toasts' bottom: 16 px above the window's, then 8 px above each bar that reaches into them with 8 px between
    const rest = view.innerHeight - 16;
    let bottom = rest;
    for (let moved = true; moved; ) {
      moved = false;
      for (const box of under)
        if (box.top - 8 < bottom && box.bottom > bottom - toasts.height - 8) {
          bottom = box.top - 8;
          moved = true;
        }
    }
    // toasts never leave the window: where the lifted toasts would not stand whole in it, 16 px from its top, they stay
    // at rest and stand over the bar
    if (bottom < rest && bottom - toasts.height >= 16) workspace.style.setProperty("--k2-stack-column", `${Math.ceil(rest - bottom)}px`);
    else workspace.style.removeProperty("--k2-stack-column");
  };
  const soon = () => {
    if (!frame) frame = view.requestAnimationFrame(measure);
  };
  // a watched bar's own class or style; the lift is written on the workspace, so it starts no measure of its own
  const looks = new MutationObserver(soon);
  // the page's tree: a bar that comes, goes or shows its entries
  const tree = new MutationObserver(soon);
  let listening: HTMLElement | null = null;
  const listen = (scope: HTMLElement | null) => {
    if (scope === listening) return;
    listening?.removeEventListener("transitionend", soon, true);
    listening?.removeEventListener("animationend", soon, true);
    tree.disconnect();
    listening = scope;
    if (scope) {
      view.addEventListener("scroll", soon, { capture: true, passive: true });
      view.addEventListener("resize", soon);
      scope.addEventListener("transitionend", soon, true);
      scope.addEventListener("animationend", soon, true);
      tree.observe(scope, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-on", "hidden", "data-presentation"],
      });
      return;
    }
    view.removeEventListener("scroll", soon, { capture: true });
    view.removeEventListener("resize", soon);
  };
  // the region's size says whether toasts show; the workspace's and each watched bar's size move the bars
  const sizes = new ResizeObserver(soon);
  sizes.observe(region);
  if (workspace) sizes.observe(workspace);
  wide.addEventListener("change", soon);
  return () => {
    sizes.disconnect();
    looks.disconnect();
    listen(null);
    wide.removeEventListener("change", soon);
    if (frame) view.cancelAnimationFrame(frame);
    workspace?.style.removeProperty("--k2-stack-column");
    region.style.removeProperty("--k2-stack-menu");
  };
};

/** Places one tray; returns what takes it back. A tray placed already stays as it is. */
export const placeTray = (tray: HTMLElement): (() => void) => {
  if (Reflect.get(tray, placed)) return () => {};
  Reflect.set(tray, placed, true);
  const stops: (() => void)[] = [() => Reflect.deleteProperty(tray, placed)];
  // what stands on it, a toast, stands above its height: the workspace's room of its trays
  const workspace = tray.closest<HTMLElement>(".k2-ws");
  if (workspace && typeof ResizeObserver !== "undefined") stops.push(measureLayer(tray, workspace, trays, "--k2-stack-tray", 8));
  // An on-screen keyboard shrinks only the visible part of the window: the tray stands above it (`--keyboard-inset`,
  // the height it covers, as the behaviour layer writes it on a popup), so the work stays in sight while a field is
  // typed in.
  const view = tray.ownerDocument.defaultView;
  const visible = view?.visualViewport;
  if (view && visible) {
    const place = () => {
      const covered = Math.max(0, Math.round(view.innerHeight - (visible.offsetTop + visible.height)));
      if (covered > 0) tray.style.setProperty("--keyboard-inset", `${covered}px`);
      else tray.style.removeProperty("--keyboard-inset");
      // iOS may pan the page down to show a field: what of the tray's pane then stands above the part on screen is
      // room the tray may not take (`--k2-tray-panned`)
      const pane = tray.offsetParent;
      const panned = pane ? Math.max(0, Math.round(visible.offsetTop - pane.getBoundingClientRect().top)) : 0;
      if (panned > 0) tray.style.setProperty("--k2-tray-panned", `${panned}px`);
      else tray.style.removeProperty("--k2-tray-panned");
    };
    place();
    visible.addEventListener("resize", place);
    visible.addEventListener("scroll", place);
    stops.push(() => {
      visible.removeEventListener("resize", place);
      visible.removeEventListener("scroll", place);
    });
  }
  return () => {
    for (const stop of stops.splice(0).reverse()) stop();
  };
};
