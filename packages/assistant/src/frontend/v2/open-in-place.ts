import type { OnNavigate } from "@k2b/ui/v2";

/**
 * A link that opens its target in place: `open` answers whether it opened it. Only then the address follows. `false`
 * means that a newer navigation took its place meanwhile, so a late completion moves nothing; an open that failed
 * throws, and the address then loads as a page.
 */
export const openInPlace =
  (open: () => Promise<boolean>): OnNavigate =>
  async (nav) => {
    let opened: boolean;
    try {
      opened = await open();
    } catch {
      return nav.fallback();
    }
    if (opened) nav.push(undefined, { scroll: "manual" });
  };
