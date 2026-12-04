/**
 * The place of a `ProgressTray` on the phone: on the floating stack of its workspace (v2.css, `--k2-stack-bar`) and
 * above an open on-screen keyboard. The tray Solid renders places itself when it mounts; a tray in the server's markup
 * of a Workspace outside an island is placed by `attachWorkspaces`.
 */

/**
 * The trays a workspace holds and their heights. The workspace owns the room they take (`--k2-stack-tray`, the
 * highest of them and the 8 px above it), so a tray that leaves or hides takes back only its own. Kept on the
 * workspace's element: every island bundles its own copy of `@k2b/ui`, so a list in this module would not see a tray
 * another island renders.
 */
const trays = Symbol.for("k2b.ui.v2.trayStack");
const placed = Symbol.for("k2b.ui.v2.trayPlaced");

const stackOf = (workspace: HTMLElement): Map<Element, number> => {
  const found: unknown = Reflect.get(workspace, trays);
  if (found instanceof Map) return found;
  const made = new Map<Element, number>();
  Reflect.set(workspace, trays, made);
  return made;
};

const write = (workspace: HTMLElement, stack: Map<Element, number>) => {
  const height = Math.max(0, ...stack.values());
  if (height > 0) workspace.style.setProperty("--k2-stack-tray", `${Math.ceil(height) + 8}px`);
  else workspace.style.removeProperty("--k2-stack-tray");
};

/** Places one tray; returns what takes it back. A tray placed already stays as it is. */
export const placeTray = (tray: HTMLElement): (() => void) => {
  if (Reflect.get(tray, placed)) return () => {};
  Reflect.set(tray, placed, true);
  const stops: (() => void)[] = [() => Reflect.deleteProperty(tray, placed)];
  // what stands on it, a toast, stands above its height: the workspace's room of its trays
  const workspace = tray.closest<HTMLElement>(".k2-ws");
  if (workspace && typeof ResizeObserver !== "undefined") {
    const stack = stackOf(workspace);
    const measure = new ResizeObserver(() => {
      stack.set(tray, tray.getBoundingClientRect().height);
      write(workspace, stack);
    });
    measure.observe(tray);
    stops.push(() => {
      measure.disconnect();
      stack.delete(tray);
      write(workspace, stack);
    });
  }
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
