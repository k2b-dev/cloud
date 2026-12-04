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
const stackOf = (owner: HTMLElement, key: symbol): Map<Element, number> => {
  const found: unknown = Reflect.get(owner, key);
  if (found instanceof Map) return found;
  const made = new Map<Element, number>();
  Reflect.set(owner, key, made);
  return made;
};

/** Writes the highest of them, and `gap` above it, as `property` on their owner; none while all are 0. */
const write = (owner: HTMLElement, stack: Map<Element, number>, property: string, gap: number) => {
  const height = Math.max(0, ...stack.values());
  if (height > 0) owner.style.setProperty(property, `${Math.ceil(height) + gap}px`);
  else owner.style.removeProperty(property);
};

/** Measures `layer` into its owner's stack of `key` until the returned function takes it back. */
const measure = (layer: HTMLElement, owner: HTMLElement, key: symbol, property: string, gap: number): (() => void) => {
  const stack = stackOf(owner, key);
  const observer = new ResizeObserver(() => {
    stack.set(layer, layer.getBoundingClientRect().height);
    write(owner, stack, property, gap);
  });
  observer.observe(layer);
  return () => {
    observer.disconnect();
    stack.delete(layer);
    write(owner, stack, property, gap);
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
  return measure(region, root, toasts, "--k2-stack-toasts", 0);
};

/**
 * How far the inside of a toast region's workspace ends above the window's bottom, as `--k2-ws-below` on the
 * workspace: its edge, and the room a shell leaves under its card. The toasts stand on the window's bottom and the bars
 * of a column on the workspace's, so a wide screen's stack adds it (v2.css). Returns what stops it.
 */
export const measureWorkspaceBelow = (region: HTMLElement): (() => void) => {
  const workspace = region.closest<HTMLElement>(".k2-ws");
  const view = region.ownerDocument.defaultView;
  if (!workspace || !view || typeof ResizeObserver === "undefined") return () => {};
  const write = () => {
    const edge = Number.parseFloat(view.getComputedStyle(workspace).borderBottomWidth) || 0;
    const below = view.innerHeight - workspace.getBoundingClientRect().bottom + edge;
    workspace.style.setProperty("--k2-ws-below", `${Math.max(0, Math.round(below))}px`);
  };
  const observer = new ResizeObserver(write);
  observer.observe(workspace);
  view.addEventListener("resize", write);
  return () => {
    observer.disconnect();
    view.removeEventListener("resize", write);
    workspace.style.removeProperty("--k2-ws-below");
  };
};

/** Places one tray; returns what takes it back. A tray placed already stays as it is. */
export const placeTray = (tray: HTMLElement): (() => void) => {
  if (Reflect.get(tray, placed)) return () => {};
  Reflect.set(tray, placed, true);
  const stops: (() => void)[] = [() => Reflect.deleteProperty(tray, placed)];
  // what stands on it, a toast, stands above its height: the workspace's room of its trays
  const workspace = tray.closest<HTMLElement>(".k2-ws");
  if (workspace && typeof ResizeObserver !== "undefined") stops.push(measure(tray, workspace, trays, "--k2-stack-tray", 8));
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
