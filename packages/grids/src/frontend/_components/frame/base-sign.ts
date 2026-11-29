import { v2Icon } from "./grids-nav";
import { KIND_MARKS } from "./kind-marks";

/**
 * The colour of Grids (its `accent` in `src/config.ts`): a base without a colour of its own shows its sign in it, and
 * the colour picker starts there. A page reads the app's colour as its token; this value is for a picker's swatch.
 */
export const GRIDS_COLOR = "#008f4c";

/**
 * A base's own sign: its icon and colour where it has them, else the base icon of Grids in the app's colour (`color`
 * undefined, so the page's app token stands).
 */
export const baseSign = (base: { icon?: string | null; color?: string | null }): { icon: string; color?: string } => ({
  icon: v2Icon(base.icon, KIND_MARKS.base.icon),
  ...(base.color ? { color: base.color } : {}),
});
