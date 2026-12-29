import { onCleanup } from "solid-js";

/**
 * One rule for the focus of the window, wherever it gets lost: a button that goes or is switched off takes the focus
 * with it, and a pressed button keeps it, although typing should search. Then it goes `home`. Something that closes over
 * the window, such as the large view or a dialog, gives the focus back by itself in the frame after; so the rule waits
 * two frames and moves only a focus that nothing took. A focus that the person moved elsewhere on the page stays there.
 */
export const keepFocus = (
  root: HTMLElement,
  rule: { home: () => HTMLElement | undefined; free: () => boolean; pressed: () => boolean },
) => {
  const frame = () => root.closest("dialog");
  let here = false;
  let waiting = false;
  let leavesButton = false;
  const isButton = (element: Element | null) => element instanceof HTMLButtonElement && root.contains(element);
  const lost = () => {
    const active = document.activeElement;
    return !active || active === document.body || active === frame() || (isButton(active) && active.matches(":disabled"));
  };
  const check = () => {
    if (waiting || !here) return;
    waiting = true;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        waiting = false;
        const leaves = leavesButton && isButton(document.activeElement);
        leavesButton = false;
        if (here && root.isConnected && frame()?.open !== false && rule.free() && (lost() || leaves))
          rule.home()?.focus({ preventScroll: true });
      }),
    );
  };
  const changes = new MutationObserver(() => {
    if (lost()) check();
  });
  changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  const came = ({ target }: Event) => {
    if (target instanceof Node && rule.free()) here = root.contains(target) || target === frame();
  };
  document.addEventListener("focusin", came);
  document.addEventListener("pointerdown", came, true);
  root.addEventListener("click", ({ target, detail }) => {
    if (detail === 0 || !(target instanceof Element) || !target.closest("button")) return;
    leavesButton = rule.pressed();
    check();
  });
  onCleanup(() => {
    changes.disconnect();
    document.removeEventListener("focusin", came);
    document.removeEventListener("pointerdown", came, true);
  });
};
