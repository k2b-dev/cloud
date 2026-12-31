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
  const fit = () => {
    if (!screen) return;
    const rect = root.getBoundingClientRect();
    const keyboard = screen.scale === 1 && screen.height < view.innerHeight;
    const hidden = keyboard ? Math.max(0, Math.min(rect.bottom, view.innerHeight) - screen.height - screen.offsetTop) : 0;
    root.style.setProperty("--k2-touch-floor", hidden + "px");
    // The browser may also pan the visible area to keep the focused field in view.
    root.style.setProperty("--k2-touch-top", (keyboard ? Math.max(0, screen.offsetTop) : 0) + "px");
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
  const release = () => {
    view.clearTimeout(timer);
    press?.row.removeAttribute("data-touch-press");
    press = undefined;
  };
  root.addEventListener(
    "pointerdown",
    (event) => {
      release();
      if (event.pointerType === "mouse" || !event.isPrimary || !(event.target instanceof Element)) return;
      const row = event.target.closest(".k2-row[data-select-row], .k2-row[data-open], tr[data-select-row]");
      // the input of a row that a press chooses lies over its words, so any other target in its lines is a control of its own
      const own = ".k2-row-end, [data-row-action], [data-select-unavailable], .k2-row[data-select-row] > :not(.k2-row-lead)";
      if (!row || event.target.closest(own)) return;
      press = { row, id: event.pointerId, x: event.clientX, y: event.clientY };
      row.setAttribute("data-touch-press", "");
    },
    options,
  );
  root.addEventListener(
    "pointermove",
    (event) => {
      if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) release();
    },
    options,
  );
  root.addEventListener(
    "pointerup",
    (event) => {
      if (press?.id === event.pointerId) timer = view.setTimeout(release, 140);
    },
    options,
  );
  root.addEventListener("pointercancel", release, options);
  root.addEventListener("scroll", release, { ...options, capture: true });
  return () => {
    release();
    controller.abort();
    bounds.disconnect();
    root.style.removeProperty("--k2-touch-floor");
    root.style.removeProperty("--k2-touch-top");
  };
}
