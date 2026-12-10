/**
 * In development only, loaded by `Pane footFixed` (layout.tsx): the page shows at most one foot marked `footFixed`,
 * since every marked foot stands fixed on the same place on the phone. Production never loads this module.
 */

/**
 * A foot marked `footFixed` that the page shows: not under a hidden element, not in a column beside an open detail of
 * its split (the phone shows the detail alone, or as a sheet over the page) and not in a task for a wide screen. The
 * stylesheet's phone rules read the same (v2.css); here only for the warning in development.
 */
const SHOWN_FIXED_FOOT =
  "[data-foot-fixed]:not([hidden] *, .k2-split[data-detail-open] > .k2-pane:not([data-detail]) *, .k2-pane[data-wide-only] *, .k2-pane[data-detail-default] *)";
/** The workspaces already warned about a second fixed foot: once each. */
const warnedFixedFeet = new WeakSet<Element>();
/** The watch of each workspace with a marked foot, in development, and how many marked panes keep it. */
const fixedFeetWatches = new WeakMap<Element, { panes: number; stop: () => void }>();
/**
 * In development: watches a workspace while a marked pane lives in it, and says once when it shows two marked feet,
 * whatever made the second show (a mark, a pane that comes or is shown again, a detail that closes). Returns the end of
 * this pane's share of the watch.
 */
export const watchFixedFeet = (workspace: Element) => {
  const known = fixedFeetWatches.get(workspace);
  if (known) known.panes += 1;
  else {
    let queued = false;
    const check = () => {
      queued = false;
      if (warnedFixedFeet.has(workspace) || workspace.querySelectorAll(SHOWN_FIXED_FOOT).length < 2) return;
      warnedFixedFeet.add(workspace);
      console.warn("Pane: the page shows two feet marked `footFixed`; mark at most one, the foot with the page's main action.");
    };
    // once per turn of the page, after Solid has written all it changes
    const later = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(check);
    };
    const observer = new MutationObserver(later);
    observer.observe(workspace, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden", "data-detail-open", "data-detail-default", "data-foot-fixed", "data-wide-only"],
    });
    later();
    fixedFeetWatches.set(workspace, { panes: 1, stop: () => observer.disconnect() });
  }
  return () => {
    const watch = fixedFeetWatches.get(workspace);
    if (!watch || --watch.panes > 0) return;
    watch.stop();
    fixedFeetWatches.delete(workspace);
  };
};
