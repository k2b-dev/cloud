/**
 * The one foot of a workspace that stands fixed at the bottom of the phone's window (`Pane foot`): of the feet that
 * show, the last in the page's order; while a sheet (`Pane phone="sheet"`) holds one, the last in a sheet, as the
 * sheet stands over the page. It carries `data-k2-foot-fixed`, and v2.css reads only that mark; every other foot stays
 * a bar at the end of its pane. A foot shows when nothing around it hides it: a column that gives way to an open
 * detail, a task for a wide screen or a hidden pane takes its foot with it. The mark's value is `unsaved` while an
 * `UnsavedBar` of the same pane shows, which stands on the foot and adds its room to the page's stack.
 *
 * The pane marks its foot in the server's markup (layout.tsx), as far as it can tell while it renders. Once the
 * workspace is attached, this module keeps the mark on the right foot: when the workspace changes its size (the phone
 * and the wide screen, a turn of the device), a pane comes or goes, a split's panes change their order, an
 * `UnsavedBar` shows or hides (each tells its workspace), or an element in it is hidden or shown. On a wide screen the
 * mark changes nothing.
 */

const mark = "data-k2-foot-fixed";
// the workspace's own function that measures again, under a key every island's copy of @k2b/ui finds
const key = Symbol.for("k2b.ui.v2.footFixed");

/** Puts the mark on the last foot of `workspace` that shows, and takes it from every other one. */
const place = (workspace: HTMLElement) => {
  const feet = [...workspace.querySelectorAll<HTMLElement>('.k2-pane > .k2-scroll > [data-slot="foot"]')].filter(
    (foot) => foot.closest("[data-k2-workspace]") === workspace,
  );
  // a foot under an element that is not drawn has no box, also while it stands fixed; a foot for the phone only
  // (`Pane footPhoneOnly`), which a wide screen does not draw, counts where its column shows, so its mark stands
  // already when the window crosses to the phone and the stylesheet alone fixes it there
  const shown = feet.filter((foot) => (foot.hasAttribute("data-phone-only") ? foot.parentElement : foot)?.getClientRects().length);
  const over = shown.filter((foot) => foot.closest('.k2-pane[data-phone="sheet"]') !== null);
  const fixed = (over.length > 0 ? over : shown).at(-1);
  for (const foot of feet) {
    // `unsaved`: an UnsavedBar of the foot's own pane shows and stands on it (directly in the column, or in an island)
    const value =
      foot !== fixed
        ? null
        : foot.parentElement?.querySelector(":scope > .k2-unsaved, :scope > :is(solid-island, solid-client) > .k2-unsaved")
          ? "unsaved"
          : "";
    if (foot.getAttribute(mark) === value) continue;
    if (value === null) foot.removeAttribute(mark);
    else foot.setAttribute(mark, value);
  }
};

/** Keeps the mark of `workspace` right until the returned function stops it (`attachWorkspace`). */
export const watchFeet = (workspace: HTMLElement): (() => void) => {
  // what comes at once (several panes, a resize and a change) is measured once, before the next picture
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (workspace.isConnected) place(workspace);
    });
  };
  place(workspace);
  Reflect.set(workspace, key, schedule);
  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
  sizes?.observe(workspace);
  // what hides or shows a pane in place; the mark's own changes are not among these
  const changes = new MutationObserver(schedule);
  changes.observe(workspace, { subtree: true, attributeFilter: ["hidden", "data-detail", "data-phone", "data-wide-only"] });
  return () => {
    sizes?.disconnect();
    changes.disconnect();
    if (Reflect.get(workspace, key) === schedule) Reflect.deleteProperty(workspace, key);
  };
};

/** A pane came, went or changed its foot: its workspace measures again, if it is attached already. */
export const refreshFeet = (workspace: HTMLElement) => {
  const schedule: unknown = Reflect.get(workspace, key);
  if (typeof schedule === "function") schedule();
};
