import { v2Icon } from "./grids-nav";
import { KIND_MARKS } from "./kind-marks";

/**
 * A base's own sign: its icon and colour where it has them, else the base icon of Grids in the app's colour (`color`
 * undefined, so the page's app token stands).
 */
export const baseSign = (base: { icon?: string | null; color?: string | null }): { icon: string; color?: string } => ({
  icon: v2Icon(base.icon, KIND_MARKS.base.icon),
  ...(base.color ? { color: base.color } : {}),
});
