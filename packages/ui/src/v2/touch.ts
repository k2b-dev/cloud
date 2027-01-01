/**
 * The workspace is still the viewport when the software keyboard covers part of it.
 * Only take away the part that overlaps this workspace. A page resized by the browser
 * (or a shorter preview next to it) has already given up that room.
 */
export function watchTouch(root: HTMLElement) {
  const view = root.ownerDocument.defaultView!;
  const screen = view.visualViewport;
  const controller = new AbortController();
  const options = { signal: controller.signal, passive: true };
  /** An empty value takes the property away. */
  const keep = (floor: string, top: string) => {
    root.style.setProperty("--k2-touch-floor", floor);
    root.style.setProperty("--k2-touch-top", top);
  };
  const fit = () => {
    if (!screen) return;
    const rect = root.getBoundingClientRect();
    const keyboard = screen.scale === 1 && screen.height < view.innerHeight;
    const hidden = keyboard ? Math.max(0, Math.min(rect.bottom, view.innerHeight) - screen.height - screen.offsetTop) : 0;
    // The browser may also pan the visible area to keep the focused field in view.
    keep(hidden + "px", (keyboard ? Math.max(0, screen.offsetTop) : 0) + "px");
  };
  const bounds = new ResizeObserver(fit);
  bounds.observe(root);
  screen?.addEventListener("resize", fit, options);
  screen?.addEventListener("scroll", fit, options);
  fit();

  // A native click owns the action. Give even a quick tap its own visible press, and drop
  // the tint at once if the browser takes the gesture to scroll or the contact is cancelled.
  let press: { row: Element; id: number; x: number; y: number } | undefined;
  let timer = 0;
  const tint = (on: boolean) => press?.row.toggleAttribute("data-touch-press", on);
  const release = () => {
    view.clearTimeout(timer);
    tint(false);
    press = undefined;
  };
  const on = <Type extends keyof HTMLElementEventMap>(type: Type, listener: (event: HTMLElementEventMap[Type]) => void) =>
    root.addEventListener(type, listener, options);
  on("pointerdown", (event) => {
    release();
    const { target } = event;
    if (event.pointerType === "mouse" || !event.isPrimary || !(target instanceof Element)) return;
    const row = target.closest(":is(.k2-row, tr)[data-select-row], .k2-row[data-open]");
    // the input of a row that a press chooses lies over its words, so any other target in its lines is a control of its own
    const own = ".k2-row-end, [data-row-action], [data-select-unavailable], .k2-row[data-select-row] > :not(.k2-row-lead)";
    if (!row || target.closest(own)) return;
    press = { row, id: event.pointerId, x: event.clientX, y: event.clientY };
    tint(true);
  });
  on("pointermove", (event) => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) release();
  });
  on("pointerup", (event) => {
    if (press?.id === event.pointerId) timer = view.setTimeout(release, 140);
  });
  on("pointercancel", release);
  root.addEventListener("scroll", release, { ...options, capture: true });
  return () => {
    release();
    controller.abort();
    bounds.disconnect();
    keep("", "");
  };
}
