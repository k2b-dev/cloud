// A module of its own without imports, so the stylesheet's test reads the selector without loading the engine.

/**
 * A windowed table that fills its pane alone, which scrolls itself (v2.css, the same selector): beside it stand only
 * the pane's slots, its phone form, a bar that floats over it or hidden words. Beside other content the pane's column
 * scrolls it.
 */
export const windowedTableAlone =
  ".k2-scroll > .k2-table-scroll[data-virtual]:nth-child(1 of :not(.k2-slot, .k2-table-phone, .k2-selbar, .k2-unsaved, .k2-tray, .k2-floatbar, .k2-hidden-text, [popover])):nth-last-child(1 of :not(.k2-slot, .k2-table-phone, .k2-selbar, .k2-unsaved, .k2-tray, .k2-floatbar, .k2-hidden-text, [popover]))";
